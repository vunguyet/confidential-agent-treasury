import { expect } from "chai";
import { network } from "hardhat";

const { ethers, fhevm } = await network.connect();

describe("ConfidentialTreasury (mock FHE)", function () {
  async function setup(fundAmt = 1000n, budgetAmt = 300n) {
    const [owner, agent, recipient, recipient2, auditor, stranger] = await ethers.getSigners();
    const treasury = await ethers.deployContract("ConfidentialTreasury", [agent.address]);
    const address = await treasury.getAddress();
    const enc = (value: bigint, user: string) =>
      fhevm.helpers.encryptUint64({ value, contractAddress: address, userAddress: user });
    const dec = (handle: string, user: string) =>
      fhevm.helpers.decryptUint64({ euint64: handle, contractAddress: address, userAddress: user });
    const pay = async (to: string, amt: bigint) => {
      const e = await enc(amt, agent.address);
      return treasury.connect(agent).pay(to, e.externalEuint64, e.inputProof, ethers.ZeroHash);
    };
    if (fundAmt > 0n) {
      const e = await enc(fundAmt, owner.address);
      await (await treasury.fund(e.externalEuint64, e.inputProof)).wait();
    }
    if (budgetAmt > 0n) {
      const e = await enc(budgetAmt, owner.address);
      await (await treasury.setBudget(e.externalEuint64, e.inputProof)).wait();
    }
    return { owner, agent, recipient, recipient2, auditor, stranger, treasury, address, enc, dec, pay };
  }

  async function expectDecryptFails(p: Promise<unknown>) {
    let failed = false;
    try {
      await p;
    } catch {
      failed = true;
    }
    expect(failed).to.eq(true);
  }

  it("happy path: agent pays within budget; recipient decrypts own total", async function () {
    const { owner, recipient, treasury, dec, pay } = await setup();
    await (await pay(recipient.address, 120n)).wait();
    expect(await dec(await treasury.recipientBalance(recipient.address), recipient.address)).to.eq(120n);
    expect(await dec(await treasury.totalSpent(), owner.address)).to.eq(120n);
    expect(await dec(await treasury.remainingBudget(), owner.address)).to.eq(180n);
    expect(await dec(await treasury.balance(), owner.address)).to.eq(880n);
    expect(await treasury.paymentCount()).to.eq(1n);
    expect(await treasury.recipientCount()).to.eq(1n);
  });

  it("overspend beyond remaining budget is clamped to 0, budget not revealed", async function () {
    const { owner, recipient, treasury, dec, pay } = await setup();
    await (await pay(recipient.address, 120n)).wait();
    await (await pay(recipient.address, 500n)).wait(); // remaining budget 180
    expect(await dec(await treasury.recipientBalance(recipient.address), recipient.address)).to.eq(120n);
    expect(await dec(await treasury.remainingBudget(), owner.address)).to.eq(180n);
    expect(await dec(await treasury.balance(), owner.address)).to.eq(880n);
  });

  it("payment larger than treasury balance is clamped even within budget", async function () {
    const { owner, recipient, treasury, dec, pay } = await setup(100n, 300n);
    await (await pay(recipient.address, 150n)).wait();
    expect(await dec(await treasury.recipientBalance(recipient.address), recipient.address)).to.eq(0n);
    expect(await dec(await treasury.balance(), owner.address)).to.eq(100n);
    expect(await dec(await treasury.remainingBudget(), owner.address)).to.eq(300n);
  });

  it("exact-budget payment succeeds and drains budget to zero", async function () {
    const { owner, recipient, treasury, dec, pay } = await setup();
    await (await pay(recipient.address, 300n)).wait();
    expect(await dec(await treasury.recipientBalance(recipient.address), recipient.address)).to.eq(300n);
    expect(await dec(await treasury.remainingBudget(), owner.address)).to.eq(0n);
    await (await pay(recipient.address, 1n)).wait(); // now clamped
    expect(await dec(await treasury.recipientBalance(recipient.address), recipient.address)).to.eq(300n);
  });

  it("zero payment is a no-op but still recorded", async function () {
    const { owner, recipient, treasury, dec, pay } = await setup();
    await (await pay(recipient.address, 0n)).wait();
    expect(await dec(await treasury.recipientBalance(recipient.address), recipient.address)).to.eq(0n);
    expect(await dec(await treasury.remainingBudget(), owner.address)).to.eq(300n);
    expect(await treasury.paymentCount()).to.eq(1n);
  });

  it("multiple recipients keep separate encrypted totals", async function () {
    const { recipient, recipient2, treasury, dec, pay } = await setup();
    await (await pay(recipient.address, 100n)).wait();
    await (await pay(recipient2.address, 70n)).wait();
    await (await pay(recipient.address, 30n)).wait();
    expect(await dec(await treasury.recipientBalance(recipient.address), recipient.address)).to.eq(130n);
    expect(await dec(await treasury.recipientBalance(recipient2.address), recipient2.address)).to.eq(70n);
    expect(await treasury.recipientCount()).to.eq(2n);
    expect(await treasury.paymentCount()).to.eq(3n);
  });

  it("recipient cannot decrypt another recipient's balance", async function () {
    const { recipient, recipient2, treasury, dec, pay } = await setup();
    await (await pay(recipient.address, 100n)).wait();
    await expectDecryptFails(dec(await treasury.recipientBalance(recipient.address), recipient2.address));
  });

  it("stranger cannot decrypt treasury totals; agent cannot decrypt balance", async function () {
    const { agent, stranger, treasury, dec } = await setup();
    await expectDecryptFails(dec(await treasury.balance(), stranger.address));
    await expectDecryptFails(dec(await treasury.remainingBudget(), stranger.address));
    await expectDecryptFails(dec(await treasury.balance(), agent.address));
    // but the agent CAN decrypt its own remaining budget
    expect(await dec(await treasury.remainingBudget(), agent.address)).to.eq(300n);
  });

  it("auditor grant enables totals decrypt; clearing stops future-handle grants", async function () {
    const { owner, recipient, auditor, treasury, dec, pay } = await setup();
    await (await treasury.setAuditor(auditor.address)).wait();
    expect(await dec(await treasury.balance(), auditor.address)).to.eq(1000n);
    expect(await dec(await treasury.remainingBudget(), auditor.address)).to.eq(300n);
    await (await treasury.setAuditor(ethers.ZeroAddress)).wait();
    await (await pay(recipient.address, 50n)).wait(); // new handles, no auditor grant
    await expectDecryptFails(dec(await treasury.balance(), auditor.address));
    expect(await dec(await treasury.balance(), owner.address)).to.eq(950n);
  });

  it("auditor never gets recipient balances", async function () {
    const { recipient, auditor, treasury, dec, pay } = await setup();
    await (await treasury.setAuditor(auditor.address)).wait();
    await (await pay(recipient.address, 80n)).wait();
    await expectDecryptFails(dec(await treasury.recipientBalance(recipient.address), auditor.address));
  });

  it("budget reset and top-up work", async function () {
    const { owner, recipient, treasury, enc, dec, pay } = await setup();
    await (await pay(recipient.address, 300n)).wait(); // budget drained
    let e = await enc(200n, owner.address);
    await (await treasury.topUpBudget(e.externalEuint64, e.inputProof)).wait();
    expect(await dec(await treasury.remainingBudget(), owner.address)).to.eq(200n);
    await (await pay(recipient.address, 150n)).wait();
    e = await enc(500n, owner.address);
    await (await treasury.setBudget(e.externalEuint64, e.inputProof)).wait(); // reset
    expect(await dec(await treasury.remainingBudget(), owner.address)).to.eq(500n);
    expect(await dec(await treasury.recipientBalance(recipient.address), recipient.address)).to.eq(450n);
  });

  it("funding accumulates", async function () {
    const { owner, treasury, enc, dec } = await setup();
    const e = await enc(250n, owner.address);
    await (await treasury.fund(e.externalEuint64, e.inputProof)).wait();
    expect(await dec(await treasury.balance(), owner.address)).to.eq(1250n);
  });

  it("access control: only owner funds/sets budget, only agent pays", async function () {
    const { owner, agent, recipient, stranger, treasury, enc } = await setup();
    const e1 = await enc(10n, stranger.address);
    await expect(treasury.connect(stranger).fund(e1.externalEuint64, e1.inputProof)).to.be.revertedWithCustomError(
      treasury,
      "NotOwner",
    );
    const e2 = await enc(10n, owner.address);
    await expect(
      treasury.connect(owner).pay(recipient.address, e2.externalEuint64, e2.inputProof, ethers.ZeroHash),
    ).to.be.revertedWithCustomError(treasury, "NotAgent");
    await expect(treasury.connect(stranger).setAuditor(stranger.address)).to.be.revertedWithCustomError(
      treasury,
      "NotOwner",
    );
    expect(await treasury.agent()).to.eq(agent.address);
  });

  it("pause blocks payments but not funding; unpause restores", async function () {
    const { owner, recipient, treasury, enc, dec, pay } = await setup();
    await (await treasury.setPaused(true)).wait();
    await expect(pay(recipient.address, 10n)).to.be.revertedWithCustomError(treasury, "TreasuryPaused");
    const e = await enc(100n, owner.address);
    await (await treasury.fund(e.externalEuint64, e.inputProof)).wait();
    await (await treasury.setPaused(false)).wait();
    await (await pay(recipient.address, 10n)).wait();
    expect(await dec(await treasury.recipientBalance(recipient.address), recipient.address)).to.eq(10n);
  });

  it("agent rotation: new agent can pay, old agent cannot", async function () {
    const { agent, recipient, recipient2, treasury, enc, dec } = await setup();
    await (await treasury.setAgent(recipient2.address)).wait();
    const e1 = await enc(10n, agent.address);
    await expect(
      treasury.connect(agent).pay(recipient.address, e1.externalEuint64, e1.inputProof, ethers.ZeroHash),
    ).to.be.revertedWithCustomError(treasury, "NotAgent");
    const e2 = await enc(40n, recipient2.address);
    await (
      await treasury.connect(recipient2).pay(recipient.address, e2.externalEuint64, e2.inputProof, ethers.ZeroHash)
    ).wait();
    expect(await dec(await treasury.recipientBalance(recipient.address), recipient.address)).to.eq(40n);
  });

  it("large amounts near euint64 range work", async function () {
    const big = 10n ** 15n; // 1e15 units = 1e9 whole tokens at 6 decimals
    const { owner, recipient, treasury, dec, pay } = await setup(big, big);
    await (await pay(recipient.address, big - 1n)).wait();
    expect(await dec(await treasury.recipientBalance(recipient.address), recipient.address)).to.eq(big - 1n);
    expect(await dec(await treasury.remainingBudget(), owner.address)).to.eq(1n);
    expect(await dec(await treasury.balance(), owner.address)).to.eq(1n);
  });

  it("events carry handles only, no plaintext amounts", async function () {
    const { recipient, treasury, pay } = await setup();
    const tx = await pay(recipient.address, 120n);
    const receipt = await tx.wait();
    const parsed = receipt!.logs
      .map((l) => {
        try {
          return treasury.interface.parseLog(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    const ev = parsed.find((p) => p!.name === "PaymentAttempted");
    expect(ev).to.not.eq(undefined);
    expect(ev!.args.recipient).to.eq(recipient.address);
    expect(ev!.args.paidHandle).to.match(/^0x[0-9a-fA-F]{64}$/);
    expect(ev!.args.paidHandle).to.not.eq(ethers.zeroPadValue(ethers.toBeHex(120n), 32));
  });
});

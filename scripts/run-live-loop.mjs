// Run the REAL end-to-end loop against the deployed ConfidentialTreasury on
// BSC testnet (chain 97) using @fhevm/sdk directly:
//   owner fund 1000 -> set agent budget 300 -> agent pays recipient 120 ->
//   agent overspend attempt 500 (remaining 180, must clamp to 0) ->
//   decrypt checks (owner 880/180/120, recipient 120, stranger denied) ->
//   grant auditor -> auditor decrypts treasury totals, denied recipient total.
// Keys are read from chmod-600 files outside the repo; never printed.
// Aborts if the contract already has payments (run once; evidence is final).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { ethers } from "ethers";
import { createFhevmClient, initFhevmRuntime, setFhevmRuntimeConfig } from "@fhevm/sdk/ethers";
import { bscTestnet, sepolia } from "@fhevm/sdk/chains";

const RPCS = [
  process.env.BSC_TESTNET_RPC_URL,
  "https://data-seed-prebsc-1-s1.bnbchain.org:8545",
  "https://data-seed-prebsc-2-s1.bnbchain.org:8545",
  "https://data-seed-prebsc-1-s2.bnbchain.org:8545",
  "https://data-seed-prebsc-2-s2.bnbchain.org:8545",
].filter(Boolean);
const ADDRESS = "0xAfe21922d4960a06734a2E268BbfD39Fa8BCb4fa";
const keyPath = (n) => `${process.env.HOME}/workspace/bnb-privacy-hackathon/${n}-key.txt`;
const key = (n) => readFileSync(keyPath(n), "utf8").trim();

let provider;
for (const rpc of RPCS) {
  try {
    const p = new ethers.JsonRpcProvider(rpc, 97);
    await p.getBlockNumber();
    provider = p;
    console.log("RPC ok:", rpc);
    break;
  } catch (e) {
    console.log("RPC failed:", rpc, e.message?.slice(0, 120));
  }
}
if (!provider) throw new Error("no BSC testnet RPC reachable");

const owner = new ethers.Wallet(key("deployer"), provider);
const agent = new ethers.Wallet(key("agent"), provider);
const recipient = new ethers.Wallet(key("recipient"), provider);

// Auditor: fresh address, key persisted chmod-600 outside repo (never printed).
if (!existsSync(keyPath("auditor"))) {
  const w = ethers.Wallet.createRandom();
  writeFileSync(keyPath("auditor"), w.privateKey + "\n", { mode: 0o600 });
  console.log("generated fresh auditor wallet");
}
const auditor = new ethers.Wallet(key("auditor"), provider);
const stranger = ethers.Wallet.createRandom().connect(provider);

console.log("owner", owner.address, "agent", agent.address);
console.log("recipient", recipient.address, "auditor", auditor.address, "stranger", stranger.address);
const bal0 = { owner: await provider.getBalance(owner.address), agent: await provider.getBalance(agent.address) };
console.log("tBNB before: owner", ethers.formatEther(bal0.owner), "agent", ethers.formatEther(bal0.agent));

const artifact = JSON.parse(
  readFileSync(new URL("../artifacts/contracts/ConfidentialTreasury.sol/ConfidentialTreasury.json", import.meta.url), "utf8"),
);
const treasury = new ethers.Contract(ADDRESS, artifact.abi, owner);
console.log("onchain owner", await treasury.owner(), "agent", await treasury.agent(), "auditor", await treasury.auditor(), "paused", await treasury.paused());
const pc0 = await treasury.paymentCount();
const rc0 = await treasury.recipientCount();
console.log("paymentCount before", pc0.toString(), "recipientCount before", rc0.toString());
const RESUME = pc0 === 2n && process.env.PRIOR_STEPS;
if (pc0 !== 0n && !RESUME) throw new Error(`paymentCount=${pc0} != 0 — loop already ran, aborting to avoid double-funding evidence (set PRIOR_STEPS to resume decrypt checks)`);
if (RESUME) console.log("RESUME mode: pays already onchain, skipping fund/budget/pay steps");

setFhevmRuntimeConfig({});
await initFhevmRuntime();

// Chain 97 has no KMSGeneration contract, so the SDK requires
// options.keyVerification pointing at Ethereum (Sepolia). Prefer a real
// Sepolia RPC; fall back to the local KMS shim from the spike only if every
// Sepolia RPC is unreachable (shim trusts relayer key material, testnet only).
const SEPOLIA_RPCS = [
  process.env.SEPOLIA_RPC_URL,
  "https://ethereum-sepolia-rpc.publicnode.com",
  "https://sepolia.drpc.org",
].filter(Boolean);
let client;
let kmsMode;
for (const rpc of SEPOLIA_RPCS) {
  try {
    const p = new ethers.JsonRpcProvider(rpc, 11155111);
    await p.getBlockNumber();
    client = createFhevmClient({ provider, chain: bscTestnet, options: { keyVerification: { chain: sepolia, client: p } } });
    kmsMode = `real Sepolia RPC key verification (${rpc})`;
    console.log("Sepolia RPC ok:", rpc);
    break;
  } catch (e) {
    console.log("Sepolia RPC failed:", rpc, e.message?.slice(0, 120));
  }
}
if (!client) {
  const shimUrl = new URL("../../treasury-spike/scripts/kms-shim.mjs", import.meta.url);
  const { startKmsShim } = await import(shimUrl);
  await startKmsShim(8546);
  const sepoliaProvider = new ethers.JsonRpcProvider("http://127.0.0.1:8546", 11155111);
  client = createFhevmClient({ provider, chain: bscTestnet, options: { keyVerification: { chain: sepolia, client: sepoliaProvider } } });
  kmsMode = "local-kms-shim (Sepolia RPC unreachable from VM; trusts relayer key material, testnet only)";
}

const enc = async (value, userAddress) => {
  const t = Date.now();
  const r = await client.encryptValue({ value: { type: "uint64", value }, contractAddress: ADDRESS, userAddress });
  console.log(`encrypted ${value} for ${userAddress} in ${Date.now() - t}ms`);
  return r;
};

const evidence = { contract: ADDRESS, chainId: 97, steps: {}, decrypts: {}, startedAt: new Date().toISOString() };
async function send(label, txPromise) {
  const tx = await txPromise;
  const receipt = await tx.wait();
  const gasCost = receipt.gasUsed * receipt.gasPrice;
  evidence.steps[label] = { tx: receipt.hash, block: receipt.blockNumber, gasUsed: receipt.gasUsed.toString(), gasCostWei: gasCost.toString(), status: receipt.status };
  console.log(label, "tx", receipt.hash, "block", receipt.blockNumber, "gas", receipt.gasUsed.toString(), "status", receipt.status);
  if (receipt.status !== 1) throw new Error(`${label} reverted`);
  return receipt;
}

// 1. Owner fund 1000.
evidence.kmsMode = kmsMode;
console.log("kmsMode:", kmsMode);
if (RESUME) {
  Object.assign(evidence.steps, JSON.parse(process.env.PRIOR_STEPS));
} else {
  // 1. Owner fund 1000.
  let e = await enc(1000n, owner.address);
  await send("fund1000", treasury.fund(e.encryptedValue, e.inputProof));

  // 2. Owner set agent budget 300.
  e = await enc(300n, owner.address);
  await send("setBudget300", treasury.setBudget(e.encryptedValue, e.inputProof));

  // 3. Agent pays recipient 120.
  e = await enc(120n, agent.address);
  await send("pay120", treasury.connect(agent).pay(recipient.address, e.encryptedValue, e.inputProof, ethers.id("invoice-001")));

  // 4. Agent overspend attempt 500 (remaining 180) — must clamp to 0.
  e = await enc(500n, agent.address);
  await send("overspend500", treasury.connect(agent).pay(recipient.address, e.encryptedValue, e.inputProof, ethers.id("invoice-002-overspend")));
}

console.log("paymentCount after pays", (await treasury.paymentCount()).toString(), "recipientCount", (await treasury.recipientCount()).toString());

// 5. Decrypt checks.
async function decryptAs(signer, handle, label, expect) {
  const transportKeyPair = await client.generateTransportKeyPair();
  const signedPermit = await client.signDecryptionPermit({
    contractAddresses: [ADDRESS],
    startTimestamp: Math.floor(Date.now() / 1000),
    durationSeconds: 86400,
    signerAddress: signer.address,
    signer,
    transportKeyPair,
  });
  const t = Date.now();
  try {
    const result = await client.decryptValue({ encryptedValue: handle, contractAddress: ADDRESS, transportKeyPair, signedPermit });
    const v = result.value?.toString();
    console.log(label, "=", v, `(expect ${expect})`, `${Date.now() - t}ms`);
    evidence.decrypts[label] = { value: v, expect: String(expect), ok: v === String(expect) };
    return v;
  } catch (err) {
    console.log(label, "DECRYPT FAILED:", err.message?.slice(0, 300));
    evidence.decrypts[label] = { error: err.message?.slice(0, 300), expect: String(expect), ok: expect === "DENIED" };
    return null;
  }
}

await decryptAs(owner, await treasury.balance(), "owner balance", 880);
await decryptAs(owner, await treasury.remainingBudget(), "owner remainingBudget", 180);
await decryptAs(owner, await treasury.totalSpent(), "owner totalSpent", 120);
await decryptAs(recipient, await treasury.recipientBalance(recipient.address), "recipient own total", 120);
await decryptAs(stranger, await treasury.balance(), "stranger balance", "DENIED");

// 6. Grant auditor, then auditor decrypts totals but not recipient total.
if ((await treasury.auditor()).toLowerCase() === auditor.address.toLowerCase()) {
  console.log("auditor already set onchain, skipping setAuditor tx");
  if (process.env.PRIOR_AUDITOR_TX) evidence.steps.setAuditor = JSON.parse(process.env.PRIOR_AUDITOR_TX);
} else {
  await send("setAuditor", treasury.setAuditor(auditor.address));
}
console.log("onchain auditor", await treasury.auditor());
await decryptAs(auditor, await treasury.balance(), "auditor balance", 880);
await decryptAs(auditor, await treasury.remainingBudget(), "auditor remainingBudget", 180);
await decryptAs(auditor, await treasury.totalSpent(), "auditor totalSpent", 120);
await decryptAs(auditor, await treasury.recipientBalance(recipient.address), "auditor recipient total", "DENIED");

const bal1 = { owner: await provider.getBalance(owner.address), agent: await provider.getBalance(agent.address) };
evidence.paymentCountAfter = (await treasury.paymentCount()).toString();
evidence.recipientCountAfter = (await treasury.recipientCount()).toString();
evidence.tBnbSpent = {
  owner: ethers.formatEther(bal0.owner - bal1.owner),
  agent: ethers.formatEther(bal0.agent - bal1.agent),
};
evidence.addresses = { owner: owner.address, agent: agent.address, recipient: recipient.address, auditor: auditor.address };
evidence.finishedAt = new Date().toISOString();
console.log("paymentCount after", evidence.paymentCountAfter, "recipientCount after", evidence.recipientCountAfter);
console.log("tBNB spent: owner", evidence.tBnbSpent.owner, "agent", evidence.tBnbSpent.agent);
console.log("tBNB after: owner", ethers.formatEther(bal1.owner), "agent", ethers.formatEther(bal1.agent));

writeFileSync(new URL("./live-loop-evidence.json", import.meta.url), JSON.stringify(evidence, null, 2) + "\n");
console.log("evidence written to scripts/live-loop-evidence.json");
const allOk = Object.values(evidence.decrypts).every((d) => d.ok);
console.log(allOk ? "ALL DECRYPT CHECKS OK" : "SOME DECRYPT CHECKS FAILED — see above");
process.exit(allOk ? 0 : 1);

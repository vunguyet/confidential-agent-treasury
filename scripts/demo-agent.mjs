// Demo AI agent: pays a vendor from the confidential treasury, then attempts
// an overspend. The PUBLIC log is redacted — amounts, budget and outcome are
// never printed in plaintext; only ciphertext handles and tx hashes appear,
// exactly what an onchain observer would see. The agent privately decrypts
// its remaining budget at the end (printed only with --reveal, for the video).
//
// Prereqs: treasury funded + budget set (owner, via the frontend), agent
// wallet has tBNB for gas. Keys from chmod-600 files outside the repo.
// NOTE: encrypt/decrypt POST to the Zama relayer; run from a normal network
// (the build VM's egress blocks relayer POSTs — the browser frontend is the
// primary path there).
//
// Usage: node scripts/demo-agent.mjs [--reveal]
import { readFileSync } from "node:fs";
import { ethers } from "ethers";
import { createFhevmClient, initFhevmRuntime, setFhevmRuntimeConfig } from "@fhevm/sdk/ethers";
import { bscTestnet, sepolia } from "@fhevm/sdk/chains";

const RPC = process.env.BSC_TESTNET_RPC_URL ?? "https://data-seed-prebsc-1-s1.bnbchain.org:8545";
const deployment = JSON.parse(readFileSync(new URL("../deployment.json", import.meta.url), "utf8"));
const ADDRESS = process.env.TREASURY_ADDRESS ?? deployment.address;
const key = (n) =>
  readFileSync(`${process.env.HOME}/workspace/bnb-privacy-hackathon/${n}-key.txt`, "utf8").trim();
const reveal = process.argv.includes("--reveal");
const short = (h) => `${h.slice(0, 10)}…${h.slice(-6)}`;

const provider = new ethers.JsonRpcProvider(RPC, 97);
const agent = new ethers.Wallet(key("agent"), provider);
const vendor = new ethers.Wallet(key("recipient"), provider);
const artifact = JSON.parse(
  readFileSync(new URL("../artifacts/contracts/ConfidentialTreasury.sol/ConfidentialTreasury.json", import.meta.url), "utf8"),
);
const treasury = new ethers.Contract(ADDRESS, artifact.abi, agent);

console.log("🤖 demo agent", agent.address);
console.log("🏦 treasury  ", ADDRESS, "(BSC testnet)");
console.log("🧾 vendor    ", vendor.address);
console.log("⛽ agent tBNB", ethers.formatEther(await provider.getBalance(agent.address)));

setFhevmRuntimeConfig({});
await initFhevmRuntime();
const sepoliaProvider = new ethers.JsonRpcProvider(
  process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com",
  11155111,
);
const client = createFhevmClient({
  provider,
  chain: bscTestnet,
  options: { keyVerification: { chain: sepolia, client: sepoliaProvider } },
});

async function payEncrypted(amountUnits, memo) {
  const enc = await client.encryptValue({
    value: { type: "uint64", value: amountUnits },
    contractAddress: ADDRESS,
    userAddress: agent.address,
  });
  const memoHash = ethers.keccak256(ethers.toUtf8Bytes(memo));
  const tx = await treasury.pay(vendor.address, enc.encryptedValue, enc.inputProof, memoHash);
  const receipt = await tx.wait();
  console.log(`💸 payment submitted  tx=${short(receipt.hash)}  amount=██████ (encrypted)  memoHash=${short(memoHash)}`);
  return receipt;
}

// Task list the "agent" works through. Amounts exist only in this process
// memory and inside ciphertexts — the log below never shows them.
console.log("\n— task 1: pay vendor invoice INV-1042 (within budget)");
await payEncrypted(120_000000n, "INV-1042"); // 120.000000 units
console.log("\n— task 2: pay vendor invoice INV-1043 (attempted overspend)");
await payEncrypted(500_000000n, "INV-1043"); // clamped to 0 onchain if over budget

console.log("\n🔒 public view: two payment txs, ciphertext handles only.");
console.log("   An observer cannot tell which one paid, or how much.");

if (reveal) {
  const transportKeyPair = await client.generateTransportKeyPair();
  const signedPermit = await client.signDecryptionPermit({
    contractAddresses: [ADDRESS],
    startTimestamp: Math.floor(Date.now() / 1000),
    durationSeconds: 86400,
    signerAddress: agent.address,
    signer: agent,
    transportKeyPair,
  });
  const remaining = await client.decryptValue({
    encryptedValue: await treasury.remainingBudget(),
    contractAddress: ADDRESS,
    transportKeyPair,
    signedPermit,
  });
  console.log(`\n🔓 agent privately decrypted remaining budget: ${remaining.value} units`);
}

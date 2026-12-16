// Deploy ConfidentialTreasury to BSC testnet (chain 97).
// Keys are read from chmod-600 files OUTSIDE the repo and never printed.
// Usage: node scripts/deploy-bsc-testnet.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { ethers } from "ethers";

const RPC = process.env.BSC_TESTNET_RPC_URL ?? "https://data-seed-prebsc-1-s1.bnbchain.org:8545";
const key = (n) =>
  readFileSync(`${process.env.HOME}/workspace/bnb-privacy-hackathon/${n}-key.txt`, "utf8").trim();

const provider = new ethers.JsonRpcProvider(RPC, 97);
const owner = new ethers.Wallet(key("deployer"), provider);
const agent = new ethers.Wallet(key("agent"), provider);

const balance = await provider.getBalance(owner.address);
console.log("deployer", owner.address, "tBNB", ethers.formatEther(balance));
console.log("agent   ", agent.address, "tBNB", ethers.formatEther(await provider.getBalance(agent.address)));
if (balance < ethers.parseEther("0.005")) {
  console.error("Not enough tBNB to deploy safely. Claim from the BNB Chain Telegram bot faucet first.");
  process.exit(1);
}

const artifact = JSON.parse(
  readFileSync(new URL("../artifacts/contracts/ConfidentialTreasury.sol/ConfidentialTreasury.json", import.meta.url), "utf8"),
);
const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, owner);
const treasury = await factory.deploy(agent.address);
await treasury.waitForDeployment();
const address = await treasury.getAddress();
console.log("ConfidentialTreasury deployed:", address);
console.log("owner:", await treasury.owner(), "agent:", await treasury.agent());
console.log("explorer: https://testnet.bscscan.com/address/" + address);
console.log("deployer tBNB after:", ethers.formatEther(await provider.getBalance(owner.address)));

const deployment = {
  network: "bscTestnet",
  chainId: 97,
  contract: "ConfidentialTreasury",
  address,
  owner: owner.address,
  agent: agent.address,
  deployedAt: new Date().toISOString(),
};
writeFileSync(new URL("../deployment.json", import.meta.url), JSON.stringify(deployment, null, 2) + "\n");
console.log("wrote deployment.json");

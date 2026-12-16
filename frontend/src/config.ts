import { createConfig, http, injected } from "wagmi";
import { fallback } from "viem";
import { bscTestnet } from "wagmi/chains";

export const TREASURY_ADDRESS = "0xAfe21922d4960a06734a2E268BbfD39Fa8BCb4fa" as const;
export const EXPLORER = "https://testnet.bscscan.com";
/** Amounts are 6-decimal stablecoin-style units (1_000000 = 1.00). */
export const DECIMALS = 6;

export const wagmiConfig = createConfig({
  chains: [bscTestnet],
  connectors: [injected()],
  transports: {
    // Multiple public BSC testnet RPCs with fast failover: a single endpoint
    // (or its :8545 port) being unreachable from a visitor's network must not
    // leave the page silently stuck on loading placeholders.
    [bscTestnet.id]: fallback(
      [
        "https://data-seed-prebsc-1-s1.bnbchain.org:8545",
        "https://data-seed-prebsc-2-s1.bnbchain.org:8545",
        "https://data-seed-prebsc-1-s2.bnbchain.org:8545",
        "https://data-seed-prebsc-2-s2.bnbchain.org:8545",
        "https://bsc-testnet-rpc.publicnode.com",
        "https://bsc-testnet.drpc.org",
      ].map((url) => http(url, { timeout: 6_000, retryCount: 0 })),
      { rank: false },
    ),
  },
});

export const treasuryAbi = [
  { type: "function", name: "owner", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "agent", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "auditor", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "paused", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
  { type: "function", name: "paymentCount", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "recipientCount", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "balance", stateMutability: "view", inputs: [], outputs: [{ type: "bytes32" }] },
  { type: "function", name: "remainingBudget", stateMutability: "view", inputs: [], outputs: [{ type: "bytes32" }] },
  { type: "function", name: "totalSpent", stateMutability: "view", inputs: [], outputs: [{ type: "bytes32" }] },
  {
    type: "function",
    name: "recipientBalance",
    stateMutability: "view",
    inputs: [{ name: "who", type: "address" }],
    outputs: [{ type: "bytes32" }],
  },
  {
    type: "function",
    name: "fund",
    stateMutability: "nonpayable",
    inputs: [
      { name: "amount", type: "bytes32" },
      { name: "inputProof", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "setBudget",
    stateMutability: "nonpayable",
    inputs: [
      { name: "amount", type: "bytes32" },
      { name: "inputProof", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "topUpBudget",
    stateMutability: "nonpayable",
    inputs: [
      { name: "amount", type: "bytes32" },
      { name: "inputProof", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "pay",
    stateMutability: "nonpayable",
    inputs: [
      { name: "recipient", type: "address" },
      { name: "amount", type: "bytes32" },
      { name: "inputProof", type: "bytes" },
      { name: "memoHash", type: "bytes32" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "setAuditor",
    stateMutability: "nonpayable",
    inputs: [{ name: "auditor_", type: "address" }],
    outputs: [],
  },
  {
    type: "function",
    name: "setPaused",
    stateMutability: "nonpayable",
    inputs: [{ name: "paused_", type: "bool" }],
    outputs: [],
  },
] as const;

export function formatUnits(v: bigint): string {
  const base = 10n ** BigInt(DECIMALS);
  const whole = v / base;
  const frac = (v % base).toString().padStart(DECIMALS, "0").slice(0, 2);
  return `${whole.toLocaleString()}.${frac}`;
}

export function parseUnits(s: string): bigint {
  const [whole, frac = ""] = s.trim().split(".");
  return BigInt(whole || "0") * 10n ** BigInt(DECIMALS) + BigInt(frac.padEnd(DECIMALS, "0").slice(0, DECIMALS) || "0");
}

export const shortAddr = (a?: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—");
export const shortHandle = (h?: string) => (h ? `${h.slice(0, 10)}…${h.slice(-6)}` : "—");

# Confidential Agent Treasury

**Encrypted AI-agent spending budgets on BNB Chain, powered by Zama Protocol FHE.**

BNB Privacy Hackathon · Zama track (Confidential Onchain Finance) · BSC testnet

- **Live app:** https://vunguyet.github.io/confidential-agent-treasury/ (demo mode works without a wallet)
- **Code:** https://github.com/vunguyet/confidential-agent-treasury
- **Contract (BSC testnet, chain 97):** [`0xAfe21922d4960a06734a2E268BbfD39Fa8BCb4fa`](https://testnet.bscscan.com/address/0xAfe21922d4960a06734a2E268BbfD39Fa8BCb4fa)

## The problem

Companies are starting to give AI agents real budgets — paying vendors, buying
API credits, settling invoices. On a public chain that leaks everything:
payment amounts, which vendors you use, how much budget is left, and exactly
when you top up. Competitors can read your agent's entire spending strategy
from the explorer.

## The product

Confidential Agent Treasury keeps the treasury balance, the agent's budget,
every payment amount and every recipient balance **FHE-encrypted end to end**
(`euint64`), while the contract still enforces the one rule that matters:

> **The agent cannot overspend — and nobody can see the budget it is capped by.**

- **Owner** funds the treasury and sets an encrypted per-agent budget.
- **AI agent** pays recipients with encrypted amounts. The contract checks
  `amount ≤ remainingBudget ∧ amount ≤ balance` homomorphically
  (`FHE.le` + `FHE.and` + `FHE.select`). An overspend pays exactly **0** —
  the transaction succeeds identically, the event is identical, and neither
  the budget nor the outcome leaks to observers.
- **Recipient** decrypts only their own cumulative received total.
- **Auditor** can be granted selective decryption of treasury totals
  (balance / budget / spent) for compliance — never recipient balances,
  and nothing ever becomes public.

Zama's track brief explicitly suggests *"confidential balances and payments
for AI agents"*; this is that product, built agent-first (the demo spender is
an autonomous Node agent, `scripts/demo-agent.mjs`).

## Confidentiality design

| Data | Public | Agent | Recipient | Owner | Auditor (granted) |
|---|---|---|---|---|---|
| Treasury balance | 🔒 | 🔒 | 🔒 | ✅ | ✅ |
| Remaining budget | 🔒 | ✅ | 🔒 | ✅ | ✅ |
| Payment amount | 🔒 | own | own total | 🔒 (totals only) | 🔒 |
| Recipient total | 🔒 | 🔒 | ✅ own | 🔒 | 🔒 |
| Recipient address | ✅ | ✅ | ✅ | ✅ | ✅ |
| Was an overspend clamped? | 🔒 | infer | infer | infer | infer |

Key design points:

- **No plaintext anywhere onchain.** Inputs are external encrypted values
  with ZK input proofs; storage holds handles; events carry handles and
  addresses only; memos are hashed (`memoHash`), never plaintext.
- **No branching on encrypted values.** The cap is a homomorphic select, so
  success/revert and logs cannot distinguish a clamped overspend from a real
  payment. There is no "insufficient budget" error to probe.
- **ACL discipline.** Every FHE operation creates a fresh handle, so the
  contract re-grants `allowThis` + role grants after every mutation
  (`_grantTreasuryHandles`). The agent can decrypt its remaining budget and
  spend total but **never** the treasury balance behind it.
- **Browser-side crypto.** Encryption happens in the user's browser;
  input proofs and user decryption (EIP-712 permit) go through the keyless
  Zama testnet relayer directly from the browser. No backend, no API key.

## Architecture

```
contracts/ConfidentialTreasury.sol   FHE treasury (ZamaBscConfig, chain 97)
test/ConfidentialTreasury.ts         17 mock-FHE tests
scripts/deploy-bsc-testnet.mjs       deploy (keys outside repo, never printed)
scripts/demo-agent.mjs               autonomous agent: pays, overspends, redacted log
scripts/run-live-loop.mjs            real BSC-testnet loop + decrypt checks (evidence json)
frontend/                            React + wagmi + viem + @fhevm/sdk
  src/App.tsx                        role switcher, consoles, visibility matrix
  src/fhe.ts                         browser encrypt/decrypt via Zama relayer
  src/config.ts                      contract address + ABI
deployment.json                      live deployment record
```

Pinned stack: Hardhat 3.25.0, `@fhevm/solidity` 0.14.9,
`@fhevm/hardhat-plugin-v3` 0.14.2, `@fhevm/sdk` 0.14.10, solc 0.8.27,
React 19, wagmi 3, viem 2.

## Internal ledger vs cUSDCMock wrapper — decision

The Zama BSC testnet deployment ships a confidential-token registry with
USDCMock/cUSDCMock (ERC-7984-style wrapper). We deliberately built on an
**internal encrypted ledger** for this submission:

- **Reliability:** the BSC testnet FHE deployment is days old; the registry
  wrapper integration surface (wrap → transferFrom with encrypted amounts →
  unwrap) is the least-tested part, and a failure there would block the whole
  demo. The ledger path is fully proven by our test suite.
- **The novel logic is identical either way:** budget caps, clamp semantics,
  ACL design and selective disclosure live in the treasury contract. The
  ledger is a balance mapping; swapping it for cUSDCMock custody changes
  `fund`/`pay` plumbing, not the confidentiality design.
- **Mainnet-readiness path:** (1) custody cUSDT/cUSDC via the registry
  wrapper — owner wraps and transfers into the treasury, `pay` transfers
  encrypted tokens to recipients who can unwrap; (2) per-agent budgets become
  a mapping for multi-agent treasuries; (3) budget epochs/expiry and
  per-payment caps as additional encrypted policy; (4) recipient withdrawal
  to plaintext via the wrapper's unwrap + public-decrypt proof. Amounts
  already use 6-decimal stablecoin units, so no unit migration is needed.

## Live deployment (BSC testnet, chain 97)

| Item | Value |
|---|---|
| ConfidentialTreasury | [`0xAfe21922d4960a06734a2E268BbfD39Fa8BCb4fa`](https://testnet.bscscan.com/address/0xAfe21922d4960a06734a2E268BbfD39Fa8BCb4fa) |
| Owner | `0xfe154542B99cFbA69DFCf9802C974403Ed621D89` |
| Agent | `0xb15a792f5618BB923C13C8b291C6B0B318021633` |
| Spike contract (earlier) | `0xf0eF45d9cf92E22b1b184767953A760aE8DC3BDD` |

Testnet only, mock units, no real funds anywhere.

## Live end-to-end loop — executed on BSC testnet (2026-12-16)

The full loop was run for real against the deployed contract with
`@fhevm/sdk` (encrypt → input proof via the Zama testnet relayer → tx →
EIP-712 user decryption), via `scripts/run-live-loop.mjs`. FHE key
verification used a real Sepolia RPC (`options.keyVerification`); no shim.
Raw evidence: [`scripts/live-loop-evidence.json`](scripts/live-loop-evidence.json).

| Step | Tx (BscScan testnet) | Result |
|---|---|---|
| Owner funds 1000 (encrypted) | [`0x7ea29bc0…656f02`](https://testnet.bscscan.com/tx/0x7ea29bc0ec43952ad32da00db3ffd7a319c7982c59ebc15b4646f0b367656f02) | ✅ status 1 |
| Owner sets agent budget 300 (encrypted) | [`0x5a29bc7f…877f03`](https://testnet.bscscan.com/tx/0x5a29bc7f10857947a1f8974ed14440b3438e2734734fb797eb9802ba11877f03) | ✅ status 1 |
| Agent pays recipient 120 (encrypted) | [`0x94d7f6ec…fdd39`](https://testnet.bscscan.com/tx/0x94d7f6eccaf796375611ed2da60e6f28a3816f5d7ecdb3b0db14b49c6bbfdd39) | ✅ status 1 |
| Agent overspend attempt 500 (remaining 180) | [`0x57bb600b…25134`](https://testnet.bscscan.com/tx/0x57bb600ba6b62631648b43af102bf99d109ed2a94a4f0df76a4cb0208b725134) | ✅ status 1, clamped to 0 |
| Owner grants auditor `0xC0602cD5…1e8FB8` | [`0x1ddfb3c1…bd4e6`](https://testnet.bscscan.com/tx/0x1ddfb3c16a07f877c2ff0999cf3b10b37922915f1bc8c3f2c6279573901bd4e6) | ✅ status 1 |

Decrypt checks after the loop (user decryption via relayer, all verified):

- **Owner:** balance **880**, remaining budget **180**, total spent **120**
- **Recipient** (`0x673F1cD4…c52f20`): own total **120** — the 500 overspend
  paid exactly 0
- **Stranger:** decrypt of the balance handle **denied** (not authorized)
- **Auditor:** balance **880**, remaining budget **180**, total spent **120**;
  recipient total **denied** — selective disclosure works as designed

Onchain after: `paymentCount = 2`, `recipientCount = 1`. Total gas for the
5 transactions: **0.0002447159 tBNB** (owner 0.0000918306, agent
0.0001528853). Amounts never appear in calldata, storage, or events — only
handles; check any tx above on BscScan.

## Run it

```bash
# contracts + tests
npm install
npx hardhat test            # 17 mock-FHE tests

# deploy (needs tBNB; keys read from chmod-600 files outside the repo)
npm run compile
node scripts/deploy-bsc-testnet.mjs

# frontend
cd frontend && npm install && npm run dev     # or npm run build (static)
```

Frontend flow: connect a wallet on BSC testnet (or toggle **Demo mode** to
preview with mock data, no wallet needed), switch roles
Owner → Agent → Recipient → Auditor, fund → set budget → pay → try to
overspend → decrypt as each role. Encryption/decryption run in the browser
against the Zama testnet relayer.

Demo agent (autonomous spender with a redacted public log):

```bash
node scripts/demo-agent.mjs            # pays a vendor, attempts an overspend
node scripts/demo-agent.mjs --reveal   # + agent privately decrypts remaining budget
```

## Tests (17 passing, mock FHE)

Happy path · overspend clamped to 0 · over-balance clamped · exact-budget
drain · zero payment · multiple recipients · recipient isolation ·
stranger/agent decrypt denial · auditor grant + future-handle revoke ·
auditor never sees recipient balances · budget reset/top-up · funding
accumulates · access control · pause · agent rotation · large amounts
(1e15 units) · events carry handles only.

## Judging-rubric mapping (Zama track)

- **Use case — confidentiality essential:** agent budgets/vendors/spend are
  competitively sensitive; without FHE the product cannot exist onchain.
- **Confidentiality design:** table above; homomorphic cap with
  indistinguishable clamp; selective auditor disclosure; recipient isolation.
- **Functionality end-to-end on BSC testnet:** live contract, browser
  encrypt → pay → decrypt loop, autonomous demo agent.
- **UX of encrypted state:** role switcher, ciphertext-first stat cards,
  one-click user decryption, visibility matrix, demo mode for judges.
- **Mainnet readiness:** NatSpec'd contract, 17 tests, pinned versions,
  documented wrapper migration path, honest limitations below.

## Limitations (honest)

- **ACL grants cannot be revoked** in FHEVM: clearing the auditor (or
  rotating the agent) stops grants on *future* handles only; already-granted
  handles stay decryptable by that address. Mitigation: grant late; transact
  after clearing to rotate handles.
- **Recipient addresses and payment timing/count are public** (amounts are
  not). Full metadata privacy would need relayers/mixnets on top.
- **Internal ledger credits** are not yet backed by wrapped cUSDCMock — see
  the decision section for the migration path. Do not use for real value.
- **Single agent / single budget** per treasury in this version; multi-agent
  is a mapping away.
- **Decryption latency** depends on the Zama testnet relayer; the UI surfaces
  progress but cannot speed it up.
- Amounts are `euint64` (max ≈ 1.8e19 units ≈ 1.8e13 whole tokens at 6
  decimals) — ample for budgets, stated for completeness.

## License

MIT (see LICENSE). Zama's FHEVM libraries used by this project are licensed
separately under BSD-3-Clause-Clear by ZAMA.

# HackQuest Submission Draft — BNB Privacy Hackathon

Track: **Zama — Confidential Onchain Finance**
Deadline: 2027-01-15 23:59 UTC (2027-01-16 06:59 +07)

## Project name

Confidential Agent Treasury

## Tagline

Encrypted AI-agent spending budgets on BNB Chain — the agent cannot
overspend, and nobody can see the budget it is capped by.

## Links

- Codebase: https://github.com/vunguyet/confidential-agent-treasury
- Live app: https://vunguyet.github.io/confidential-agent-treasury/
- X post: `<X_POST_URL>` *(post the thread below from @noctisbitcoin, link tweet 1)*
- Pitch video: `<YOUTUBE_URL>` *(record the 3-minute script below)*
- Contract (BSC testnet, chain 97):
  https://testnet.bscscan.com/address/0xAfe21922d4960a06734a2E268BbfD39Fa8BCb4fa

## Description

### Problem

Companies are starting to give AI agents real budgets — paying vendors,
buying API credits, settling invoices. On a public chain that leaks
everything: payment amounts, which vendors you use, how much budget is
left, and exactly when you top up. Competitors can read an agent's entire
spending strategy from the explorer. A spending cap enforced by a backend
is just a promise; a cap enforced onchain is public.

### Solution

Confidential Agent Treasury keeps the treasury balance, the agent's budget,
every payment amount and every recipient balance FHE-encrypted end to end
(`euint64`, Zama Protocol on BSC testnet), while the contract still enforces
the one rule that matters: **the agent cannot overspend — and nobody can see
the budget it is capped by.**

- The **owner** funds the treasury and sets an encrypted per-agent budget.
- The **AI agent** pays recipients with encrypted amounts. The contract
  checks `amount ≤ remainingBudget ∧ amount ≤ balance` homomorphically
  (`FHE.le` + `FHE.and` + `FHE.select`). An overspend pays exactly 0 — the
  transaction succeeds identically, the event is identical, and neither the
  budget nor the outcome leaks to observers. There is no "insufficient
  budget" error to probe.
- The **recipient** decrypts only their own cumulative received total.
- An **auditor** can be granted selective decryption of treasury totals
  (balance / budget / spent) for compliance — never recipient balances, and
  nothing ever becomes public.

The demo spender is an autonomous Node agent (`scripts/demo-agent.mjs`) that
pays a vendor, attempts an overspend, and prints a redacted public log —
agent-first, exactly the use case Zama's brief suggests ("confidential
balances and payments for AI agents").

### Confidentiality design

| Data | Public | Agent | Recipient | Owner | Auditor (granted) |
|---|---|---|---|---|---|
| Treasury balance | 🔒 | 🔒 | 🔒 | ✅ | ✅ |
| Remaining budget | 🔒 | ✅ | 🔒 | ✅ | ✅ |
| Payment amount | 🔒 | own | own total | 🔒 (totals only) | 🔒 |
| Recipient total | 🔒 | 🔒 | ✅ own | 🔒 | 🔒 |
| Recipient address | ✅ | ✅ | ✅ | ✅ | ✅ |
| Was an overspend clamped? | 🔒 | infer | infer | infer | infer |

- **No plaintext anywhere onchain.** Inputs are external encrypted values
  with ZK input proofs; storage holds handles; events carry handles and
  addresses only; memos are hashed, never plaintext.
- **No branching on encrypted values.** The cap is a homomorphic select, so
  success/revert and logs cannot distinguish a clamped overspend from a real
  payment.
- **ACL discipline.** Every FHE operation creates a fresh handle, so the
  contract re-grants `allowThis` plus role grants after every mutation. The
  agent can decrypt its remaining budget and spend total but never the
  treasury balance behind it.
- **Browser-side crypto.** Encryption happens in the user's browser; input
  proofs and user decryption (EIP-712 permit) go through the keyless Zama
  testnet relayer directly from the browser. No backend, no API key.

### Track fit — Zama Confidential Onchain Finance

- Confidential finance app built on Zama Protocol FHE, deployed and live on
  **BSC testnet** (chain 97) as required:
  `0xAfe21922d4960a06734a2E268BbfD39Fa8BCb4fa`.
- Deployed contract + usable interface: React/wagmi frontend with
  Owner/Agent/Recipient/Auditor role switcher, ciphertext-first stat cards,
  one-click user decryption, a "who can see what" visibility matrix, and a
  no-wallet demo mode for judges.
- 17 mock-FHE tests cover the cap, clamp semantics, recipient isolation,
  decrypt denial, auditor grant/revoke-of-future-handles, pause and agent
  rotation.
- **Live loop executed end-to-end on BSC testnet (2026-12-16):** owner
  funded 1000 and set a 300 budget (encrypted), the agent paid 120, then
  attempted a 500 overspend against the remaining 180 — clamped to exactly
  0. Verified by user decryption: owner 880/180/120, recipient own total
  120, stranger denied, granted auditor sees treasury totals (880/180/120)
  but is denied the recipient total. `paymentCount = 2`,
  `recipientCount = 1`, total gas 0.0002447159 tBNB. Transactions:
  [fund](https://testnet.bscscan.com/tx/0x7ea29bc0ec43952ad32da00db3ffd7a319c7982c59ebc15b4646f0b367656f02) ·
  [budget](https://testnet.bscscan.com/tx/0x5a29bc7f10857947a1f8974ed14440b3438e2734734fb797eb9802ba11877f03) ·
  [pay 120](https://testnet.bscscan.com/tx/0x94d7f6eccaf796375611ed2da60e6f28a3816f5d7ecdb3b0db14b49c6bbfdd39) ·
  [overspend 500 → 0](https://testnet.bscscan.com/tx/0x57bb600ba6b62631648b43af102bf99d109ed2a94a4f0df76a4cb0208b725134) ·
  [grant auditor](https://testnet.bscscan.com/tx/0x1ddfb3c16a07f877c2ff0999cf3b10b37922915f1bc8c3f2c6279573901bd4e6).
  Reproduce with `node scripts/run-live-loop.mjs`; raw evidence in
  `scripts/live-loop-evidence.json`.
- Mainnet-readiness path documented in the README: custody wrapped
  cUSDC/cUSDT via Zama's confidential-token registry, multi-agent budget
  mapping, budget epochs/expiry, recipient unwrap. Amounts already use
  6-decimal stablecoin units.

### Honest limitations

- **Internal encrypted ledger, not yet wrapped-token custody.** Balances are
  ledger credits inside the treasury contract rather than cUSDCMock held via
  the registry wrapper — a deliberate reliability choice on a days-old BSC
  testnet FHE deployment; the budget-cap/ACL logic is identical either way,
  and the migration path is documented. Testnet only, mock units, no real
  funds.
- **ACL grants cannot be revoked** in FHEVM: clearing the auditor or rotating
  the agent stops grants on future handles only; already-granted handles stay
  decryptable by that address. Mitigation: grant late, transact after
  clearing to rotate handles.
- **Recipient addresses and payment timing/count are public** (amounts are
  not). Full metadata privacy would need relayers/mixnets on top.
- **Single agent / single budget** per treasury in this version.
- **Decryption latency** depends on the Zama testnet relayer.

## Demo flow script (3 minutes)

1. **0:00–0:25 — Problem.** "AI agents are getting real budgets. On a public
   chain, every payment, vendor and remaining budget is readable by
   competitors. We built a treasury where the budget is encrypted — and the
   cap is still enforced by the contract." Show the app landing + visibility
   matrix.
2. **0:25–0:55 — Owner sets up.** Connect owner wallet (BSC testnet), fund
   the treasury, set an encrypted agent budget. Point at the ciphertext
   handles on BscScan: amounts never appear.
3. **0:55–1:35 — Agent pays.** Switch to Agent role (or run
   `node scripts/demo-agent.mjs`): pay a vendor an encrypted amount. Show the
   redacted public log — address and handle only.
4. **1:35–2:10 — Overspend attempt.** Agent tries to pay more than the
   remaining budget. Transaction succeeds, event identical, recipient gets
   exactly 0. "No revert, no error, no leak — the cap is a homomorphic
   select."
5. **2:10–2:40 — Selective decryption.** Recipient decrypts only their own
   total. Grant the auditor: auditor decrypts treasury totals, still cannot
   see recipient balances. A stranger's decrypt attempt fails.
6. **2:40–3:00 — Close.** Recap: encrypted budgets, enforced caps, selective
   disclosure, live on BSC testnet today; mainnet path via wrapped cUSDC.
   Show contract address + repo.

## X thread draft (@noctisbitcoin)

1/ AI agents are getting real budgets. On a public chain that means every
payment, vendor, and remaining budget is readable by your competitors.

We built Confidential Agent Treasury for the @BNBCHAIN Privacy Hackathon
(Zama track): encrypted agent budgets where the cap is enforced by the
contract — and nobody can see the budget. 🧵 #ZamaDeveloperProgram

2/ The treasury balance, agent budget, payment amounts and recipient
balances are all FHE-encrypted (euint64) with @zama Protocol on BSC
testnet. The contract checks amount ≤ budget homomorphically.

Overspend? It pays exactly 0. Same transaction, same event, no leak. There
is no "insufficient budget" error to probe.

3/ Selective disclosure built in:
• Recipient decrypts only their own total
• Auditor can be granted treasury totals — never recipient balances
• The agent sees its remaining budget, never the treasury behind it
• Nothing ever becomes public

4/ Live on BSC testnet today:
Contract: 0xAfe21922d4960a06734a2E268BbfD39Fa8BCb4fa
App: https://vunguyet.github.io/confidential-agent-treasury/
Code: https://github.com/vunguyet/confidential-agent-treasury

17 tests, autonomous demo agent, browser-side encryption via the keyless
Zama relayer. Built agent-first, for agents. 🔐

*(Handles verified 2026-12-16 against Zama's Season 6 post: tag @zama and
@BNBCHAIN, use #ZamaDeveloperProgram. Attach demo video or screenshots to
tweet 1.)*

## Hosting notes (internal — delete before submitting)

- Live since 2026-12-16: repo pushed to
  https://github.com/vunguyet/confidential-agent-treasury and demo hosted on
  GitHub Pages (`gh-pages` branch) at
  https://vunguyet.github.io/confidential-agent-treasury/ — verified loading
  with demo mode in the bundle. Redeploy: rebuild `frontend/`, push `dist/`
  contents to the `gh-pages` branch.
- Re-verify the URL loads and demo mode renders right before submitting, and
  again before the judging window (ends 2027-01-22).

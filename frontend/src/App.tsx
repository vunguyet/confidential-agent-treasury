import { useMemo, useState } from "react";
import {
  useAccount,
  useConnect,
  useDisconnect,
  useReadContracts,
  useSwitchChain,
  useWalletClient,
  useWriteContract,
} from "wagmi";
import { bscTestnet } from "wagmi/chains";
import { keccak256, toBytes, zeroAddress, zeroHash } from "viem";
import {
  EXPLORER,
  TREASURY_ADDRESS,
  formatUnits,
  parseUnits,
  shortAddr,
  shortHandle,
  treasuryAbi,
} from "./config";
import { decryptHandle, encryptAmount } from "./fhe";

type Role = "owner" | "agent" | "recipient" | "auditor";
const ROLES: { id: Role; label: string; blurb: string }[] = [
  { id: "owner", label: "👑 Owner", blurb: "Funds the treasury, sets the encrypted agent budget, grants auditor access." },
  { id: "agent", label: "🤖 AI Agent", blurb: "Pays vendors with encrypted amounts. Cannot overspend — the cap is enforced homomorphically." },
  { id: "recipient", label: "🧾 Recipient", blurb: "Decrypts only their own received total. Sees nothing about budget or other vendors." },
  { id: "auditor", label: "🔍 Auditor", blurb: "Selective disclosure: decrypts treasury totals only while granted by the owner." },
];

type LogLine = { text: string; kind: "info" | "ok" | "err" };

const DEMO = {
  balance: 880_000000n,
  remainingBudget: 180_000000n,
  totalSpent: 120_000000n,
  recipientBalance: 120_000000n,
  paymentCount: 2n,
  recipientCount: 1n,
};

export default function App() {
  const { address, isConnected, chainId } = useAccount();
  const { connect, connectors, isPending: connecting } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain } = useSwitchChain();
  const { data: walletClient } = useWalletClient();
  const { writeContractAsync } = useWriteContract();

  const [role, setRole] = useState<Role>("owner");
  const [demoMode, setDemoMode] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [log, setLog] = useState<LogLine[]>([]);
  const [revealed, setRevealed] = useState<Record<string, bigint>>({});

  const [fundAmt, setFundAmt] = useState("1000");
  const [budgetAmt, setBudgetAmt] = useState("300");
  const [payTo, setPayTo] = useState("");
  const [payAmt, setPayAmt] = useState("120");
  const [memo, setMemo] = useState("INV-1042");
  const [auditorAddr, setAuditorAddr] = useState("");

  const live = isConnected && !demoMode;
  const wrongChain = isConnected && chainId !== bscTestnet.id;

  const reads = useReadContracts({
    contracts: [
      { address: TREASURY_ADDRESS, abi: treasuryAbi, functionName: "owner" },
      { address: TREASURY_ADDRESS, abi: treasuryAbi, functionName: "agent" },
      { address: TREASURY_ADDRESS, abi: treasuryAbi, functionName: "auditor" },
      { address: TREASURY_ADDRESS, abi: treasuryAbi, functionName: "paused" },
      { address: TREASURY_ADDRESS, abi: treasuryAbi, functionName: "paymentCount" },
      { address: TREASURY_ADDRESS, abi: treasuryAbi, functionName: "recipientCount" },
      { address: TREASURY_ADDRESS, abi: treasuryAbi, functionName: "balance" },
      { address: TREASURY_ADDRESS, abi: treasuryAbi, functionName: "remainingBudget" },
      { address: TREASURY_ADDRESS, abi: treasuryAbi, functionName: "totalSpent" },
      {
        address: TREASURY_ADDRESS,
        abi: treasuryAbi,
        functionName: "recipientBalance",
        args: [address ?? zeroAddress],
      },
    ],
    query: { enabled: !demoMode, refetchInterval: 15000 },
  });

  const chain = useMemo(() => {
    const r = reads.data;
    if (!r) return null;
    return {
      owner: r[0].result as string | undefined,
      agent: r[1].result as string | undefined,
      auditor: r[2].result as string | undefined,
      paused: r[3].result as boolean | undefined,
      paymentCount: r[4].result as bigint | undefined,
      recipientCount: r[5].result as bigint | undefined,
      balance: r[6].result as string | undefined,
      remainingBudget: r[7].result as string | undefined,
      totalSpent: r[8].result as string | undefined,
      recipientBalance: r[9].result as string | undefined,
    };
  }, [reads.data]);

  const push = (text: string, kind: LogLine["kind"] = "info") =>
    setLog((l) => [{ text, kind }, ...l].slice(0, 30));

  async function run(label: string, fn: () => Promise<void>) {
    setBusy(label);
    try {
      await fn();
    } catch (e: any) {
      push(`${label} failed: ${e?.shortMessage ?? e?.message ?? String(e)}`, "err");
    } finally {
      setBusy(null);
      reads.refetch();
    }
  }

  const demoNote = () => push("Demo mode: connect a wallet on BSC testnet to run this for real.", "info");

  const doFund = () =>
    run("Fund", async () => {
      if (!live || !address) return demoNote();
      push(`Encrypting ${fundAmt} units in your browser…`);
      const e = await encryptAmount(parseUnits(fundAmt), address);
      const hash = await writeContractAsync({
        address: TREASURY_ADDRESS, abi: treasuryAbi, functionName: "fund",
        args: [e.encryptedValue, e.inputProof],
      });
      push(`Funded. tx ${shortHandle(hash)} — explorer shows ciphertext only.`, "ok");
    });

  const doBudget = (topUp: boolean) =>
    run(topUp ? "Top up budget" : "Set budget", async () => {
      if (!live || !address) return demoNote();
      push(`Encrypting budget ${budgetAmt} units…`);
      const e = await encryptAmount(parseUnits(budgetAmt), address);
      const hash = await writeContractAsync({
        address: TREASURY_ADDRESS, abi: treasuryAbi,
        functionName: topUp ? "topUpBudget" : "setBudget",
        args: [e.encryptedValue, e.inputProof],
      });
      push(`Budget ${topUp ? "topped up" : "set"}. tx ${shortHandle(hash)}`, "ok");
    });

  const doPay = () =>
    run("Pay", async () => {
      if (!live || !address) return demoNote();
      if (!/^0x[0-9a-fA-F]{40}$/.test(payTo)) throw new Error("Enter a valid recipient address");
      push(`Encrypting payment of ${payAmt} units…`);
      const e = await encryptAmount(parseUnits(payAmt), address);
      const memoHash = memo ? keccak256(toBytes(memo)) : zeroHash;
      const hash = await writeContractAsync({
        address: TREASURY_ADDRESS, abi: treasuryAbi, functionName: "pay",
        args: [payTo as `0x${string}`, e.encryptedValue, e.inputProof, memoHash],
      });
      push(`Payment submitted. tx ${shortHandle(hash)} — if it exceeded the encrypted budget it paid 0, indistinguishably.`, "ok");
    });

  const doAuditor = (clear: boolean) =>
    run(clear ? "Clear auditor" : "Grant auditor", async () => {
      if (!live) return demoNote();
      const target = clear ? zeroAddress : (auditorAddr as `0x${string}`);
      if (!clear && !/^0x[0-9a-fA-F]{40}$/.test(auditorAddr)) throw new Error("Enter a valid auditor address");
      const hash = await writeContractAsync({
        address: TREASURY_ADDRESS, abi: treasuryAbi, functionName: "setAuditor", args: [target],
      });
      push(clear ? `Auditor cleared (future handles only). tx ${shortHandle(hash)}` : `Auditor granted selective disclosure. tx ${shortHandle(hash)}`, "ok");
    });

  const doDecrypt = (key: string, handle?: string) =>
    run("Decrypt", async () => {
      if (demoMode || !live) {
        const demoVal = (DEMO as any)[key] as bigint | undefined;
        if (demoVal !== undefined) {
          setRevealed((r) => ({ ...r, [key]: demoVal }));
          push(`Demo decrypt: ${key} = ${formatUnits(demoVal)} (mock data)`, "ok");
        }
        return;
      }
      if (!handle || !walletClient || !address) throw new Error("Wallet not ready");
      push("Sign the EIP-712 decryption permit in your wallet…");
      const value = await decryptHandle(handle, walletClient, address);
      setRevealed((r) => ({ ...r, [key]: value }));
      push(`Decrypted ${key}: ${formatUnits(value)} units — only you can see this.`, "ok");
    });

  const stat = (
    label: string,
    key: string,
    handle: string | undefined,
    canDecrypt: boolean,
    demoVal: bigint,
  ) => (
    <div className="stat" key={key}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">
        {revealed[key] !== undefined ? (
          <span className="revealed">{formatUnits(revealed[key])}</span>
        ) : (
          <span className="cipher">██████</span>
        )}
      </div>
      <div className="stat-handle" title={handle}>
        {demoMode ? "demo handle 0x9f3a…c41d" : shortHandle(handle)}
      </div>
      <button
        className="btn small"
        disabled={!!busy || (!canDecrypt && live)}
        onClick={() => doDecrypt(key, handle)}
        title={canDecrypt ? "User-decrypt via Zama relayer" : "Your role has no ACL grant for this handle"}
      >
        {busy === "Decrypt" ? "Decrypting…" : canDecrypt || !live ? "🔓 Decrypt" : "🔒 No access"}
      </button>
      {demoMode && <div className="stat-demo">mock: {formatUnits(demoVal)}</div>}
    </div>
  );

  const isOwner = !!address && !!chain?.owner && address.toLowerCase() === chain.owner.toLowerCase();
  const isAgent = !!address && !!chain?.agent && address.toLowerCase() === chain.agent.toLowerCase();
  const isAuditor = !!address && !!chain?.auditor && address.toLowerCase() === chain.auditor.toLowerCase();

  return (
    <div className="page">
      <header>
        <div className="brand">
          <div className="logo">🔐</div>
          <div>
            <h1>Confidential Agent Treasury</h1>
            <p>Encrypted AI-agent budgets on BNB Chain · Zama Protocol FHE · BSC testnet</p>
          </div>
        </div>
        <div className="wallet">
          <label className="demo-toggle">
            <input type="checkbox" checked={demoMode} onChange={(e) => setDemoMode(e.target.checked)} />
            Demo mode
          </label>
          {isConnected ? (
            <>
              <span className="addr">{shortAddr(address)}</span>
              {wrongChain ? (
                <button className="btn warn" onClick={() => switchChain({ chainId: bscTestnet.id })}>
                  Switch to BSC testnet
                </button>
              ) : (
                <span className="badge ok">BSC testnet</span>
              )}
              <button className="btn ghost" onClick={() => disconnect()}>Disconnect</button>
            </>
          ) : (
            <button
              className="btn primary"
              disabled={connecting}
              onClick={() => connect({ connector: connectors[0], chainId: bscTestnet.id })}
            >
              {connecting ? "Connecting…" : "Connect wallet"}
            </button>
          )}
        </div>
      </header>

      <section className="hero">
        <p>
          Companies give AI agents budgets — but onchain payments expose amounts, vendors and
          remaining budget to everyone. Here the budget, every payment and every balance stay{" "}
          <strong>FHE-encrypted</strong>, while the contract still enforces{" "}
          <em>“agent cannot overspend”</em> homomorphically. An overspend pays exactly 0 and is
          indistinguishable from a real payment.
        </p>
        <div className="meta">
          <span>
            Contract{" "}
            <a href={`${EXPLORER}/address/${TREASURY_ADDRESS}`} target="_blank" rel="noreferrer">
              {shortAddr(TREASURY_ADDRESS)}
            </a>
          </span>
          <span>Payments: {demoMode ? DEMO.paymentCount.toString() : chain?.paymentCount?.toString() ?? "…"}</span>
          <span>Recipients: {demoMode ? DEMO.recipientCount.toString() : chain?.recipientCount?.toString() ?? "…"}</span>
          <span>{chain?.paused ? "⏸ Paused" : "▶ Active"}</span>
          {!demoMode && chain && (
            <span>
              Owner {shortAddr(chain.owner)} · Agent {shortAddr(chain.agent)} · Auditor{" "}
              {chain.auditor && chain.auditor !== zeroAddress ? shortAddr(chain.auditor) : "none"}
            </span>
          )}
          {live && (
            <span className="badge">
              You are: {isOwner ? "Owner" : isAgent ? "Agent" : isAuditor ? "Auditor" : "Observer"}
            </span>
          )}
        </div>
      </section>

      <nav className="roles">
        {ROLES.map((r) => (
          <button key={r.id} className={role === r.id ? "role active" : "role"} onClick={() => setRole(r.id)}>
            {r.label}
          </button>
        ))}
      </nav>
      <p className="role-blurb">{ROLES.find((r) => r.id === role)?.blurb}</p>

      <section className="stats">
        {stat("Treasury balance", "balance", chain?.balance, isOwner || isAuditor, DEMO.balance)}
        {stat("Remaining agent budget", "remainingBudget", chain?.remainingBudget, isOwner || isAgent || isAuditor, DEMO.remainingBudget)}
        {stat("Total spent", "totalSpent", chain?.totalSpent, isOwner || isAgent || isAuditor, DEMO.totalSpent)}
        {stat("Your received total", "recipientBalance", chain?.recipientBalance, true, DEMO.recipientBalance)}
      </section>

      <section className="grid">
        {role === "owner" && (
          <div className="card">
            <h2>Owner console</h2>
            <label>Fund treasury (units)
              <input value={fundAmt} onChange={(e) => setFundAmt(e.target.value)} inputMode="decimal" />
            </label>
            <button className="btn primary" disabled={!!busy} onClick={doFund}>
              {busy === "Fund" ? "Encrypting…" : "🔒 Fund (encrypted)"}
            </button>
            <label>Agent budget (units)
              <input value={budgetAmt} onChange={(e) => setBudgetAmt(e.target.value)} inputMode="decimal" />
            </label>
            <div className="row">
              <button className="btn" disabled={!!busy} onClick={() => doBudget(false)}>Set budget</button>
              <button className="btn" disabled={!!busy} onClick={() => doBudget(true)}>Top up budget</button>
            </div>
            <label>Auditor address
              <input value={auditorAddr} onChange={(e) => setAuditorAddr(e.target.value)} placeholder="0x…" />
            </label>
            <div className="row">
              <button className="btn" disabled={!!busy} onClick={() => doAuditor(false)}>Grant auditor</button>
              <button className="btn ghost" disabled={!!busy} onClick={() => doAuditor(true)}>Clear auditor</button>
            </div>
            <p className="hint">Amounts are encrypted in your browser before signing. The chain only ever sees ciphertext.</p>
          </div>
        )}

        {role === "agent" && (
          <div className="card">
            <h2>Agent console</h2>
            <label>Recipient (vendor) address
              <input value={payTo} onChange={(e) => setPayTo(e.target.value)} placeholder="0x…" />
            </label>
            <label>Amount (units)
              <input value={payAmt} onChange={(e) => setPayAmt(e.target.value)} inputMode="decimal" />
            </label>
            <label>Memo (hashed onchain, never plaintext)
              <input value={memo} onChange={(e) => setMemo(e.target.value)} />
            </label>
            <button className="btn primary" disabled={!!busy} onClick={doPay}>
              {busy === "Pay" ? "Encrypting…" : "💸 Pay (encrypted)"}
            </button>
            <p className="hint">
              Try paying more than the remaining budget: the transaction still succeeds, pays 0,
              and reveals nothing — not even that it was clamped.
            </p>
          </div>
        )}

        {role === "recipient" && (
          <div className="card">
            <h2>Recipient console</h2>
            <p>
              Your cumulative received total is encrypted onchain. Only your wallet can decrypt
              it — not the owner, not the agent, not the auditor.
            </p>
            <button className="btn primary" disabled={!!busy} onClick={() => doDecrypt("recipientBalance", chain?.recipientBalance)}>
              🔓 Decrypt my received total
            </button>
            {revealed.recipientBalance !== undefined && (
              <p className="big-reveal">{formatUnits(revealed.recipientBalance)} units received</p>
            )}
          </div>
        )}

        {role === "auditor" && (
          <div className="card">
            <h2>Auditor console</h2>
            <p>
              With an owner grant you can decrypt treasury totals (balance, budget, spent) for
              compliance — without anything becoming public, and never recipient balances.
            </p>
            <div className="row">
              <button className="btn" disabled={!!busy} onClick={() => doDecrypt("balance", chain?.balance)}>Balance</button>
              <button className="btn" disabled={!!busy} onClick={() => doDecrypt("remainingBudget", chain?.remainingBudget)}>Budget</button>
              <button className="btn" disabled={!!busy} onClick={() => doDecrypt("totalSpent", chain?.totalSpent)}>Spent</button>
            </div>
            <p className="hint">
              Clearing the auditor stops grants on future handles; already-granted handles stay
              decryptable (FHEVM ACL limitation, documented in the README).
            </p>
          </div>
        )}

        <div className="card">
          <h2>Who can see what</h2>
          <table className="matrix">
            <thead>
              <tr><th></th><th>Public</th><th>Agent</th><th>Recipient</th><th>Owner</th><th>Auditor</th></tr>
            </thead>
            <tbody>
              <tr><td>Treasury balance</td><td>🔒</td><td>🔒</td><td>🔒</td><td>✅</td><td>✅*</td></tr>
              <tr><td>Remaining budget</td><td>🔒</td><td>✅</td><td>🔒</td><td>✅</td><td>✅*</td></tr>
              <tr><td>Payment amount</td><td>🔒</td><td>own</td><td>own total</td><td>🔒†</td><td>🔒</td></tr>
              <tr><td>Recipient total</td><td>🔒</td><td>🔒</td><td>✅ own</td><td>🔒</td><td>🔒</td></tr>
              <tr><td>Recipient address</td><td>✅</td><td>✅</td><td>✅</td><td>✅</td><td>✅</td></tr>
              <tr><td>Overspend clamped?</td><td>🔒</td><td>infer</td><td>infer</td><td>infer</td><td>infer</td></tr>
            </tbody>
          </table>
          <p className="hint">* only while granted · † owner sees totals move, not per-payment amounts</p>
        </div>
      </section>

      <section className="card log">
        <h2>Activity</h2>
        {log.length === 0 ? (
          <p className="hint">Connect a wallet (or enable Demo mode) and run a flow. Encryption happens locally; proofs/decryption use the Zama testnet relayer from your browser.</p>
        ) : (
          <ul>
            {log.map((l, i) => (
              <li key={i} className={l.kind}>{l.text}</li>
            ))}
          </ul>
        )}
      </section>

      <footer>
        BNB Privacy Hackathon · Zama Confidential Onchain Finance track · Testnet only, mock units,
        no real funds. Built with Zama Protocol FHE (euint64, FHE.le + FHE.select cap enforcement).
      </footer>
    </div>
  );
}

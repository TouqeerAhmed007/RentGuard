// OWNER: Noor. Balance and withdraw (W9, pull payments).
// Settlements only credit balances inside DepositVault; nothing is pushed to
// wallets during a lease. Here each party pulls its own credit with one
// withdraw() call. The amount shown is read from the vault on-chain, so it is
// exactly what withdraw() pays; the history is convenience (indexer, or the
// vault's events if the indexer is down).
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { formatEther } from "ethers";
import { useWallet } from "../wallet/WalletContext";
import { getContract } from "../lib/contracts";
import { runTx } from "../lib/tx";
import { useTxNotify } from "../components/TxToast";
import { Badge } from "../components/RoleRouter";
import { loadBalance, totals, type BalanceData } from "../lib/balance";

const box = { background: "var(--surface)", border: "1px solid var(--line)", borderRadius: 10, padding: "20px 24px", marginBottom: 18 } as const;
const cell = { padding: "8px 10px", borderBottom: "1px solid var(--line)", textAlign: "left" } as const;
const eth = (v: bigint) => formatEther(v);

export default function Balance() {
  const { account, provider, signer } = useWallet();
  const notify = useTxNotify();
  const reader = useMemo(() => (provider ? getContract("DepositVault", provider) : null), [provider]);
  const writer = useMemo(() => (signer ? getContract("DepositVault", signer) : null), [signer]);
  const errorAbis = useMemo(
    () => (signer ? [writer, getContract("LeaseRegistry", signer), getContract("DisputeResolver", signer)] : []),
    [signer, writer],
  );

  const [data, setData] = useState<BalanceData | null>(null);
  const [walletEth, setWalletEth] = useState<bigint | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!reader || !account || !provider) return;
    try {
      const [d, w] = await Promise.all([loadBalance(account, reader), provider.getBalance(account)]);
      setData(d);
      setWalletEth(w);
      setError(null);
    } catch (e: any) {
      setError(e?.shortMessage ?? e?.message ?? "Could not read the vault");
    }
  }, [reader, account, provider]);

  useEffect(() => { setData(null); load(); const t = setInterval(load, 5000); return () => clearInterval(t); }, [load]);

  async function withdraw() {
    if (!writer || !data) return;
    setBusy(true);
    const ok = await runTx(`Withdraw ${eth(data.available)} ETH`, () => writer.withdraw(), notify, errorAbis);
    setBusy(false);
    if (ok) await load();
  }

  if (!reader) return <p style={{ padding: 24 }}>DepositVault is not deployed on this network. Run scripts/deploy.ts.</p>;

  const t = data ? totals(data.history) : null;

  return (
    <main style={{ maxWidth: 860, margin: "0 auto", padding: "36px 32px 64px" }}>
      <h1 style={{ marginTop: 0, fontSize: "clamp(30px, 4vw, 40px)" }}>Balance</h1>
      {error && <p style={{ color: "#a11" }}>{error}</p>}
      {!data && !error && <p>Reading the vault…</p>}

      {data && (
        <>
          <section style={box}>
            <div style={{ fontSize: 14, color: "var(--ink-soft)" }}>Withdrawable from the RentGuard vault</div>
            <div style={{ fontFamily: "var(--display)", fontSize: 44, color: "var(--deed)", margin: "4px 0 14px", fontVariantNumeric: "tabular-nums" }}>{eth(data.available)} ETH</div>
            <button className="rg-btn-brass" onClick={withdraw} disabled={busy || data.available === 0n} style={{ fontSize: 15, padding: "9px 20px" }}>
              {busy ? "Withdrawing…" : data.available === 0n ? "Nothing to withdraw" : `Withdraw ${eth(data.available)} ETH`}
            </button>
            <p style={{ fontSize: 13, color: "#555", marginBottom: 0 }}>
              When a lease closes, the vault credits each party's share here instead of sending it automatically.
              Withdrawing sends the whole amount to this wallet in one transaction.
              {walletEth !== null && <> Wallet balance: {Number(formatEther(walletEth)).toLocaleString(undefined, { maximumFractionDigits: 4 })} ETH.</>}
            </p>
            {data.paused && (
              <p style={{ background: "#fef3c7", padding: 8, borderRadius: 4, marginBottom: 0 }}>
                The platform is paused for an emergency. New deposits are blocked, but withdrawing your credited balance still works.
              </p>
            )}
            {data.mismatch && (
              <p style={{ background: "#fef3c7", padding: 8, borderRadius: 4, marginBottom: 0 }}>
                The indexer shows {eth(data.indexerAvailable ?? 0n)} ETH but the vault holds {eth(data.available)} ETH for you
                (the indexer is probably still syncing). The amount above comes from the vault and is the one that counts.
              </p>
            )}
          </section>

          <section style={box}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <h2 style={{ margin: 0, fontSize: 24 }}>History</h2>
              {data.historySource === "indexer" && <Badge text="Indexer" colour="#1d6b2f" />}
              {data.historySource === "chain" && <span title={`Indexer not used: ${data.historyError}`}><Badge text="Chain (indexer unavailable)" colour="#8a6d00" /></span>}
              {t && data.history.length > 0 && (
                <span style={{ marginLeft: "auto", fontSize: 13, color: "#555" }}>
                  Credited {eth(t.credited)} · Withdrawn {eth(t.withdrawn)} ETH
                </span>
              )}
            </div>
            {data.historySource === "none" && <p style={{ color: "#666" }}>History is unavailable right now. Your balance above is still correct.</p>}
            {data.historySource !== "none" && data.history.length === 0 && <p style={{ color: "#666" }}>No credits or withdrawals yet. Shares are credited here when a lease closes.</p>}
            {data.history.length > 0 && (
              <table style={{ borderCollapse: "collapse", width: "100%", marginTop: 10 }}>
                <thead><tr style={{ background: "var(--limestone)" }}>{["Block", "Type", "Lease", "Amount"].map((h) => <th key={h} style={cell}>{h}</th>)}</tr></thead>
                <tbody>
                  {[...data.history].reverse().map((h, i) => (
                    <tr key={`${h.block}-${i}`}>
                      <td style={cell}>{h.block}</td>
                      <td style={cell}>{h.type === "credit" ? "Credited" : "Withdrawn"}</td>
                      <td style={cell}>{h.leaseId ? <Link to={`/leases/${h.leaseId}`}>#{h.leaseId}</Link> : "—"}</td>
                      <td style={{ ...cell, color: h.type === "credit" ? "var(--ivy)" : "var(--st-disputed)", fontVariantNumeric: "tabular-nums" }}>
                        {h.type === "credit" ? "+" : "−"}{eth(h.amount)} ETH
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}
    </main>
  );
}

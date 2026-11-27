// OWNER: Touqeer. Register/remove arbiters, pause/unpause, reassign stalled disputes.
import { useCallback, useEffect, useMemo, useState } from "react";
import { formatEther, isAddress } from "ethers";
import { useWallet } from "../wallet/WalletContext";
import { getContract } from "../lib/contracts";
import { openDisputes, isStalled, type Dispute } from "../lib/disputes";
import { runTx } from "../lib/tx";
import { useTxNotify } from "../components/TxToast";
import { Badge, short } from "../components/RoleRouter";
import { Deadline } from "./ArbiterPanel";

const PAUSABLE = ["LeaseRegistry", "DepositVault", "DisputeResolver"] as const;

export default function AdminPanel() {
  const { signer } = useWallet();
  const notify = useTxNotify();
  const resolver = useMemo(() => (signer ? getContract("DisputeResolver", signer) : null), [signer]);
  const [arbiters, setArbiters] = useState<string[]>([]);
  const [paused, setPaused] = useState<Record<string, boolean | null>>({});
  const [disputes, setDisputes] = useState<(Dispute & { stalled: boolean })[]>([]);
  const [newArbiter, setNewArbiter] = useState("");
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    if (!resolver || !signer) return;
    const list: string[] = [...(await resolver.getArbiters())];
    setArbiters(list);
    const p: Record<string, boolean | null> = {};
    for (const n of PAUSABLE) {
      const c = getContract(n, signer);
      try { p[n] = c ? await c.paused() : null; } catch { p[n] = null; }
    }
    setPaused(p);
    const block = await signer.provider.getBlock("latest");
    const now = block?.timestamp ?? Math.floor(Date.now() / 1000);
    const lower = new Set(list.map((a) => a.toLowerCase()));
    const open = await openDisputes(resolver);
    setDisputes(open.map((d) => ({ ...d, stalled: isStalled(d, now, lower.has(d.arbiter.toLowerCase())) })));
  }, [resolver, signer]);

  useEffect(() => { reload().catch(() => {}); }, [reload]);

  if (!resolver || !signer) return <p style={{ padding: 20 }}>DisputeResolver is not deployed on this network.</p>;

  const abis = [resolver, ...PAUSABLE.map((n) => getContract(n, signer))];
  const act = async (label: string, send: () => Promise<any>) => {
    setBusy(true);
    const ok = await runTx(label, send, notify, abis);
    setBusy(false);
    if (ok) await reload();
    return ok;
  };

  const validNew = isAddress(newArbiter);

  return (
    <div style={{ padding: 20, display: "grid", gap: 24, maxWidth: 900 }}>
      <section>
        <h3>Arbiters</h3>
        <p style={{ fontSize: 12, color: "#555" }}>
          Arbiters are assigned round robin and never to a party of the lease. The admin cannot choose who rules a dispute and cannot be an arbiter.
        </p>
        <ul>
          {arbiters.map((a) => (
            <li key={a}>
              <code>{a}</code>{" "}
              <button disabled={busy} onClick={() => window.confirm(`Remove arbiter ${a}? Their open disputes become reassignable.`) && act("Remove arbiter", () => resolver.removeArbiter(a))}>Remove</button>
            </li>
          ))}
          {!arbiters.length && <li>No arbiters registered. New disputes will stay unassigned.</li>}
        </ul>
        <input placeholder="0x… arbiter address" value={newArbiter} onChange={(e) => setNewArbiter(e.target.value.trim())} style={{ width: 380 }} />
        <button disabled={busy || !validNew} onClick={async () => { if (await act("Register arbiter", () => resolver.registerArbiter(newArbiter))) setNewArbiter(""); }}>Register</button>
        {newArbiter && !validNew && <span style={{ color: "#a11" }}> Not a valid address</span>}
      </section>

      <section>
        <h3>Emergency pause</h3>
        <p style={{ fontSize: 12, color: "#555" }}>Pausing stops lifecycle actions and rulings. Withdrawals of credited balances stay open.</p>
        {PAUSABLE.map((n) => {
          const c = getContract(n, signer);
          const state = paused[n];
          return (
            <div key={n} style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 6 }}>
              <span style={{ width: 140 }}>{n}</span>
              {state === null || state === undefined ? <Badge text="not deployed" colour="#999" /> : state ? <Badge text="Paused" colour="#b91c1c" /> : <Badge text="Running" colour="#1d6b2f" />}
              {c && state === false && <button disabled={busy} onClick={() => window.confirm(`Pause ${n}?`) && act(`Pause ${n}`, () => c.pause())}>Pause</button>}
              {c && state === true && <button disabled={busy} onClick={() => act(`Unpause ${n}`, () => c.unpause())}>Unpause</button>}
            </div>
          );
        })}
      </section>

      <section>
        <h3>Open disputes <button onClick={() => reload()}>↻</button></h3>
        {!disputes.length && <p>None.</p>}
        <table cellPadding={6} style={{ borderCollapse: "collapse" }}>
          <tbody>
            {disputes.map((d) => (
              <tr key={d.leaseId.toString()} style={{ borderTop: "1px solid #eee" }}>
                <td>Lease #{d.leaseId.toString()}</td>
                <td>{formatEther(d.claimAmount)} / {formatEther(d.deposit)} ETH</td>
                <td>{d.arbiter === "0x0000000000000000000000000000000000000000" ? "unassigned" : short(d.arbiter)}</td>
                <td><Deadline deadline={d.deadline} /></td>
                <td>
                  <button disabled={busy || !d.stalled} title={d.stalled ? "" : "Only stalled disputes can be reassigned"}
                    onClick={() => act(`Reassign lease #${d.leaseId}`, () => resolver.reassign(d.leaseId))}>Reassign</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

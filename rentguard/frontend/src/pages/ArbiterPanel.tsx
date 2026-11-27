// OWNER: Touqeer. Assigned disputes, evidence viewer with integrity badges, split slider.
import { useCallback, useEffect, useMemo, useState } from "react";
import { formatEther } from "ethers";
import { useWallet } from "../wallet/WalletContext";
import { getContract } from "../lib/contracts";
import { assignedDisputes, loadEvidence, shareFromBps, maxBps, type Dispute, type EvidenceRef } from "../lib/disputes";
import { runTx } from "../lib/tx";
import { useTxNotify } from "../components/TxToast";
import { EvidenceItem } from "../components/EvidenceItem";
import { Badge, short } from "../components/RoleRouter";

export default function ArbiterPanel() {
  const { provider, signer, account } = useWallet();
  const resolver = useMemo(() => (provider ? getContract("DisputeResolver", provider) : null), [provider]);
  const [disputes, setDisputes] = useState<Dispute[]>([]);
  const [selected, setSelected] = useState<Dispute | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!resolver || !account) return;
    setLoading(true);
    setLoadError(null);
    try {
      const list = await assignedDisputes(resolver, account);
      setDisputes(list);
      setSelected((cur) => list.find((d) => d.leaseId === cur?.leaseId) ?? null);
    } catch (e: any) {
      setLoadError(e?.shortMessage ?? e?.message ?? "Could not load disputes");
    } finally {
      setLoading(false);
    }
  }, [resolver, account]);

  useEffect(() => { reload(); }, [reload]);

  if (!resolver) return <p style={{ padding: 20 }}>DisputeResolver is not deployed on this network.</p>;

  return (
    <div style={{ display: "grid", gridTemplateColumns: "280px 1fr", gap: 20, padding: 20 }}>
      <section>
        <h3>Assigned disputes <button onClick={reload}>↻</button></h3>
        {loading && <p>Loading…</p>}
        {loadError && <p style={{ color: "#a11" }}>{loadError}</p>}
        {!loading && !disputes.length && <p>No open disputes assigned to you.</p>}
        {disputes.map((d) => (
          <button key={d.leaseId.toString()} onClick={() => setSelected(d)}
            style={{ display: "block", width: "100%", textAlign: "left", marginBottom: 6, padding: 8, background: selected?.leaseId === d.leaseId ? "#eef" : "#fff" }}>
            Lease #{d.leaseId.toString()}: claim {formatEther(d.claimAmount)} of {formatEther(d.deposit)} ETH
            <Deadline deadline={d.deadline} />
          </button>
        ))}
      </section>
      <section>
        {selected && signer ? (
          <DisputeDetail key={selected.leaseId.toString()} d={selected} onDone={reload} />
        ) : (
          <p>Select a dispute to review its evidence.</p>
        )}
      </section>
    </div>
  );
}

export function Deadline({ deadline }: { deadline: bigint }) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => { const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000); return () => clearInterval(t); }, []);
  if (deadline === 0n) return <span style={{ display: "block", fontSize: 12, color: "#8a6d00" }}>No arbiter assigned</span>;
  const left = Number(deadline) - now;
  if (left < 0) return <span style={{ display: "block", fontSize: 12, color: "#a11" }}>Arbitration window passed; parties may reassign</span>;
  const d = Math.floor(left / 86400), h = Math.floor((left % 86400) / 3600), m = Math.floor((left % 3600) / 60), s = left % 60;
  return <span style={{ display: "block", fontSize: 12 }}>{d ? `${d}d ` : ""}{h}h {m}m {s}s left to rule</span>;
}

function DisputeDetail({ d, onDone }: { d: Dispute; onDone: () => void }) {
  const { provider, signer } = useWallet();
  const notify = useTxNotify();
  const resolver = useMemo(() => getContract("DisputeResolver", signer!)!, [signer]);
  const registry = useMemo(() => (provider ? getContract("LeaseRegistry", provider) : null), [provider]);
  const [evidence, setEvidence] = useState<EvidenceRef[] | null>(null);
  const [unchanged, setUnchanged] = useState<boolean | null>(null);
  const [bps, setBps] = useState(0);
  const [busy, setBusy] = useState(false);

  const cap = maxBps(d.deposit, d.claimAmount);
  const landlordShare = shareFromBps(d.deposit, d.claimAmount, bps);
  const tenantShare = d.deposit - landlordShare;

  useEffect(() => {
    let live = true;
    (async () => {
      try { const u = await resolver.evidenceUnchanged(d.leaseId); if (live) setUnchanged(u); } catch { if (live) setUnchanged(null); }
      if (registry) {
        try { const ev = await loadEvidence(registry, d.leaseId); if (live) setEvidence(ev); } catch { if (live) setEvidence([]); }
      } else if (live) setEvidence([]);
    })();
    return () => { live = false; };
  }, [d.leaseId, resolver, registry]);

  async function submit() {
    const msg = `Rule lease #${d.leaseId}: landlord ${formatEther(landlordShare)} ETH, tenant ${formatEther(tenantShare)} ETH? This is final.`;
    if (!window.confirm(msg)) return;
    setBusy(true);
    const ok = await runTx(`Ruling for lease #${d.leaseId}`, () => resolver.resolve(d.leaseId, landlordShare), notify, [resolver, getContract("DepositVault", signer!), getContract("LeaseRegistry", signer!)]);
    setBusy(false);
    if (ok) onDone();
  }

  return (
    <div>
      <h3>Lease #{d.leaseId.toString()}</h3>
      <p>
        Landlord {short(d.landlord)} claims <b>{formatEther(d.claimAmount)} ETH</b> of a {formatEther(d.deposit)} ETH deposit.
        Tenant {short(d.tenant)} disputes it. <Deadline deadline={d.deadline} />
      </p>

      {unchanged === false && (
        <p style={{ background: "#fee2e2", padding: 8, borderRadius: 4 }}>
          <Badge text="Warning" colour="#b91c1c" /> Evidence hashes changed after this dispute was opened. Treat the new files with suspicion.
        </p>
      )}
      {unchanged === true && <p><Badge text="Evidence locked since dispute opened" colour="#1d6b2f" /></p>}

      <h4>Evidence</h4>
      {evidence === null && <p>Loading evidence…</p>}
      {evidence && !evidence.length && <p>No registry deployed or no evidence found.</p>}
      <div style={{ display: "grid", gap: 8 }}>
        {evidence?.map((e) => <EvidenceItem key={e.kind} label={e.label} cid={e.cid} expectedHash={e.hash} />)}
      </div>

      <h4>Ruling</h4>
      <input type="range" min={0} max={cap} step={1} value={bps} onChange={(e) => setBps(Number(e.target.value))} style={{ width: "100%" }} aria-label="Landlord share" />
      <div style={{ display: "flex", justifyContent: "space-between" }}>
        <span>Landlord: {formatEther(landlordShare)} ETH ({(Number(landlordShare * 10000n / d.deposit) / 100).toFixed(2)}%)</span>
        <span>Tenant: {formatEther(tenantShare)} ETH</span>
      </div>
      <p style={{ fontSize: 12, color: "#555" }}>The landlord can receive at most the claimed amount. Shares always add up to the deposit.</p>
      <button disabled={busy} onClick={submit}>{busy ? "Submitting…" : "Submit ruling"}</button>
    </div>
  );
}

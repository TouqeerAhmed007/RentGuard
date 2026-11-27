// OWNER: Kumail. Lease detail: state, deadlines, evidence with integrity badges,
// event timeline and every role- and state-dependent action (W2 to W8).
// Uses Touqeer's EvidenceUpload / EvidenceItem / DisputeStatusCard and the
// shared runTx + TxToast for pending / confirmed / failed feedback.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { formatEther, parseEther, type Contract } from "ethers";
import { useWallet } from "../wallet/WalletContext";
import { getContract } from "../lib/contracts";
import { runTx } from "../lib/tx";
import { loadEvidence, type EvidenceRef } from "../lib/disputes";
import {
  getLease, leaseTimeline, describeEvent, sameAddr, LeaseStatus as S, STATUS_LOOK, KIND,
  type Lease, type TimelineItem,
} from "../lib/leases";
import { useTxNotify } from "../components/TxToast";
import { EvidenceUpload } from "../components/EvidenceUpload";
import { EvidenceItem } from "../components/EvidenceItem";
import { DisputeStatusCard } from "../components/DisputeStatusCard";
import { Badge, short } from "../components/RoleRouter";

const box = { border: "1px solid #ddd", borderRadius: 6, padding: 12, marginBottom: 14 } as const;

export default function LeaseDetail() {
  const { id: idParam } = useParams();
  const navigate = useNavigate();
  const { provider, signer, account } = useWallet();
  const notify = useTxNotify();
  const id = useMemo(() => { try { return BigInt(idParam ?? "0"); } catch { return 0n; } }, [idParam]);

  const reader = useMemo(() => (provider ? getContract("LeaseRegistry", provider) : null), [provider]);
  const writer = useMemo(() => (signer ? getContract("LeaseRegistry", signer) : null), [signer]);
  const errorAbis = useMemo(
    () => (signer ? [writer, getContract("DisputeResolver", signer), getContract("DepositVault", signer)] : []),
    [signer, writer],
  );

  const [lease, setLease] = useState<Lease | null>(null);
  const [evidence, setEvidence] = useState<EvidenceRef[]>([]);
  const [timeline, setTimeline] = useState<TimelineItem[]>([]);
  const [offset, setOffset] = useState(0); // chain clock minus wall clock (Hardhat time travel)
  const [loadError, setLoadError] = useState<string | null>(null);
  const [demoMode, setDemoMode] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!reader || !provider || id <= 0n) return;
    try {
      const [l, ev, tl, block] = await Promise.all([
        getLease(reader, id), loadEvidence(reader, id), leaseTimeline(reader, provider, id), provider.getBlock("latest"),
      ]);
      setLease(l);
      setEvidence(ev);
      setTimeline(tl);
      if (block) setOffset(Math.max(0, block.timestamp - Math.floor(Date.now() / 1000)));
      setLoadError(null);
    } catch (e: any) {
      setLoadError(e?.shortMessage ?? e?.message ?? "Could not load the lease");
    }
  }, [reader, provider, id]);

  useEffect(() => { setLease(null); load(); }, [load]);
  useEffect(() => { const t = setInterval(load, 10_000); return () => clearInterval(t); }, [load]);

  if (!reader) return <p style={{ padding: 20 }}>LeaseRegistry is not deployed on this network.</p>;
  if (id <= 0n) return <p style={{ padding: 20 }}>Invalid lease id.</p>;
  if (loadError) return <p style={{ padding: 20, color: "#a11" }}>{loadError}</p>;
  if (!lease) return <p style={{ padding: 20 }}>Loading lease #{id.toString()}…</p>;
  if (lease.status === S.None) return <p style={{ padding: 20 }}>Lease #{id.toString()} does not exist.</p>;

  const isLandlord = sameAddr(account, lease.landlord);
  const isTenant = sameAddr(account, lease.tenant);
  const me = (a: string) => (sameAddr(a, account) ? "you" : short(a));
  const look = STATUS_LOOK[lease.status];

  /** Sends a registry transaction with toast feedback, then reloads. */
  async function act(label: string, send: (r: Contract) => Promise<any>) {
    if (!writer) return;
    setBusy(true);
    const ok = await runTx(label, () => send(writer), notify, errorAbis);
    setBusy(false);
    if (ok) await load();
  }

  return (
    <div style={{ padding: 20, maxWidth: 960 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <h3 style={{ margin: 0 }}>Lease #{id.toString()}</h3>
        <Badge text={look.text} colour={look.colour} />
        {isLandlord && <Badge text="You are the landlord" colour="#334" />}
        {isTenant && <Badge text="You are the tenant" colour="#334" />}
        <button onClick={load} title="Refresh">↻</button>
        <span style={{ marginLeft: "auto" }} />
        <GoToLease onGo={(n) => navigate(`/leases/${n}`)} />
      </div>

      <section style={{ ...box, marginTop: 14, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 10 }}>
        <Fact label="Landlord">{me(lease.landlord)}</Fact>
        <Fact label="Tenant">{me(lease.tenant)}</Fact>
        <Fact label="Deposit">{formatEther(lease.deposit)} ETH</Fact>
        <Fact label="Lease period">{fmtDate(lease.start)} → {fmtDate(lease.end)}</Fact>
        {lease.status === S.Active && <Fact label="Lease ends in"><Countdown to={lease.end} offset={offset} onZero={load} /></Fact>}
        {lease.status === S.Ended && <Fact label="Landlord's claim window"><Countdown to={lease.claimDeadline} offset={offset} onZero={load} /></Fact>}
        {lease.claimAmount > 0n && <Fact label="Claimed">{formatEther(lease.claimAmount)} ETH</Fact>}
        {lease.status === S.Claimed && <Fact label="Tenant's response window"><Countdown to={lease.responseDeadline} offset={offset} onZero={load} /></Fact>}
      </section>

      <section style={box}>
        <div style={{ display: "flex", alignItems: "center" }}>
          <h4 style={{ margin: 0 }}>Actions</h4>
          <label style={{ marginLeft: "auto", fontSize: 12, color: "#555" }}>
            <input type="checkbox" checked={demoMode} onChange={(e) => setDemoMode(e.target.checked)} /> Demo: also show actions I am not allowed to take (the contract will reject them)
          </label>
        </div>
        <Actions lease={lease} isLandlord={isLandlord} isTenant={isTenant} demo={demoMode} busy={busy}
          offset={offset} evidence={evidence} act={act} />
      </section>

      {(lease.status === S.Disputed || lease.status === S.Closed) && (
        <div style={{ marginBottom: 14 }}><DisputeStatusCard leaseId={id} /></div>
      )}

      <section style={box}>
        <h4 style={{ marginTop: 0 }}>Evidence</h4>
        <p style={{ fontSize: 12, color: "#555", marginTop: 0 }}>
          Each file is fetched from IPFS and re-hashed in your browser. <b>Verified</b> means it is byte-for-byte the file whose
          hash was anchored on-chain. Move-in report: {inspectionText(lease.moveInLocked, lease.moveInByTenant, lease.status, me, lease)}.
          Move-out report: {inspectionText(lease.moveOutLocked, lease.moveOutByTenant, lease.status, me, lease)}.
        </p>
        <div style={{ display: "grid", gap: 8 }}>
          {evidence.map((e) => <EvidenceItem key={e.kind} label={e.label} cid={e.cid} expectedHash={e.hash} />)}
        </div>
      </section>

      <section style={box}>
        <h4 style={{ marginTop: 0 }}>Timeline (from on-chain events)</h4>
        {!timeline.length && <p>No events yet.</p>}
        <ol style={{ paddingLeft: 18, margin: 0 }}>
          {timeline.map((t, i) => (
            <li key={`${t.tx}-${i}`} style={{ marginBottom: 4 }}>
              <span style={{ color: "#666", fontSize: 12 }}>{t.time ? new Date(t.time * 1000).toLocaleString() : `block ${t.block}`}</span>{" "}
              {describeEvent(t, (v) => formatEther(v), me)}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

// ------------------------------------------------------------------ actions

function Actions({ lease, isLandlord, isTenant, demo, busy, offset, evidence, act }: {
  lease: Lease; isLandlord: boolean; isTenant: boolean; demo: boolean; busy: boolean; offset: number;
  evidence: EvidenceRef[]; act: (label: string, send: (r: Contract) => Promise<any>) => Promise<void>;
}) {
  const now = Math.floor(Date.now() / 1000) + offset;
  const id = lease.id;
  const isParty = isLandlord || isTenant;
  const items: ReactNode[] = [];

  /** A button that is shown to its rightful role, and to everyone in demo mode. */
  const btn = (key: string, label: string, allowed: boolean, onClick: () => void, hint?: string) => {
    if (!allowed && !demo) return;
    items.push(
      <div key={key} style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <button disabled={busy} onClick={onClick} style={!allowed ? { borderColor: "#b91c1c", color: "#b91c1c" } : undefined}>
          {label}{!allowed && " (not your role)"}
        </button>
        {hint && <span style={{ fontSize: 12, color: "#555" }}>{hint}</span>}
      </div>,
    );
  };

  switch (lease.status) {
    case S.Proposed:
      btn("fund", `Accept and pay ${formatEther(lease.deposit)} ETH deposit`, isTenant,
        () => act(`Fund lease #${id}`, (r) => r.acceptAndFund(id, { value: lease.deposit })),
        "The deposit goes into the escrow vault, not to the landlord.");
      btn("cancel", "Cancel proposal", isParty, () => act(`Cancel lease #${id}`, (r) => r.cancelProposal(id)));
      break;

    case S.Active:
      items.push(<InspectionForms key="insp" lease={lease} isParty={isParty} demo={demo} busy={busy} evidence={evidence} act={act} kinds={[KIND.MoveIn, KIND.MoveOut]} />);
      if (demo) btn("early-claim", "File a claim now", false, () => act(`Claim on lease #${id}`, (r) => r.fileClaim(id, 1n, "0x" + "11".repeat(32), "")),
        "Rejected: the lease has not ended (scenario S2).");
      break;

    case S.Ended: {
      const windowOpen = now <= Number(lease.claimDeadline);
      btn("release", "Release the full deposit to the tenant", isLandlord,
        () => act(`Release deposit #${id}`, (r) => r.releaseDeposit(id)));
      if (windowOpen || demo) items.push(<ClaimForm key="claim" lease={lease} allowed={isLandlord && windowOpen} busy={busy} act={act} />);
      btn("refund", "Claim a full refund (landlord missed the window)", isParty && !windowOpen,
        () => act(`Timeout refund #${id}`, (r) => r.claimTimeoutRefund(id)),
        windowOpen ? "Available once the landlord's claim window closes." : undefined);
      items.push(<InspectionForms key="insp" lease={lease} isParty={isParty} demo={demo} busy={busy} evidence={evidence} act={act} kinds={[KIND.MoveOut]} />);
      break;
    }

    case S.Claimed: {
      const windowOpen = now <= Number(lease.responseDeadline);
      const toTenant = lease.deposit - lease.claimAmount;
      btn("accept", `Accept the claim (landlord ${formatEther(lease.claimAmount)} ETH, you ${formatEther(toTenant)} ETH)`, isTenant,
        () => act(`Accept claim #${id}`, (r) => r.acceptClaim(id)));
      btn("dispute", "Dispute the claim (an arbiter decides)", isTenant && windowOpen,
        () => act(`Dispute claim #${id}`, (r) => r.disputeClaim(id)),
        windowOpen ? "A registered arbiter who is neither party will be assigned automatically." : "The response window has closed.");
      btn("finalize", "Finalize: the tenant did not respond in time", isParty && !windowOpen,
        () => act(`Finalize claim #${id}`, (r) => r.finalizeClaim(id)),
        windowOpen ? "Available once the tenant's response window closes." : undefined);
      items.push(<InspectionForms key="insp" lease={lease} isParty={isParty} demo={demo} busy={busy} evidence={evidence} act={act} kinds={[KIND.MoveOut]} />);
      break;
    }

    case S.Disputed:
      items.push(<p key="d">An arbiter is reviewing the evidence. Evidence is frozen until the ruling.</p>);
      break;
    case S.Closed:
      items.push(<p key="c">This lease is settled. Each party withdraws their credited amount from the Balance page.</p>);
      break;
    case S.Cancelled:
      items.push(<p key="x">This proposal was cancelled. No deposit was paid.</p>);
      break;
  }

  if (!items.length) return <p style={{ color: "#555" }}>Nothing for you to do right now. Waiting on the other party.</p>;
  return <div style={{ display: "grid", gap: 10, marginTop: 10 }}>{items}</div>;
}

function ClaimForm({ lease, allowed, busy, act }: {
  lease: Lease; allowed: boolean; busy: boolean; act: (label: string, send: (r: Contract) => Promise<any>) => Promise<void>;
}) {
  const [amount, setAmount] = useState("");
  const [ev, setEv] = useState<{ cid: string; hash: string } | null>(null);
  let wei: bigint | null = null;
  try { wei = amount ? parseEther(amount) : null; } catch { wei = null; }
  const tooMuch = wei !== null && wei > lease.deposit;

  return (
    <div style={{ border: `1px dashed ${allowed ? "#b45309" : "#b91c1c"}`, padding: 10, borderRadius: 6 }}>
      <b>File a damage claim</b>{!allowed && <span style={{ color: "#b91c1c" }}> (not your role)</span>}
      <div style={{ fontSize: 12, color: "#555" }}>At most the deposit ({formatEther(lease.deposit)} ETH). The tenant can accept or dispute it.</div>
      <div style={{ display: "flex", gap: 8, margin: "8px 0" }}>
        <input type="number" min="0" step="0.01" placeholder="Amount in ETH" value={amount} onChange={(e) => setAmount(e.target.value)} />
        {tooMuch && <span style={{ color: "#8a6d00", fontSize: 12 }}>More than the deposit: the contract will reject this (S2).</span>}
      </div>
      <EvidenceUpload label="Damage evidence (photos, invoice)" onUploaded={(r) => setEv({ cid: r.cid, hash: r.hash })} />
      <button style={{ marginTop: 8 }} disabled={busy || wei === null || wei <= 0n || !ev}
        onClick={() => act(`File claim #${lease.id}`, (r) => r.fileClaim(lease.id, wei!, ev!.hash, ev!.cid))}>
        File claim
      </button>
    </div>
  );
}

function InspectionForms({ lease, isParty, demo, busy, evidence, act, kinds }: {
  lease: Lease; isParty: boolean; demo: boolean; busy: boolean; evidence: EvidenceRef[]; kinds: number[];
  act: (label: string, send: (r: Contract) => Promise<any>) => Promise<void>;
}) {
  const { account } = useWallet();
  const isTenant = sameAddr(account, lease.tenant);
  return (
    <>
      {kinds.map((kind) => {
        const name = kind === KIND.MoveIn ? "Move-in report" : "Move-out report";
        const locked = kind === KIND.MoveIn ? lease.moveInLocked : lease.moveOutLocked;
        const byTenant = kind === KIND.MoveIn ? lease.moveInByTenant : lease.moveOutByTenant;
        const hash = evidence.find((e) => e.kind === kind)?.hash ?? "";
        const submitted = !!hash && !/^0x0+$/.test(hash);
        const canConfirm = isParty && submitted && !locked && byTenant !== isTenant;
        if (locked) return <div key={kind} style={{ fontSize: 13 }}><Badge text="Locked" colour="#1d6b2f" /> {name} confirmed by both parties.</div>;
        if (!isParty && !demo) return null;
        return (
          <div key={kind} style={{ border: "1px dashed #94a3b8", padding: 10, borderRadius: 6 }}>
            <b>{name}</b>
            {submitted && (
              <div style={{ fontSize: 12, margin: "4px 0" }}>
                Current version submitted by the {byTenant ? "tenant" : "landlord"}.{" "}
                {canConfirm ? "Check it under Evidence below, then confirm to lock it." : "Waiting for the other party to confirm it."}
              </div>
            )}
            {canConfirm && (
              <button disabled={busy} onClick={() => act(`Confirm ${name.toLowerCase()} #${lease.id}`, (r) => r.confirmInspection(lease.id, kind, hash))}>
                Confirm and lock this {name.toLowerCase()}
              </button>
            )}
            <UploadAndSubmit label={submitted ? `Upload a counter-report instead` : `Upload the ${name.toLowerCase()}`} busy={busy}
              onSubmit={(ev) => act(`Submit ${name.toLowerCase()} #${lease.id}`, (r) => r.submitInspection(lease.id, kind, ev.hash, ev.cid))} />
          </div>
        );
      })}
    </>
  );
}

function UploadAndSubmit({ label, busy, onSubmit }: { label: string; busy: boolean; onSubmit: (ev: { cid: string; hash: string }) => void }) {
  const [ev, setEv] = useState<{ cid: string; hash: string } | null>(null);
  return (
    <div style={{ marginTop: 6 }}>
      <EvidenceUpload label={label} onUploaded={(r) => setEv({ cid: r.cid, hash: r.hash })} />
      {ev && <button style={{ marginTop: 6 }} disabled={busy} onClick={() => onSubmit(ev)}>Anchor this report on-chain</button>}
    </div>
  );
}

// ------------------------------------------------------------------ small pieces

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div><div style={{ fontSize: 12, color: "#666" }}>{label}</div><div>{children}</div></div>;
}

function Countdown({ to, offset, onZero }: { to: bigint; offset: number; onZero?: () => void }) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000) + offset);
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000) + offset), 1000);
    return () => clearInterval(t);
  }, [offset]);
  const left = Number(to) - now;
  useEffect(() => { if (left === 0) onZero?.(); }, [left, onZero]);
  if (left < 0) return <span style={{ color: "#a11" }}>passed ({fmtDate(to)})</span>;
  const d = Math.floor(left / 86400), h = Math.floor((left % 86400) / 3600), m = Math.floor((left % 3600) / 60), s = left % 60;
  return <span>{d ? `${d}d ` : ""}{h}h {m}m {s}s <span style={{ color: "#666", fontSize: 12 }}>({fmtDate(to)})</span></span>;
}

function GoToLease({ onGo }: { onGo: (n: string) => void }) {
  const [v, setV] = useState("");
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (/^\d+$/.test(v)) onGo(v); }} style={{ display: "flex", gap: 6 }}>
      <input value={v} onChange={(e) => setV(e.target.value)} placeholder="Lease #" style={{ width: 80 }} />
      <button type="submit">Open</button>
    </form>
  );
}

const fmtDate = (sec: bigint) => new Date(Number(sec) * 1000).toLocaleString();

function inspectionText(locked: boolean, byTenant: boolean, status: number, me: (a: string) => string, lease: Lease) {
  if (locked) return "confirmed by both parties and locked";
  if (status === S.Proposed || status === S.Cancelled) return "not started";
  return `latest version by ${me(byTenant ? lease.tenant : lease.landlord)} (if uploaded), not yet confirmed`;
}

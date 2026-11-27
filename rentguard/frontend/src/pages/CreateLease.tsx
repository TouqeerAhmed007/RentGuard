// OWNER: Kumail. W1: landlord proposes a lease. The lease PDF is encrypted in
// the browser and uploaded to IPFS (Touqeer's EvidenceUpload); only its
// keccak256 hash goes on-chain, and the CID only in the EvidenceAnchored event.
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { isAddress, parseEther, type ContractTransactionResponse } from "ethers";
import { useWallet } from "../wallet/WalletContext";
import { getContract } from "../lib/contracts";
import { runTx } from "../lib/tx";
import { useTxNotify } from "../components/TxToast";
import { EvidenceUpload } from "../components/EvidenceUpload";
import { sameAddr } from "../lib/leases";

const toLocalInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

export default function CreateLease() {
  const { signer, account } = useWallet();
  const notify = useTxNotify();
  const navigate = useNavigate();
  const registry = useMemo(() => (signer ? getContract("LeaseRegistry", signer) : null), [signer]);

  const [tenant, setTenant] = useState("");
  const [deposit, setDeposit] = useState("1");
  const [start, setStart] = useState(() => toLocalInput(new Date()));
  const [end, setEnd] = useState(() => toLocalInput(new Date(Date.now() + 30 * 86400_000)));
  const [doc, setDoc] = useState<{ cid: string; hash: string; key?: string } | null>(null);
  const [busy, setBusy] = useState(false);

  if (!registry) return <p style={{ padding: 20 }}>LeaseRegistry is not deployed on this network.</p>;

  // Client-side checks mirror the contract's, so most mistakes never cost gas.
  let depositWei: bigint | null = null;
  try { depositWei = parseEther(deposit || "0"); } catch { depositWei = null; }
  const startSec = Math.floor(new Date(start).getTime() / 1000);
  const endSec = Math.floor(new Date(end).getTime() / 1000);
  const problems: string[] = [];
  if (!isAddress(tenant)) problems.push("Enter the tenant's wallet address.");
  else if (sameAddr(tenant, account)) problems.push("The tenant must be a different wallet from yours.");
  if (depositWei === null || depositWei <= 0n) problems.push("Deposit must be more than 0 ETH.");
  if (!(endSec > startSec)) problems.push("End date must be after the start date.");
  if (!doc) problems.push("Upload the lease PDF.");

  function setDemoLength(minutes: number) {
    const now = new Date();
    setStart(toLocalInput(now));
    setEnd(toLocalInput(new Date(now.getTime() + minutes * 60000)));
  }

  async function submit() {
    if (problems.length || !doc || depositWei === null) return;
    setBusy(true);
    const box: { tx?: ContractTransactionResponse } = {};
    const ok = await runTx(
      "Propose lease",
      async () => (box.tx = await registry!.proposeLease(tenant, depositWei, startSec, endSec, doc.hash, doc.cid)),
      notify,
      [registry],
    );
    setBusy(false);
    if (!ok || !box.tx) return;
    // Read the new id from the LeaseProposed event in the receipt.
    const receipt = await box.tx.wait();
    for (const log of receipt?.logs ?? []) {
      const parsed = registry!.interface.parseLog({ topics: [...log.topics], data: log.data });
      if (parsed?.name === "LeaseProposed") { navigate(`/leases/${parsed.args[0]}`); return; }
    }
    navigate("/leases");
  }

  const row = { display: "grid", gridTemplateColumns: "160px 1fr", gap: 8, alignItems: "center", marginBottom: 10 } as const;
  return (
    <div style={{ padding: 20, maxWidth: 720 }}>
      <h3>Propose a lease</h3>
      <p style={{ color: "#555" }}>
        You are the landlord. The tenant pays the deposit into escrow when they accept; nobody, including you, can take it
        out except by the rules below.
      </p>

      <div style={row}><label htmlFor="tenant">Tenant wallet</label>
        <input id="tenant" value={tenant} onChange={(e) => setTenant(e.target.value.trim())} placeholder="0x…" /></div>
      <div style={row}><label htmlFor="deposit">Deposit (ETH)</label>
        <input id="deposit" type="number" min="0" step="0.01" value={deposit} onChange={(e) => setDeposit(e.target.value)} /></div>
      <div style={row}><label htmlFor="start">Start</label>
        <input id="start" type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} /></div>
      <div style={row}><label htmlFor="end">End</label>
        <input id="end" type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} /></div>
      <div style={{ ...row, gridTemplateColumns: "160px auto auto 1fr" }}>
        <span style={{ fontSize: 12, color: "#555" }}>Demo shortcuts</span>
        <button type="button" onClick={() => setDemoLength(2)}>Lease of 2 minutes</button>
        <button type="button" onClick={() => setDemoLength(10)}>10 minutes</button>
        <span />
      </div>

      <div style={{ margin: "14px 0" }}>
        <EvidenceUpload label="Lease PDF (encrypted before upload)" encrypt onUploaded={(r) => setDoc({ cid: r.cid, hash: r.hash, key: r.key })} />
      </div>

      <div style={{ background: "#f8fafc", border: "1px solid #e2e8f0", padding: 10, borderRadius: 6, fontSize: 13 }}>
        <b>What goes on-chain:</b> your address, the tenant's address, the deposit, the dates and the 32-byte hash of the
        lease PDF. Names, CNIC, phone numbers and the property address stay inside the encrypted PDF on IPFS.
      </div>

      {problems.length > 0 && (
        <ul style={{ color: "#8a6d00", fontSize: 13 }}>{problems.map((p) => <li key={p}>{p}</li>)}</ul>
      )}
      <button style={{ marginTop: 12 }} disabled={busy || problems.length > 0} onClick={submit}>
        {busy ? "Submitting…" : "Propose lease"}
      </button>
    </div>
  );
}

// OWNER: Touqeer. Shows one evidence file with a Verified / Tampered badge.
import { useEffect, useState } from "react";
import { verifyEvidence, verifyLocalFile, defaultIpfsConfig, type EvidenceStatus } from "../lib/ipfs";
import { Badge } from "./RoleRouter";

const LOOK: Record<EvidenceStatus, { text: string; colour: string }> = {
  verified: { text: "Verified", colour: "#1d6b2f" },
  tampered: { text: "Tampered", colour: "#b91c1c" },
  unavailable: { text: "Unavailable", colour: "#8a6d00" },
  missing: { text: "Not uploaded", colour: "#666" },
  invalid: { text: "Invalid CID", colour: "#b91c1c" },
};

export function EvidenceItem({ label, cid, expectedHash }: { label: string; cid?: string; expectedHash: string }) {
  const [status, setStatus] = useState<EvidenceStatus | "checking">("checking");
  const [actual, setActual] = useState<string>();

  useEffect(() => {
    let live = true;
    setStatus("checking");
    verifyEvidence(cid ?? "", expectedHash).then((r) => {
      if (!live) return;
      setStatus(cid ? r.status : r.status === "missing" ? "missing" : "unavailable");
      setActual(r.actualHash);
    });
    return () => { live = false; };
  }, [cid, expectedHash]);

  async function checkLocal(file?: File) {
    if (!file) return;
    const r = await verifyLocalFile(file, expectedHash);
    setStatus(r.status);
    setActual(r.actualHash);
  }

  const gateway = defaultIpfsConfig.gateways[0];
  return (
    <div style={{ border: "1px solid #ddd", padding: 10, borderRadius: 6 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <strong>{label}</strong>
        {status === "checking" ? <Badge text="Checking…" colour="#999" /> : <Badge {...LOOK[status]} />}
        {cid && status !== "invalid" && <a href={`${gateway}/ipfs/${cid}`} target="_blank" rel="noreferrer">Open</a>}
      </div>
      <code style={{ fontSize: 11, display: "block" }}>on-chain {expectedHash}</code>
      {actual && status === "tampered" && <code style={{ fontSize: 11, display: "block", color: "#b91c1c" }}>file&nbsp;&nbsp;&nbsp;&nbsp; {actual}</code>}
      {status === "unavailable" && (
        <label style={{ fontSize: 12 }}>
          IPFS copy missing. Check an original file against the chain: <input type="file" onChange={(e) => checkLocal(e.target.files?.[0])} />
        </label>
      )}
    </div>
  );
}

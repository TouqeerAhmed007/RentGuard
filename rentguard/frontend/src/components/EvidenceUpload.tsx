// OWNER: Touqeer. Drop-in uploader for Kumail's Create Lease, inspection and
// claim screens. Uploads to IPFS (optionally AES-encrypted) and hands back the
// CID and the bytes32 hash to pass to proposeLease / submitInspection / fileClaim.
import { useState } from "react";
import { uploadFile, generateKey, exportKey, type UploadResult } from "../lib/ipfs";

export function EvidenceUpload({ label, encrypt = false, onUploaded }: {
  label: string;
  encrypt?: boolean; // true for the lease PDF (personal data)
  onUploaded: (r: UploadResult & { key?: string }) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<(UploadResult & { key?: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function onFile(file?: File) {
    if (!file) return;
    setBusy(true); setError(null); setResult(null);
    try {
      const key = encrypt ? await generateKey() : undefined;
      const r = await uploadFile(file, { encryptionKey: key });
      const out = { ...r, key: key ? await exportKey(key) : undefined };
      setResult(out);
      onUploaded(out);
    } catch (e: any) {
      setError(e?.message ?? "Upload failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ border: "1px dashed #aaa", padding: 10, borderRadius: 6 }}>
      <label>{label} <input type="file" disabled={busy} onChange={(e) => onFile(e.target.files?.[0])} /></label>
      {busy && <div>Uploading to IPFS…</div>}
      {error && <div style={{ color: "#a11" }}>{error}</div>}
      {result && (
        <div style={{ fontSize: 12 }}>
          <div>CID: <code>{result.cid}</code></div>
          <div>Hash to anchor on-chain: <code>{result.hash}</code></div>
          {result.key && (
            <div style={{ background: "#fef3c7", padding: 6, marginTop: 4 }}>
              Encrypted. Share this key with the other party off-chain (not by on-chain message): <code>{result.key}</code>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

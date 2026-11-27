// OWNER: Touqeer. IPFS upload, download and hash verification.
//
// Integrity model: the contract stores keccak256 of the exact bytes stored on
// IPFS (ciphertext when the file is encrypted). The hash is always computed
// here in the browser, never taken from the IPFS node, so a lying node or
// gateway cannot fake a Verified badge.
import { keccak256, ZeroHash } from "ethers";

export interface IpfsConfig {
  api: string;
  gateways: string[];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
}

const env: Record<string, string | undefined> = (import.meta as any).env ?? {};

export const defaultIpfsConfig: IpfsConfig = {
  api: env.VITE_IPFS_API ?? "http://127.0.0.1:5001",
  gateways: (env.VITE_IPFS_GATEWAYS ?? "http://127.0.0.1:8080")
    .split(",")
    .map((s) => s.trim().replace(/\/$/, ""))
    .filter(Boolean),
  timeoutMs: 15_000,
  maxBytes: 25 * 1024 * 1024,
};

export class IpfsError extends Error {}

// CIDv0 (base58btc "Qm...") or CIDv1 base32 ("b..."). Rejects anything that
// could alter the gateway URL path, since CIDs arrive from on-chain events.
const CID_RE = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{50,100})$/;
export const isValidCid = (cid: string) => CID_RE.test(cid);

export const hashBytes = (bytes: Uint8Array): string => keccak256(bytes);

export const sameHash = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

// ------------------------------------------------------------------ upload

export interface UploadResult {
  cid: string;
  hash: string; // bytes32 to anchor on-chain
  size: number;
  encrypted: boolean;
}

export async function uploadBytes(bytes: Uint8Array, filename: string, cfg: IpfsConfig = defaultIpfsConfig): Promise<UploadResult & { encrypted: false }> {
  const f = cfg.fetchImpl ?? fetch;
  const form = new FormData();
  form.append("file", new Blob([bytes]), filename);
  let res: Response;
  try {
    res = await f(`${cfg.api}/api/v0/add?pin=true&cid-version=1`, { method: "POST", body: form });
  } catch (e) {
    throw new IpfsError(`IPFS node unreachable at ${cfg.api}`);
  }
  if (!res.ok) throw new IpfsError(`IPFS upload failed (${res.status})`);
  // Kubo answers with one JSON object per line; the last line is the file.
  const lines = (await res.text()).trim().split("\n").filter(Boolean);
  const cid = lines.length ? (JSON.parse(lines[lines.length - 1]).Hash as string) : "";
  if (!isValidCid(cid)) throw new IpfsError("IPFS node returned an invalid CID");
  return { cid, hash: hashBytes(bytes), size: bytes.length, encrypted: false };
}

export async function uploadFile(
  file: Blob & { name?: string },
  opts: { encryptionKey?: CryptoKey } = {},
  cfg: IpfsConfig = defaultIpfsConfig,
): Promise<UploadResult> {
  let bytes = new Uint8Array(await file.arrayBuffer());
  if (opts.encryptionKey) bytes = await encryptBytes(bytes, opts.encryptionKey);
  const r = await uploadBytes(bytes, file.name ?? "file", cfg);
  return { ...r, encrypted: !!opts.encryptionKey };
}

// ------------------------------------------------------------------ download

export async function fetchBytes(cid: string, cfg: IpfsConfig = defaultIpfsConfig): Promise<Uint8Array> {
  if (!isValidCid(cid)) throw new IpfsError("Invalid CID");
  const f = cfg.fetchImpl ?? fetch;
  const max = cfg.maxBytes ?? Infinity;
  for (const gw of cfg.gateways) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), cfg.timeoutMs ?? 15_000);
    try {
      const res = await f(`${gw}/ipfs/${cid}`, { signal: ctrl.signal });
      if (!res.ok) continue;
      const declared = Number(res.headers.get("content-length") ?? 0);
      if (declared > max) throw new IpfsError("File too large");
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.length > max) throw new IpfsError("File too large");
      return buf;
    } catch (e) {
      if (e instanceof IpfsError) throw e;
      // try the next gateway
    } finally {
      clearTimeout(timer);
    }
  }
  throw new IpfsError("File unavailable on all gateways");
}

// ------------------------------------------------------------------ verify

export type EvidenceStatus = "verified" | "tampered" | "unavailable" | "missing" | "invalid";

export interface VerifyResult {
  status: EvidenceStatus;
  actualHash?: string;
  bytes?: Uint8Array;
}

/** Fetches the file for `cid` and compares it with the on-chain hash. */
export async function verifyEvidence(cid: string, expectedHash: string, cfg: IpfsConfig = defaultIpfsConfig): Promise<VerifyResult> {
  if (!expectedHash || sameHash(expectedHash, ZeroHash)) return { status: "missing" };
  if (!isValidCid(cid)) return { status: "invalid" };
  let bytes: Uint8Array;
  try {
    bytes = await fetchBytes(cid, cfg);
  } catch {
    return { status: "unavailable" };
  }
  const actualHash = hashBytes(bytes);
  return { status: sameHash(actualHash, expectedHash) ? "verified" : "tampered", actualHash, bytes };
}

/** A party re-supplies the original file (e.g. IPFS copy lost) to prove it matches the chain. */
export async function verifyLocalFile(file: Blob, expectedHash: string): Promise<VerifyResult> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const actualHash = hashBytes(bytes);
  return { status: sameHash(actualHash, expectedHash) ? "verified" : "tampered", actualHash, bytes };
}

// ------------------------------------------------------------------ encryption
// AES-256-GCM in the browser for files holding personal data (lease PDF).
// Format: "RG1" | 12-byte IV | ciphertext+tag. The key is shared between
// landlord and tenant off-chain and never touches the chain or IPFS.

const MAGIC = new Uint8Array([0x52, 0x47, 0x31]);

export async function generateKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
}

export async function exportKey(key: CryptoKey): Promise<string> {
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  return btoa(String.fromCharCode(...raw)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function importKey(b64url: string): Promise<CryptoKey> {
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(b64url.length / 4) * 4, "=");
  const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  if (raw.length !== 32) throw new Error("Key must be 256 bits");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptBytes(plain: Uint8Array, key: CryptoKey): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain));
  const out = new Uint8Array(MAGIC.length + iv.length + ct.length);
  out.set(MAGIC, 0);
  out.set(iv, MAGIC.length);
  out.set(ct, MAGIC.length + iv.length);
  return out;
}

export const isEncrypted = (bytes: Uint8Array) =>
  bytes.length > 15 && bytes[0] === MAGIC[0] && bytes[1] === MAGIC[1] && bytes[2] === MAGIC[2];

export async function decryptBytes(data: Uint8Array, key: CryptoKey): Promise<Uint8Array> {
  if (!isEncrypted(data)) throw new Error("Not a RentGuard encrypted file");
  const iv = data.slice(3, 15);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data.slice(15)));
}

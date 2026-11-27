// S5 (off-chain half) and the IPFS failure-handling rows of the data map.
import { describe, it, expect, vi } from "vitest";
import { keccak256, toUtf8Bytes, ZeroHash } from "ethers";
import {
  hashBytes, isValidCid, uploadBytes, fetchBytes, verifyEvidence, verifyLocalFile,
  generateKey, exportKey, importKey, encryptBytes, decryptBytes, isEncrypted, uploadFile, type IpfsConfig,
} from "../lib/ipfs";

const CID = "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
const CID0 = "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG";
const enc = (s: string) => new TextEncoder().encode(s);

function gatewayServing(map: Record<string, Uint8Array | number>): typeof fetch {
  return (async (url: any) => {
    const u = String(url);
    for (const [prefix, body] of Object.entries(map)) {
      if (u.startsWith(prefix)) {
        if (typeof body === "number") return new Response("err", { status: body });
        return new Response(body);
      }
    }
    throw new TypeError("network down");
  }) as any;
}

const cfg = (fetchImpl: typeof fetch, gateways = ["http://gw1", "http://gw2"]): IpfsConfig =>
  ({ api: "http://api", gateways, fetchImpl, timeoutMs: 1000, maxBytes: 1024 });

describe("hashing", () => {
  it("uses keccak256 over the raw bytes, matching ethers and Solidity", () => {
    expect(hashBytes(enc("move-in photos"))).toBe(keccak256(toUtf8Bytes("move-in photos")));
  });
});

describe("CID validation", () => {
  it("accepts CIDv0 and CIDv1 base32", () => {
    expect(isValidCid(CID)).toBe(true);
    expect(isValidCid(CID0)).toBe(true);
  });
  it("rejects path tricks and garbage coming from events", () => {
    for (const bad of ["", "../etc/passwd", `${CID}/../x`, `${CID}?x=1`, "Qm123", "javascript:alert(1)"]) {
      expect(isValidCid(bad)).toBe(false);
    }
  });
});

describe("upload", () => {
  it("posts to Kubo with pinning, returns the CID and a locally computed hash", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ Name: "f", Hash: CID, Size: "3" }) + "\n"));
    const r = await uploadBytes(enc("abc"), "f.txt", cfg(fetchImpl as any));
    expect(r.cid).toBe(CID);
    expect(r.hash).toBe(keccak256(enc("abc")));
    const [url, init] = (fetchImpl.mock.calls[0] as any[]);
    expect(url).toBe("http://api/api/v0/add?pin=true&cid-version=1");
    expect(init.method).toBe("POST");
  });

  it("rejects a node that returns an invalid CID", async () => {
    const fetchImpl = async () => new Response(JSON.stringify({ Hash: "../evil" }));
    await expect(uploadBytes(enc("x"), "x", cfg(fetchImpl as any))).rejects.toThrow(/invalid CID/);
  });

  it("reports an unreachable node clearly", async () => {
    const fetchImpl = async () => { throw new TypeError("fail"); };
    await expect(uploadBytes(enc("x"), "x", cfg(fetchImpl as any))).rejects.toThrow(/unreachable/);
  });

  it("hashes the ciphertext when encrypting, so anyone can verify integrity without the key", async () => {
    let sent: Uint8Array | null = null;
    const fetchImpl = async (_u: any, init: any) => {
      const file = (init.body as FormData).get("file") as Blob;
      sent = new Uint8Array(await file.arrayBuffer());
      return new Response(JSON.stringify({ Hash: CID }));
    };
    const key = await generateKey();
    const r = await uploadFile(new Blob([enc("CNIC 12345")]), { encryptionKey: key }, cfg(fetchImpl as any));
    expect(r.encrypted).toBe(true);
    expect(isEncrypted(sent!)).toBe(true);
    expect(r.hash).toBe(keccak256(sent!));
    expect(new TextDecoder().decode(sent!)).not.toContain("CNIC");
  });
});

describe("verification (S5 evidence swap)", () => {
  const original = enc("original move-in photos");
  const expected = keccak256(original);

  it("shows Verified when the gateway serves the original", async () => {
    const r = await verifyEvidence(CID, expected, cfg(gatewayServing({ "http://gw1": original })));
    expect(r.status).toBe("verified");
  });

  it("shows Tampered when the file was swapped", async () => {
    const r = await verifyEvidence(CID, expected, cfg(gatewayServing({ "http://gw1": enc("photos taken after damage") })));
    expect(r.status).toBe("tampered");
    expect(r.actualHash).not.toBe(expected);
  });

  it("hash comparison is case-insensitive", async () => {
    const r = await verifyEvidence(CID, expected.toUpperCase().replace("0X", "0x"), cfg(gatewayServing({ "http://gw1": original })));
    expect(r.status).toBe("verified");
  });

  it("falls back to the second gateway when the first fails", async () => {
    const r = await verifyEvidence(CID, expected, cfg(gatewayServing({ "http://gw1": 504, "http://gw2": original })));
    expect(r.status).toBe("verified");
  });

  it("reports Unavailable (not Tampered) when every gateway is down", async () => {
    const r = await verifyEvidence(CID, expected, cfg(gatewayServing({})));
    expect(r.status).toBe("unavailable");
  });

  it("reports Missing for an empty on-chain hash and Invalid for a bad CID", async () => {
    expect((await verifyEvidence(CID, ZeroHash, cfg(gatewayServing({})))).status).toBe("missing");
    expect((await verifyEvidence("../x", expected, cfg(gatewayServing({})))).status).toBe("invalid");
  });

  it("refuses oversized files instead of downloading them", async () => {
    await expect(fetchBytes(CID, cfg(gatewayServing({ "http://gw1": new Uint8Array(2048) })))).rejects.toThrow(/too large/);
  });

  it("a party can prove a lost file by re-supplying the original", async () => {
    expect((await verifyLocalFile(new Blob([original]), expected)).status).toBe("verified");
    expect((await verifyLocalFile(new Blob([enc("edited")]), expected)).status).toBe("tampered");
  });
});

describe("encryption", () => {
  it("round-trips through an exported and re-imported key", async () => {
    const key = await generateKey();
    const ct = await encryptBytes(enc("lease with CNIC"), key);
    const key2 = await importKey(await exportKey(key));
    expect(new TextDecoder().decode(await decryptBytes(ct, key2))).toBe("lease with CNIC");
  });

  it("fails with the wrong key and on modified ciphertext", async () => {
    const ct = await encryptBytes(enc("secret"), await generateKey());
    await expect(decryptBytes(ct, await generateKey())).rejects.toThrow();
    const key = await generateKey();
    const ct2 = await encryptBytes(enc("secret"), key);
    ct2[ct2.length - 1] ^= 1;
    await expect(decryptBytes(ct2, key)).rejects.toThrow();
  });

  it("uses a fresh IV each time", async () => {
    const key = await generateKey();
    const a = await encryptBytes(enc("same"), key);
    const b = await encryptBytes(enc("same"), key);
    expect(hashBytes(a)).not.toBe(hashBytes(b));
  });

  it("rejects keys of the wrong length", async () => {
    await expect(importKey("AAAA")).rejects.toThrow(/256/);
  });
});

// OWNER: Touqeer. Backup pin (risk register: IPFS node unreachable on demo day).
// Pins every CID seen in EvidenceAnchored events to Pinata by CID. Run from a
// trusted machine; the JWT never goes to the browser.
//   PINATA_JWT=... npx hardhat run scripts/pin-backup.ts --network localhost
import { ethers } from "hardhat";
import * as fs from "fs";
import * as path from "path";

async function main() {
  const jwt = process.env.PINATA_JWT;
  if (!jwt) throw new Error("Set PINATA_JWT");
  const dep = JSON.parse(fs.readFileSync(path.join(__dirname, "../frontend/src/contracts.json"), "utf8"));
  const registry = new ethers.Contract(dep.LeaseRegistry.address, dep.LeaseRegistry.abi, ethers.provider);
  const logs: any[] = await registry.queryFilter(registry.filters.EvidenceAnchored(), dep.deployBlock ?? 0);
  const cids = [...new Set(logs.map((l) => String(l.args[3])).filter(Boolean))];
  for (const cid of cids) {
    const res = await fetch("https://api.pinata.cloud/pinning/pinByHash", {
      method: "POST",
      headers: { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" },
      body: JSON.stringify({ hashToPin: cid, pinataMetadata: { name: `rentguard-${cid.slice(0, 12)}` } }),
    });
    console.log(cid, res.ok ? "pinned" : `failed (${res.status})`);
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });

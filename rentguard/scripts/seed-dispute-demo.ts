// OWNER: Touqeer. Mock-only demo data for the Arbiter panel (localhost).
// Opens two disputes with anchored evidence. Pass real CIDs via EVIDENCE_CIDS
// (comma separated) after uploading files to the local IPFS node.
import { ethers } from "hardhat";
import * as fs from "fs";
import * as path from "path";

async function main() {
  const dep = JSON.parse(fs.readFileSync(path.join(__dirname, "../frontend/src/contracts.json"), "utf8"));
  if (!dep.mocks) throw new Error("seed-dispute-demo only works against the mock deployment");
  const [, landlord, tenant] = await ethers.getSigners();
  const registry: any = await ethers.getContractAt("MockLeaseRegistry", dep.LeaseRegistry.address);
  const vault: any = await ethers.getContractAt("MockDepositVault", dep.DepositVault.address);
  const cids = (process.env.EVIDENCE_CIDS ?? "").split(",").filter(Boolean);
  const files = (process.env.EVIDENCE_FILES ?? "").split(",").filter(Boolean);

  for (const leaseId of [1, 2]) {
    for (let kind = 0; kind < 4; kind++) {
      const bytes = files[kind] ? fs.readFileSync(files[kind]) : ethers.toUtf8Bytes(`demo evidence ${leaseId}-${kind}`);
      await (await registry.anchorEvidence(leaseId, kind, ethers.keccak256(bytes), cids[kind] ?? "")).wait();
    }
    const deposit = ethers.parseEther("1");
    await (await vault.lock(leaseId, landlord.address, tenant.address, { value: deposit })).wait();
    await (await registry.dispute(leaseId, landlord.address, tenant.address, deposit, ethers.parseEther("0.6"))).wait();
  }
  console.log("Seeded disputes for leases 1 and 2 (assigned round robin to Hardhat accounts #3 and #4).");
}

main().catch((e) => { console.error(e); process.exitCode = 1; });

// OWNER: Kumail. Demo data for the lease screens on localhost (real LeaseRegistry).
//   npx hardhat run scripts/deploy.ts --network localhost
//   npx hardhat run scripts/seed-lease-demo.ts --network localhost
// Creates, with Hardhat account #1 as landlord and #2 as tenant:
//   lease A  Proposed            (tenant can accept and fund in the UI)
//   lease B  Active, move-in report submitted by the landlord, awaiting tenant confirmation
//   lease C  Ended               (landlord can file a claim or release in the UI)
// Pass real CIDs with LEASE_CID / EVIDENCE_CID after uploading files to IPFS,
// otherwise placeholder hashes are used and the UI shows "Unavailable" badges.
import { ethers, network } from "hardhat";
import * as fs from "fs";
import * as path from "path";

async function main() {
  const dep = JSON.parse(fs.readFileSync(path.join(__dirname, "../frontend/src/contracts.json"), "utf8"));
  if (dep.LeaseRegistry?.contract !== "LeaseRegistry") throw new Error("Deploy the real LeaseRegistry first (scripts/deploy.ts).");
  const [, landlord, tenant] = await ethers.getSigners();
  const registry: any = await ethers.getContractAt("contracts/optimized/LeaseRegistry.sol:LeaseRegistry", dep.LeaseRegistry.address);
  const L = registry.connect(landlord);
  const T = registry.connect(tenant);
  const leaseCid = process.env.LEASE_CID ?? "";
  const evCid = process.env.EVIDENCE_CID ?? "";
  const hash = (s: string) => ethers.keccak256(ethers.toUtf8Bytes(s));
  const deposit = ethers.parseEther("1");

  const now = async () => BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
  const propose = async (lengthSec: number, label: string) => {
    const t = await now();
    await (await L.proposeLease(tenant.address, deposit, t, t + BigInt(lengthSec), hash(label), leaseCid)).wait();
    return (await registry.leaseCount()) as bigint;
  };

  const a = await propose(30 * 86400, "lease A");
  const b = await propose(30 * 86400, "lease B");
  await (await T.acceptAndFund(b, { value: deposit })).wait();
  await (await L.submitInspection(b, 1, hash("move-in B"), evCid)).wait();

  const c = await propose(60, "lease C");
  await (await T.acceptAndFund(c, { value: deposit })).wait();
  if (network.name === "localhost" || network.name === "hardhat") {
    await network.provider.send("evm_increaseTime", [61]);
    await network.provider.send("evm_mine", []);
  }
  console.log(`Seeded: lease #${a} Proposed, #${b} Active (move-in awaiting tenant), #${c} Ended.`);
  console.log(`Landlord = account #1 ${landlord.address}\nTenant   = account #2 ${tenant.address}`);
}

main().catch((e) => { console.error(e); process.exitCode = 1; });

// OWNER: Noor. Demo data that puts a lease in every state, for the My leases key board.
//   npx hardhat run scripts/deploy.ts --network localhost
//   npx hardhat run scripts/seed-dashboard-demo.ts --network localhost
// Landlord = account #1, tenant = account #2 (plus one lease where #2 is the landlord and #5 the tenant):
//   #1 Proposed, #2 Active, #3 Ended, #4 Claimed, #5 Disputed, #6 Settled, #7 Cancelled, #8 Active (#2 as landlord).
// Demo windows are 2 / 2 / 3 minutes, so open the dashboard right after seeding.
import { ethers, network } from "hardhat";
import * as fs from "fs";
import * as path from "path";
async function main() {
  const dep = JSON.parse(fs.readFileSync(path.join(__dirname, "../frontend/src/contracts.json"), "utf8"));
  if (dep.LeaseRegistry?.contract !== "LeaseRegistry") throw new Error("Deploy the real contracts first (scripts/deploy.ts).");
  const s = await ethers.getSigners();
  const [, landlord, tenant, , , other] = s;
  const r: any = await ethers.getContractAt("contracts/optimized/LeaseRegistry.sol:LeaseRegistry", dep.LeaseRegistry.address);
  const h = (x: string) => ethers.keccak256(ethers.toUtf8Bytes(x));
  const D = ethers.parseEther("1");
  const now = async () => BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
  const prop = async (L: any, T: string, len: number, amount = D) => {
    const t = await now();
    await (await r.connect(L).proposeLease(T, amount, t, t + BigInt(len), h(`lease ${len} ${Math.random()}`), "")).wait();
    return await r.leaseCount();
  };
  const a = await prop(landlord, tenant.address, 30 * 86400);
  const b = await prop(landlord, tenant.address, 30 * 86400, ethers.parseEther("1.5")); await (await r.connect(tenant).acceptAndFund(b, { value: ethers.parseEther("1.5") })).wait();
  const ids: bigint[] = [];
  for (let i = 0; i < 4; i++) { const id = await prop(landlord, tenant.address, 60, ethers.parseEther(["0.8","1.2","2","1"][i])); await (await r.connect(tenant).acceptAndFund(id, { value: ethers.parseEther(["0.8","1.2","2","1"][i]) })).wait(); ids.push(id); }
  const g = await prop(landlord, tenant.address, 30 * 86400); await (await r.connect(landlord).cancelProposal(g)).wait();
  const hh = await prop(tenant, other.address, 90 * 86400, ethers.parseEther("0.6")); await (await r.connect(other).acceptAndFund(hh, { value: ethers.parseEther("0.6") })).wait();
  await network.provider.send("evm_increaseTime", [61]); await network.provider.send("evm_mine", []);
  const [c, d, e, f] = ids;
  await (await r.connect(landlord).fileClaim(d, ethers.parseEther("0.5"), h("dmg"), "")).wait();
  await (await r.connect(landlord).fileClaim(e, ethers.parseEther("1.2"), h("dmg2"), "")).wait();
  await (await r.connect(tenant).disputeClaim(e)).wait();
  await (await r.connect(landlord).releaseDeposit(f)).wait();
  console.log(`Seeded leases #${a}-#${hh}: Proposed, Active, Ended, Claimed, Disputed, Settled, Cancelled, Active (you as landlord).`);
}
main().catch((e) => { console.error(e); process.exitCode = 1; });

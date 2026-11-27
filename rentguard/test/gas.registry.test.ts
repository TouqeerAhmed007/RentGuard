// OWNER: Kumail. Gas for LeaseRegistry, baseline vs optimized (Kumail's rows of
// the gas sheet). Same network, compiler, optimizer settings and scripted
// inputs for both versions; receipt.gasUsed averaged over RUNS fresh leases.
// Both versions talk to the same optimized DisputeResolver and MockDepositVault,
// so any difference comes from the registry alone.
// Writes docs/gas/registry-gas.json; `npx hardhat run scripts/gas-sheet.ts`
// turns all *-gas.json files into docs/gas/gas-sheet.md.
import { expect } from "chai";
import hre from "hardhat";
import * as fs from "fs";
import * as path from "path";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { VARIANTS, fixtures, h, CID, DEPOSIT, Kind } from "./helpers/registryFixture";

const RUNS = 10;
const OPS = ["proposeLease", "acceptAndFund", "submitInspection", "fileClaim", "disputeClaim"] as const;
const APPLIED: Record<(typeof OPS)[number], string[]> = {
  proposeLease: ["O1", "O2", "O3"],
  acceptAndFund: ["O1", "O3", "O5"],
  submitInspection: ["O1", "O2", "O4"],
  fileClaim: ["O1", "O2", "O3", "O4", "O5"],
  disputeClaim: ["O1", "O3", "O4", "O5"],
};

describe("Gas: LeaseRegistry baseline vs optimized", () => {
  const results: Record<string, Record<string, number>> = {};

  for (const variant of VARIANTS) {
    it(`measures ${variant}`, async () => {
      const ctx = await fixtures[variant]();
      const L = ctx.registry.connect(ctx.landlord);
      const T = ctx.registry.connect(ctx.tenant);
      const sum: Record<string, bigint> = Object.fromEntries(OPS.map((o) => [o, 0n]));
      const gas = async (op: string, p: Promise<any>) => { sum[op] += (await (await p).wait()).gasUsed; };

      for (let i = 1; i <= RUNS; i++) {
        const now = BigInt(await time.latest());
        await gas("proposeLease", L.proposeLease(ctx.tenant.address, DEPOSIT, now, now + 1000n, h(`lease ${i}`), CID));
        const id = await ctx.registry.leaseCount();
        await gas("acceptAndFund", T.acceptAndFund(id, { value: DEPOSIT }));
        await gas("submitInspection", L.submitInspection(id, Kind.MoveIn, h(`move-in ${i}`), CID));
        await time.increaseTo((await ctx.registry.getLease(id)).end);
        await gas("fileClaim", L.fileClaim(id, DEPOSIT / 2n, h(`damage ${i}`), CID));
        await gas("disputeClaim", T.disputeClaim(id));
      }
      results[variant] = Object.fromEntries(OPS.map((o) => [o, Number(sum[o] / BigInt(RUNS))]));
    });
  }

  after(() => {
    // `npx hardhat coverage` instruments the contracts and inflates gas: never record those numbers.
    if ((hre as any).__SOLIDITY_COVERAGE_RUNNING) return;
    if (!results.optimized || !results.baseline) return;
    const out: any = {
      contract: "LeaseRegistry",
      owner: "Kumail",
      note: "Measured by test/gas.registry.test.ts with `npx hardhat test` on the Hardhat network (EVM 'cancun'; solc 0.8.24, optimizer 200 runs, OpenZeppelin 5.6.1). disputeClaim includes the call into the real optimized DisputeResolver (same for both). The vault is MockDepositVault on purpose, so the rows measure the registry alone.",
      settings: { solc: "0.8.24", optimizer: { enabled: true, runs: 200 }, runs: RUNS, cidLength: CID.length },
    };
    for (const op of OPS) {
      const b = results.baseline[op], o = results.optimized[op];
      out[op] = { baseline: b, optimized: o, percentChange: Number((((o - b) / b) * 100).toFixed(2)), optimizations: APPLIED[op] };
    }
    fs.mkdirSync(path.join(__dirname, "../docs/gas"), { recursive: true });
    fs.writeFileSync(path.join(__dirname, "../docs/gas/registry-gas.json"), JSON.stringify(out, null, 2));
    console.table(Object.fromEntries(OPS.map((op) => [op, out[op]])));
    for (const op of OPS) expect(out[op].optimized, op).to.be.lessThan(out[op].baseline);
  });
});

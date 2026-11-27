// Gas for resolve() (Touqeer's row of the gas sheet) and openDispute().
// Same network, compiler and optimizer for both versions, same scripted inputs,
// receipt.gasUsed averaged over 10 runs. Writes docs/gas/dispute-gas.json.
import { expect } from "chai";
import hre from "hardhat";
import * as fs from "fs";
import * as path from "path";
import { VARIANTS, fixtures, openDispute, DEPOSIT } from "./helpers/disputeFixture";

const RUNS = 10;

describe("Gas: DisputeResolver baseline vs optimized", () => {
  const results: Record<string, Record<string, number>> = {};

  for (const variant of VARIANTS) {
    it(`measures ${variant}`, async () => {
      const ctx = await fixtures[variant].three();
      let open = 0n, resolve = 0n;
      for (let i = 1; i <= RUNS; i++) {
        const tx = await openDispute(ctx, i, { claim: DEPOSIT });
        open += (await tx.wait())!.gasUsed;
        const arbiter = (await ctx.resolver.getDispute(i)).arbiter;
        const signer = [ctx.a1, ctx.a2, ctx.a3].find((s) => s.address === arbiter)!;
        const r = await ctx.resolver.connect(signer).resolve(i, (DEPOSIT * 6n) / 10n);
        resolve += (await r.wait())!.gasUsed;
      }
      results[variant] = { resolve: Number(resolve / BigInt(RUNS)), openDispute: Number(open / BigInt(RUNS)) };
    });
  }

  after(() => {
    // `npx hardhat coverage` instruments the contracts and inflates gas: never record those numbers.
    if ((hre as any).__SOLIDITY_COVERAGE_RUNNING) return;
    const pct = (op: string) =>
      Number((((results.optimized[op] - results.baseline[op]) / results.baseline[op]) * 100).toFixed(2));
    const out = {
      note: "Measured with MockDepositVault and MockLeaseRegistry. Re-run against the real vault and registry before final submission; the gas of those calls is included in these totals.",
      settings: { solc: "0.8.24", optimizer: { enabled: true, runs: 200 }, runs: RUNS },
      resolve: { ...pickOp("resolve"), percentChange: pct("resolve"), optimizations: ["O3", "O4", "O5", "O1"] },
      openDispute: { ...pickOp("openDispute"), percentChange: pct("openDispute"), optimizations: ["O1", "O3", "O5"] },
    };
    function pickOp(op: string) { return { baseline: results.baseline[op], optimized: results.optimized[op] }; }
    fs.writeFileSync(path.join(__dirname, "../docs/gas/dispute-gas.json"), JSON.stringify(out, null, 2));
    console.table({ resolve: out.resolve, openDispute: out.openDispute });
    expect(out.resolve.optimized).to.be.lessThan(out.resolve.baseline);
  });
});

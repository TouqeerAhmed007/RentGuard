// OWNER: Noor. Gas for DepositVault, baseline vs optimized (Noor's rows of the
// gas sheet). The vault is measured on its own: an EOA holding
// REGISTRY_CALLER_ROLE stands in for the registry/resolver, so the numbers
// come from the vault alone (no registry or resolver logic included).
// Same network, compiler, optimizer settings and scripted inputs for both
// versions; receipt.gasUsed averaged over RUNS fresh leases. In every run
// both parties withdraw, so each run starts from the same storage state.
// Writes docs/gas/vault-gas.json; `npx hardhat run scripts/gas-sheet.ts`
// turns all *-gas.json files into docs/gas/gas-sheet.md.
import { expect } from "chai";
import hre from "hardhat";
import * as fs from "fs";
import * as path from "path";
import { VARIANTS, fixtures, DEPOSIT } from "./helpers/vaultFixture";

const RUNS = 10;
const OPS = ["lock", "settle", "withdraw"] as const;
const APPLIED: Record<(typeof OPS)[number], string[]> = {
  lock: ["O1", "O3"],
  settle: ["O1", "O3", "O5"],
  withdraw: ["O3", "O4", "O5"],
};

describe("Gas: DepositVault baseline vs optimized", () => {
  const results: Record<string, Record<string, number>> = {};

  for (const variant of VARIANTS) {
    it(`measures ${variant}`, async () => {
      const ctx = await fixtures[variant].vaultOnly();
      const V = ctx.vault.connect(ctx.caller);
      const sum: Record<string, bigint> = Object.fromEntries(OPS.map((o) => [o, 0n]));
      const gas = async (op: string, p: Promise<any>) => { sum[op] += (await (await p).wait()).gasUsed; };

      for (let i = 1; i <= RUNS; i++) {
        await gas("lock", V.lock(i, ctx.landlord.address, ctx.tenant.address, { value: DEPOSIT }));
        await gas("settle", V.settle(i, (DEPOSIT * 6n) / 10n, (DEPOSIT * 4n) / 10n)); // 60 / 40 split, both credited
        await gas("withdraw", ctx.vault.connect(ctx.tenant).withdraw());
        await (await ctx.vault.connect(ctx.landlord).withdraw()).wait();           // reset; not measured
      }
      results[variant] = Object.fromEntries(OPS.map((o) => [o, Number(sum[o] / BigInt(RUNS))]));
    });
  }

  after(() => {
    // `npx hardhat coverage` instruments the contracts and inflates gas: never record those numbers.
    if ((hre as any).__SOLIDITY_COVERAGE_RUNNING) return;
    if (!results.optimized || !results.baseline) return;
    const out: any = {
      contract: "DepositVault",
      owner: "Noor",
      note: "Measured by test/gas.vault.test.ts with `npx hardhat test` on the Hardhat network (EVM 'cancun'; solc 0.8.24, optimizer 200 runs, OpenZeppelin 5.6.1). Vault measured alone, with an EOA holding REGISTRY_CALLER_ROLE as the caller. settle is a 60/40 split; withdraw is the tenant pulling a 0.4 ETH credit.",
      settings: { solc: "0.8.24", optimizer: { enabled: true, runs: 200 }, runs: RUNS },
    };
    for (const op of OPS) {
      const b = results.baseline[op], o = results.optimized[op];
      out[op] = { baseline: b, optimized: o, percentChange: Number((((o - b) / b) * 100).toFixed(2)), optimizations: APPLIED[op] };
    }
    fs.mkdirSync(path.join(__dirname, "../docs/gas"), { recursive: true });
    fs.writeFileSync(path.join(__dirname, "../docs/gas/vault-gas.json"), JSON.stringify(out, null, 2));
    console.table(Object.fromEntries(OPS.map((op) => [op, out[op]])));
    for (const op of OPS) expect(out[op].optimized, op).to.be.lessThan(out[op].baseline);
  });
});

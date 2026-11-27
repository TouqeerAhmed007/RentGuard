// Replays real DisputeResolver events into the indexer handler and checks
// the rebuilt tables match on-chain state (indexer must be rebuildable).
import { expect } from "chai";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";
import { fixtures, openDispute, WINDOW } from "./helpers/disputeFixture";
import { DISPUTE_SCHEMA, handleDisputeEvent } from "../indexer/handlers/dispute";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { DatabaseSync } = require("node:sqlite");

describe("Indexer dispute handler", () => {
  it("rebuilds disputes and arbiters from events, idempotently", async () => {
    const ctx = await loadFixture(fixtures.optimized.three);
    await openDispute(ctx, 1);
    await openDispute(ctx, 2);
    await ctx.resolver.connect(ctx.a1).resolve(1, 123n);
    await time.increase(WINDOW + 1);
    await ctx.resolver.connect(ctx.tenant).reassign(2);
    await ctx.resolver.removeArbiter(ctx.a3.address);

    const logs = await ctx.resolver.queryFilter("*" as any, 0);
    const events = logs
      .map((l: any) => ({ parsed: ctx.resolver.interface.parseLog(l), blockNumber: l.blockNumber }))
      .filter((x: any) => x.parsed)
      .map((x: any) => ({ name: x.parsed.name, args: [...x.parsed.args], blockNumber: x.blockNumber }));

    const db = new DatabaseSync(":memory:");
    db.exec(DISPUTE_SCHEMA);
    const adapter = { run: (sql: string, p: unknown[]) => db.prepare(sql).run(...(p as any[])) };
    for (let pass = 0; pass < 2; pass++) for (const e of events) handleDisputeEvent(adapter, e); // replay twice

    const rows = db.prepare("SELECT * FROM disputes ORDER BY lease_id").all();
    expect(rows).to.have.length(2);
    expect(rows[0].status).to.equal("resolved");
    expect(rows[0].landlord_share).to.equal("123");
    const d2 = await ctx.resolver.getDispute(2);
    expect(rows[1].status).to.equal("open");
    expect(rows[1].arbiter).to.equal(d2.arbiter.toLowerCase());
    expect(rows[1].deadline).to.equal(Number(d2.deadline));
    const arb = db.prepare("SELECT address, active FROM arbiters ORDER BY address").all();
    expect(arb.filter((r: any) => r.active === 1)).to.have.length(2);
  });
});

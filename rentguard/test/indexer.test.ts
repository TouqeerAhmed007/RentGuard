// OWNER: Noor. Indexer (listener + SQLite + REST API) against the real
// LeaseRegistry + DisputeResolver + DepositVault, wired like deploy.ts.
import { expect } from "chai";
import { ethers } from "hardhat";
import { JsonRpcProvider } from "ethers";
import type { AddressInfo } from "net";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";
import { fixtures, h, DEPOSIT, type SystemCtx } from "./helpers/vaultFixture";
import { openDb, type IndexerDb } from "../indexer/db";
import { Listener, type Deployment } from "../indexer/listener";
import { createApi } from "../indexer/api";

const CID = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi";

async function deploymentOf(ctx: SystemCtx, deployBlock: number): Promise<Deployment> {
  const entry = async (c: any) => ({ address: await c.getAddress(), abi: JSON.parse(c.interface.formatJson()) });
  return {
    chainId: Number((await ethers.provider.getNetwork()).chainId),
    deployBlock,
    LeaseRegistry: await entry(ctx.registry),
    DepositVault: await entry(ctx.vault),
    DisputeResolver: await entry(ctx.resolver),
  };
}

/**
 * Four leases covering every path:
 *   #1 funded, move-in report, ended, released, tenant withdrew
 *   #2 funded, ended, claim, dispute, arbiter 60/40, landlord withdrew
 *   #3 proposed then cancelled
 *   #4 funded, still running (ends later)
 */
async function scenario() {
  const ctx = await fixtures.optimized.fullSystem();
  const L = ctx.registry.connect(ctx.landlord);
  const T = ctx.registry.connect(ctx.tenant);
  const propose = async (length: number, label: string) => {
    const now = BigInt(await time.latest());
    await L.proposeLease(ctx.tenant.address, DEPOSIT, now, now + BigInt(length), h(label), CID);
    return (await ctx.registry.leaseCount()) as bigint;
  };

  const a = await propose(1000, "lease 1");
  await T.acceptAndFund(a, { value: DEPOSIT });
  await L.submitInspection(a, 1, h("move-in 1"), CID);
  const b = await propose(1000, "lease 2");
  await T.acceptAndFund(b, { value: DEPOSIT });
  const c = await propose(1000, "lease 3");
  await L.cancelProposal(c);
  const d = await propose(100_000, "lease 4");
  await T.acceptAndFund(d, { value: DEPOSIT });

  await time.increaseTo((await ctx.registry.getLease(b)).end);
  await L.releaseDeposit(a);
  await ctx.vault.connect(ctx.tenant).withdraw();
  await L.fileClaim(b, DEPOSIT, h("damage"), CID);
  await T.disputeClaim(b);
  const arb = (await ctx.resolver.getDispute(b)).arbiter;
  await ctx.resolver.connect([ctx.a1, ctx.a2].find((s) => s.address === arb)!).resolve(b, (DEPOSIT * 6n) / 10n);
  await ctx.vault.connect(ctx.landlord).withdraw();

  const dep = await deploymentOf(ctx, 0);
  return { ctx, dep, ids: { a, b, c, d }, arbiter: arb };
}

/** Everything the indexer stores, minus sync bookkeeping. */
function snapshot(db: IndexerDb) {
  const t = (name: string, order: string) => db.all(`SELECT * FROM ${name} ORDER BY ${order}`);
  return {
    leases: t("leases", "lease_id"), evidence: t("evidence", "tx_hash, log_index"), timeline: t("timeline", "tx_hash, log_index"),
    escrows: t("escrows", "lease_id"), credits: t("credits", "tx_hash, log_index, account"),
    withdrawals: t("withdrawals", "tx_hash, log_index"), disputes: t("disputes", "lease_id"), arbiters: t("arbiters", "address"),
  };
}

async function indexed() {
  const s = await loadFixture(scenario);
  const db = openDb();
  const listener = new Listener(db, ethers.provider, s.dep, { chunkSize: 3 }); // tiny chunks: exercises chunking
  await listener.init();
  await listener.syncOnce();
  return { ...s, db, listener };
}

async function serve(db: IndexerDb, dep: Deployment, provider: any = ethers.provider) {
  const server = createApi(db, dep, { provider });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = async (p: string, init?: RequestInit) => {
    const res = await fetch(base + p, init);
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };
  return { server, get };
}

describe("Indexer (listener + SQLite + REST API)", () => {
  describe("listener", () => {
    it("indexes leases, evidence, escrows, credits, withdrawals and disputes from real events", async () => {
      const { db, ids, ctx } = await indexed();
      const leases = db.all(`SELECT lease_id, status_hint FROM leases ORDER BY CAST(lease_id AS INTEGER)`);
      expect(leases.map((r: any) => r.status_hint)).to.deep.equal(["Closed", "Closed", "Cancelled", "Active"]);
      expect(db.all(`SELECT * FROM leases WHERE landlord = ?`, [ctx.landlord.address.toLowerCase()])).to.have.length(4);

      const ev = db.all(`SELECT kind, cid FROM evidence WHERE lease_id = ? ORDER BY block`, [String(ids.a)]);
      expect(ev.map((e: any) => e.kind)).to.deep.equal([0, 1]); // lease doc, move-in
      expect(ev[0].cid).to.equal(CID);

      const esc: any = db.get(`SELECT * FROM escrows WHERE lease_id = ?`, [String(ids.b)]);
      expect(esc.to_landlord_wei).to.equal(((DEPOSIT * 6n) / 10n).toString());
      expect(esc.to_tenant_wei).to.equal(((DEPOSIT * 4n) / 10n).toString());
      expect(db.get(`SELECT * FROM escrows WHERE lease_id = ?`, [String(ids.c)])).to.equal(undefined); // never funded

      const d: any = db.get(`SELECT * FROM disputes WHERE lease_id = ?`, [String(ids.b)]);
      expect(d.status).to.equal("resolved");
      expect(d.landlord_share).to.equal(((DEPOSIT * 6n) / 10n).toString());
      expect(db.all(`SELECT * FROM withdrawals`)).to.have.length(2);
    });

    it("event-derived balances match vault.balanceOf on-chain", async () => {
      const { db, ctx } = await indexed();
      for (const s of [ctx.landlord, ctx.tenant]) {
        const a = s.address.toLowerCase();
        const sum = (rows: any[]) => rows.reduce((t, r) => t + BigInt(r.amount_wei), 0n);
        const avail = sum(db.all(`SELECT amount_wei FROM credits WHERE account = ?`, [a])) - sum(db.all(`SELECT amount_wei FROM withdrawals WHERE account = ?`, [a]));
        expect(avail).to.equal(await ctx.vault.balanceOf(s.address));
      }
    });

    it("is idempotent: replaying every event over the existing rows changes nothing", async () => {
      const { db, listener } = await indexed();
      const before = snapshot(db);
      // Rewind the sync pointer to block 0 (keeping a valid hash so no reset happens),
      // so the next sync re-applies every log on top of the rows already there.
      db.setMeta("last_block", 0);
      db.setMeta("last_hash", (await ethers.provider.getBlock(0))!.hash!);
      expect(await listener.syncOnce()).to.be.greaterThan(0);
      expect(snapshot(db)).to.deep.equal(before);
    });

    it("is rebuildable: a fresh database synced in one chunk equals the chunked one", async () => {
      const { db, dep } = await indexed();
      const fresh = openDb();
      const l = new Listener(fresh, ethers.provider, dep, { chunkSize: 100_000 });
      await l.init(); await l.syncOnce();
      expect(snapshot(fresh)).to.deep.equal(snapshot(db));
    });

    it("picks up new events incrementally", async () => {
      const { db, listener, ctx } = await indexed();
      const now = BigInt(await time.latest());
      await ctx.registry.connect(ctx.landlord).proposeLease(ctx.tenant.address, DEPOSIT, now, now + 500n, h("lease 5"), CID);
      expect(await listener.syncOnce()).to.be.greaterThan(0);
      expect(db.get(`SELECT status_hint FROM leases WHERE lease_id = '5'`)).to.deep.include({ status_hint: "Proposed" });
      expect(await listener.syncOnce()).to.equal(0);
    });

    it("rebuilds when the deployment changes (redeploy) or the synced block hash no longer matches (node restart)", async () => {
      const { db, dep } = await indexed();
      const full = snapshot(db);
      db.setMeta("last_hash", "0xdead"); // as if the chain was restarted
      const l = new Listener(db, ethers.provider, dep);
      await l.init(); await l.syncOnce();
      expect(snapshot(db)).to.deep.equal(full);

      const other: Deployment = { ...dep, DepositVault: { ...dep.DepositVault!, address: ethers.Wallet.createRandom().address } };
      const l2 = new Listener(db, ethers.provider, other);
      await l2.init();
      expect(db.all(`SELECT * FROM leases`)).to.have.length(0); // old deployment's rows dropped
    });

    it("refuses to run against the wrong chain", async () => {
      const { dep } = await indexed();
      const l = new Listener(openDb(), ethers.provider, { ...dep, chainId: 11155111 });
      await expect(l.init()).to.be.rejectedWith(/chain/);
    });

    it("respects confirmations: unconfirmed blocks are not read yet", async () => {
      const { dep } = await indexed();
      const head = await ethers.provider.getBlockNumber();
      const db = openDb();
      const l = new Listener(db, ethers.provider, dep, { confirmations: 3 });
      await l.init(); await l.syncOnce();
      expect(l.lastBlock()).to.equal(head - 3);
    });
  });

  describe("REST API", () => {
    it("GET /health reports sync status", async () => {
      const { db, dep } = await indexed();
      const { server, get } = await serve(db, dep);
      const r = await get("/health");
      expect(r.status).to.equal(200);
      expect(r.body).to.include({ ok: true, chainId: dep.chainId, lag: 0, rpc: true });
      server.close();
    });

    it("GET /leases?account= lists the account's leases with live status from getLease()", async () => {
      const { db, dep, ctx, ids } = await indexed();
      const { server, get } = await serve(db, dep);
      const r = await get(`/leases?account=${ctx.tenant.address}`);
      expect(r.status).to.equal(200);
      expect(r.body).to.have.length(4);
      const byId = Object.fromEntries(r.body.map((l: any) => [l.leaseId, l]));
      expect(byId[String(ids.a)]).to.include({ status: "Closed", live: true, role: "tenant" });
      expect(byId[String(ids.c)].status).to.equal("Cancelled");

      // Lease 1-3's end date is long past; let lease 4 end too. No event is emitted for
      // "Ended", so the event hint still says Active but the live status is Ended.
      await time.increaseTo((await ctx.registry.getLease(ids.d)).end);
      const r2 = await get(`/leases?account=${ctx.landlord.address}`);
      const l4 = r2.body.find((l: any) => l.leaseId === String(ids.d));
      expect(l4).to.include({ status: "Ended", role: "landlord" });
      expect(db.get(`SELECT status_hint FROM leases WHERE lease_id = ?`, [String(ids.d)])).to.deep.equal({ status_hint: "Active" });
      expect((await get(`/leases?account=${ctx.outsider.address}`)).body).to.deep.equal([]);
      server.close();
    });

    it("GET /leases/:id returns the lease, its full cross-contract timeline and evidence CIDs", async () => {
      const { db, dep, ids } = await indexed();
      const { server, get } = await serve(db, dep);
      const r = await get(`/leases/${ids.b}`);
      expect(r.status).to.equal(200);
      const names = r.body.timeline.map((t: any) => `${t.contract}.${t.name}`);
      expect(names).to.include.members([
        "LeaseRegistry.LeaseProposed", "LeaseRegistry.LeaseFunded", "DepositVault.Locked", "LeaseRegistry.ClaimFiled",
        "LeaseRegistry.ClaimDisputed", "DisputeResolver.DisputeOpened", "DisputeResolver.DisputeResolved",
        "DepositVault.Settled", "LeaseRegistry.LeaseClosed",
      ]);
      expect(r.body.timeline[0].time).to.be.a("number");
      expect(r.body.evidence.map((e: any) => e.kind)).to.deep.equal([0, 3]);
      expect(r.body.dispute).to.include({ status: "resolved" });
      expect(r.body.escrow.toLandlord).to.equal(((DEPOSIT * 6n) / 10n).toString());
      expect((await get(`/leases/999`)).status).to.equal(404);
      expect((await get(`/leases/abc`)).status).to.equal(400);
      server.close();
    });

    it("GET /deadlines?account= lists upcoming deadlines soonest first", async () => {
      const { db, dep, ctx, ids } = await indexed();
      // add a claimed lease so there is a response window running
      const now = BigInt(await time.latest());
      await ctx.registry.connect(ctx.landlord).proposeLease(ctx.tenant.address, DEPOSIT, now, now + 100n, h("lease 5"), CID);
      await ctx.registry.connect(ctx.tenant).acceptAndFund(5, { value: DEPOSIT });
      await time.increase(101);
      await ctx.registry.connect(ctx.landlord).fileClaim(5, DEPOSIT / 2n, h("dmg"), CID);
      const l = new Listener(db, ethers.provider, dep); await l.syncOnce();

      const { server, get } = await serve(db, dep);
      const r = await get(`/deadlines?account=${ctx.tenant.address}`);
      expect(r.status).to.equal(200);
      const kinds = r.body.deadlines.map((d: any) => `${d.leaseId}:${d.kind}`);
      expect(kinds).to.include.members([`${ids.d}:leaseEnd`, "5:responseWindow"]);
      const resp = r.body.deadlines.find((d: any) => d.kind === "responseWindow");
      expect(resp.action).to.match(/Accept or dispute/);
      expect(resp.secondsLeft).to.be.greaterThan(0);
      const sorted = [...r.body.deadlines].sort((x: any, y: any) => x.deadline - y.deadline);
      expect(r.body.deadlines).to.deep.equal(sorted);
      server.close();
    });

    it("GET /balances/:account matches the vault and shows history", async () => {
      const { db, dep, ctx } = await indexed();
      const { server, get } = await serve(db, dep);
      const t = (await get(`/balances/${ctx.tenant.address}`)).body;
      expect(t.available).to.equal((await ctx.vault.balanceOf(ctx.tenant.address)).toString()); // 0.4 ETH left
      expect(t.withdrawn).to.equal(DEPOSIT.toString());
      expect(t.history.map((x: any) => x.type)).to.deep.equal(["credit", "withdrawal", "credit"]);
      const l = (await get(`/balances/${ctx.landlord.address}`)).body;
      expect(l.available).to.equal("0");
      server.close();
    });

    it("GET /disputes, /disputes/:id and /arbiters serve Touqeer's panels", async () => {
      const { db, dep, ids, arbiter } = await indexed();
      const { server, get } = await serve(db, dep);
      expect((await get(`/disputes?status=resolved`)).body).to.have.length(1);
      expect((await get(`/disputes?status=open`)).body).to.have.length(0);
      expect((await get(`/disputes?arbiter=${arbiter}`)).body[0].leaseId).to.equal(String(ids.b));
      expect((await get(`/disputes/${ids.b}`)).body).to.include({ status: "resolved", arbiter: arbiter.toLowerCase() });
      expect((await get(`/disputes/${ids.a}`)).status).to.equal(404);
      expect((await get(`/disputes?status=weird`)).status).to.equal(400);
      expect((await get(`/arbiters`)).body.filter((a: any) => a.active)).to.have.length(2);
      server.close();
    });

    it("rejects bad input, unknown routes and every non-GET method", async () => {
      const { db, dep } = await indexed();
      const { server, get } = await serve(db, dep);
      expect((await get(`/leases?account=not-an-address`)).status).to.equal(400);
      expect((await get(`/leases`)).status).to.equal(400);
      expect((await get(`/nope`)).status).to.equal(404);
      for (const method of ["POST", "PUT", "DELETE"]) expect((await get(`/leases`, { method })).status).to.equal(405);
      const pre = await get(`/health`, { method: "OPTIONS" });
      expect(pre.status).to.equal(204);
      server.close();
    });

    it("falls back to the last event's status when the RPC is unreachable (live: false)", async () => {
      const { db, dep, ctx } = await indexed();
      const dead = new JsonRpcProvider("http://127.0.0.1:1", dep.chainId, { staticNetwork: true });
      const { server, get } = await serve(db, dep, dead);
      const r = await get(`/leases?account=${ctx.tenant.address}`);
      expect(r.status).to.equal(200);
      expect(r.body.every((l: any) => l.live === false)).to.equal(true);
      expect(r.body.map((l: any) => l.status)).to.include.members(["Closed", "Cancelled", "Active"]);
      expect((await get(`/health`)).body.rpc).to.equal(false);
      server.close();
      dead.destroy();
    });
  });
});

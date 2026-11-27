// OWNER: Noor. Read-only REST API over the indexer database.
//
//   GET /health                               sync status
//   GET /leases?account=0x..                  "My leases" (landlord or tenant)
//   GET /leases/:id                           lease + timeline + evidence
//   GET /deadlines?account=0x..               upcoming deadlines, soonest first
//   GET /balances/:account                    credited / withdrawn / available (wei)
//   GET /disputes?arbiter=0x..&status=open    Touqeer's suggested routes
//   GET /disputes/:leaseId
//   GET /arbiters
//
// Convenience only: nothing here is used for authorization or money. Lease
// status and deadlines are read live from LeaseRegistry.getLease() when the
// RPC is reachable ("live": true); otherwise the last event's status is
// returned with "live": false. Amounts are decimal strings of wei.
import * as http from "http";
import { Contract, isAddress, type Provider } from "ethers";
import type { IndexerDb } from "./db";
import type { Deployment } from "./listener";

export const STATUS = ["None", "Proposed", "Active", "Ended", "Claimed", "Disputed", "Closed", "Cancelled"] as const;

export interface ApiOptions { provider?: Provider; corsOrigin?: string }

class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }

const addr = (v: string | null | undefined) => {
  if (!v || !isAddress(v)) throw new HttpError(400, "account must be a 0x address");
  return v.toLowerCase();
};
const leaseIdParam = (v: string) => {
  if (!/^\d{1,78}$/.test(v)) throw new HttpError(400, "lease id must be a number");
  return BigInt(v).toString();
};

export function createApi(db: IndexerDb, dep: Deployment, opts: ApiOptions = {}) {
  const registry = opts.provider && dep.LeaseRegistry
    ? new Contract(dep.LeaseRegistry.address, dep.LeaseRegistry.abi, opts.provider)
    : undefined;

  /** Time the contract will see in the next block: the later of the latest block's
   *  timestamp (ahead after evm_increaseTime) and the wall clock (an idle Hardhat
   *  node does not mine, so its latest block time falls behind). */
  async function chainNow(): Promise<number> {
    const wall = Math.floor(Date.now() / 1000);
    try {
      const b = await opts.provider?.getBlock("latest");
      if (b) return Math.max(b.timestamp, wall);
    } catch { /* fall through */ }
    return wall;
  }

  /** Lease row + live view from the contract when possible. */
  async function withLive(row: any) {
    const base = {
      leaseId: row.lease_id, landlord: row.landlord, tenant: row.tenant, deposit: row.deposit_wei,
      start: row.start, end: row.end, claimAmount: row.claim_wei ?? "0",
      toLandlord: row.to_landlord_wei, toTenant: row.to_tenant_wei, createdBlock: row.created_block,
    };
    if (registry) {
      try {
        const v = await registry.getLease(BigInt(row.lease_id));
        return {
          ...base, live: true, status: STATUS[Number(v.status)] ?? "None",
          claimAmount: v.claimAmount.toString(),
          claimDeadline: Number(v.claimDeadline), responseDeadline: Number(v.responseDeadline),
        };
      } catch { /* RPC down: fall back to the event hint */ }
    }
    return { ...base, live: false, status: row.status_hint, claimDeadline: null, responseDeadline: row.response_deadline };
  }

  function dispute(row: any) {
    return row && {
      leaseId: row.lease_id, landlord: row.landlord, tenant: row.tenant, arbiter: row.arbiter,
      deposit: row.deposit_wei, claimAmount: row.claim_wei, evidenceDigest: row.evidence_digest,
      deadline: row.deadline, status: row.status, landlordShare: row.landlord_share, tenantShare: row.tenant_share,
      openedBlock: row.opened_block, resolvedBlock: row.resolved_block,
    };
  }

  const myLeaseRows = (account: string) =>
    db.all(`SELECT * FROM leases WHERE landlord = ? OR tenant = ? ORDER BY CAST(lease_id AS INTEGER) DESC`, [account, account]);

  async function route(url: URL): Promise<unknown> {
    const parts = url.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
    const q = url.searchParams;

    if (parts[0] === "health" && parts.length === 1) {
      let head: number | null = null;
      try { head = opts.provider ? await opts.provider.getBlockNumber() : null; } catch { head = null; }
      const last = db.getMeta("last_block");
      return {
        ok: true, chainId: dep.chainId, deployBlock: dep.deployBlock ?? 0,
        lastBlock: last === undefined ? null : Number(last), head,
        lag: head !== null && last !== undefined ? head - Number(last) : null,
        rpc: head !== null,
      };
    }

    if (parts[0] === "leases" && parts.length === 1) {
      const account = addr(q.get("account"));
      const rows = myLeaseRows(account);
      const leases = await Promise.all(rows.map(withLive));
      return leases.map((l) => ({ ...l, role: l.landlord === account ? "landlord" : "tenant" }));
    }

    if (parts[0] === "leases" && parts.length === 2) {
      const id = leaseIdParam(parts[1]);
      const row = db.get(`SELECT * FROM leases WHERE lease_id = ?`, [id]);
      if (!row) throw new HttpError(404, "lease not indexed");
      const timeline = db.all(`SELECT * FROM timeline WHERE lease_id = ? ORDER BY block, log_index`, [id])
        .map((t: any) => ({ contract: t.contract, name: t.name, args: JSON.parse(t.args), block: t.block, time: t.time, tx: t.tx_hash }));
      const evidence = db.all(`SELECT kind, hash, cid, block, tx_hash FROM evidence WHERE lease_id = ? ORDER BY block, log_index`, [id])
        .map((e: any) => ({ kind: e.kind, hash: e.hash, cid: e.cid, block: e.block, tx: e.tx_hash }));
      return {
        ...(await withLive(row)),
        timeline, evidence,
        escrow: db.get(`SELECT amount_wei AS amount, to_landlord_wei AS toLandlord, to_tenant_wei AS toTenant FROM escrows WHERE lease_id = ?`, [id]) ?? null,
        dispute: dispute(db.get(`SELECT * FROM disputes WHERE lease_id = ?`, [id])) ?? null,
      };
    }

    if (parts[0] === "deadlines" && parts.length === 1) {
      const account = addr(q.get("account"));
      const now = await chainNow();
      const out: any[] = [];
      for (const l of await Promise.all(myLeaseRows(account).map(withLive))) {
        const role = l.landlord === account ? "landlord" : "tenant";
        const push = (kind: string, at: number | null | undefined, action: string) => {
          if (at) out.push({ leaseId: l.leaseId, status: l.status, role, kind, deadline: at, secondsLeft: at - now, action });
        };
        if (l.status === "Active") push("leaseEnd", l.end, "Lease ends; landlord then releases or files a claim");
        if (l.status === "Ended") push("claimWindow", l.claimDeadline, role === "landlord" ? "Release the deposit or file a claim" : "After this you can claim a full refund");
        if (l.status === "Claimed") push("responseWindow", l.responseDeadline, role === "tenant" ? "Accept or dispute the claim" : "After this the claim can be finalized");
        if (l.status === "Disputed") {
          const d: any = db.get(`SELECT deadline FROM disputes WHERE lease_id = ?`, [l.leaseId]);
          push("arbitration", d?.deadline, "Arbiter must rule; after this a new arbiter can be requested");
        }
      }
      return { now, deadlines: out.sort((a, b) => a.deadline - b.deadline) };
    }

    if (parts[0] === "balances" && parts.length === 2) {
      const account = addr(parts[1]);
      const sum = (rows: any[]) => rows.reduce((t, r) => t + BigInt(r.amount_wei), 0n);
      const credited = sum(db.all(`SELECT amount_wei FROM credits WHERE account = ?`, [account]));
      const withdrawn = sum(db.all(`SELECT amount_wei FROM withdrawals WHERE account = ?`, [account]));
      const history = db.all(`SELECT 'credit' AS type, lease_id AS leaseId, amount_wei AS amount, block FROM credits WHERE account = ?
                              UNION ALL SELECT 'withdrawal', NULL, amount_wei, block FROM withdrawals WHERE account = ?
                              ORDER BY block`, [account, account]);
      return { account, credited: credited.toString(), withdrawn: withdrawn.toString(), available: (credited - withdrawn).toString(), history };
    }

    if (parts[0] === "disputes" && parts.length === 1) {
      const where: string[] = [];
      const params: unknown[] = [];
      if (q.get("arbiter")) { where.push("arbiter = ?"); params.push(addr(q.get("arbiter"))); }
      const st = q.get("status");
      if (st) {
        if (st !== "open" && st !== "resolved") throw new HttpError(400, "status must be open or resolved");
        where.push("status = ?"); params.push(st);
      }
      return db.all(`SELECT * FROM disputes ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY opened_block DESC`, params).map(dispute);
    }

    if (parts[0] === "disputes" && parts.length === 2) {
      const row = db.get(`SELECT * FROM disputes WHERE lease_id = ?`, [leaseIdParam(parts[1])]);
      if (!row) throw new HttpError(404, "dispute not indexed");
      return dispute(row);
    }

    if (parts[0] === "arbiters" && parts.length === 1) {
      return db.all(`SELECT address, active FROM arbiters ORDER BY address`).map((r: any) => ({ address: r.address, active: r.active === 1 }));
    }

    throw new HttpError(404, "no such route");
  }

  return http.createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", opts.corsOrigin ?? "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Content-Type", "application/json");
    if (req.method === "OPTIONS") { res.writeHead(204).end(); return; }
    if (req.method !== "GET") { res.writeHead(405).end(JSON.stringify({ error: "read-only API: GET only" })); return; }
    try {
      const body = await route(new URL(req.url ?? "/", "http://indexer"));
      res.writeHead(200).end(JSON.stringify(body));
    } catch (e: any) {
      const status = e instanceof HttpError ? e.status : 500;
      res.writeHead(status).end(JSON.stringify({ error: status === 500 ? "internal error" : e.message }));
    }
  });
}

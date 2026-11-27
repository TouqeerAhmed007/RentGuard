// OWNER: Touqeer, for Noor's indexer. Maps DisputeResolver events to SQLite rows.
// Noor: call DISPUTE_SCHEMA once at startup and route each decoded event to
// handleDisputeEvent(). `db` only needs a run(sql, params) method
// (better-sqlite3's db.prepare(sql).run(params) or sqlite3's db.run both fit).

export const DISPUTE_SCHEMA = `
CREATE TABLE IF NOT EXISTS disputes (
  lease_id        TEXT PRIMARY KEY,
  landlord        TEXT NOT NULL,
  tenant          TEXT NOT NULL,
  arbiter         TEXT,
  deposit_wei     TEXT NOT NULL,
  claim_wei       TEXT NOT NULL,
  evidence_digest TEXT NOT NULL,
  deadline        INTEGER,
  status          TEXT NOT NULL CHECK (status IN ('open', 'resolved')),
  landlord_share  TEXT,
  tenant_share    TEXT,
  opened_block    INTEGER NOT NULL,
  resolved_block  INTEGER
);
CREATE INDEX IF NOT EXISTS disputes_arbiter ON disputes (arbiter, status);
CREATE TABLE IF NOT EXISTS arbiters (
  address TEXT PRIMARY KEY,
  active  INTEGER NOT NULL
);`;

export interface Db { run(sql: string, params: unknown[]): unknown }
export interface DecodedEvent { name: string; args: readonly unknown[]; blockNumber: number; logIndex?: number; txHash?: string } // logIndex/txHash added by Noor (optional, used by lease/vault handlers)

const s = (v: unknown) => String(v);
const lower = (v: unknown) => String(v).toLowerCase();

/** Idempotent: replaying events from the deployment block rebuilds the same tables. */
export function handleDisputeEvent(db: Db, e: DecodedEvent) {
  const a = e.args;
  switch (e.name) {
    case "DisputeOpened":
      db.run(
        `INSERT INTO disputes (lease_id, landlord, tenant, deposit_wei, claim_wei, evidence_digest, status, opened_block)
         VALUES (?, ?, ?, ?, ?, ?, 'open', ?)
         ON CONFLICT(lease_id) DO NOTHING`,
        [s(a[0]), lower(a[1]), lower(a[2]), s(a[3]), s(a[4]), s(a[5]), e.blockNumber],
      );
      break;
    case "ArbiterAssigned":
      db.run(`UPDATE disputes SET arbiter = ?, deadline = ? WHERE lease_id = ?`, [lower(a[1]), Number(a[2]), s(a[0])]);
      break;
    case "DisputeUnassigned":
      db.run(`UPDATE disputes SET arbiter = NULL, deadline = NULL WHERE lease_id = ?`, [s(a[0])]);
      break;
    case "DisputeResolved":
      db.run(
        `UPDATE disputes SET status = 'resolved', arbiter = ?, landlord_share = ?, tenant_share = ?, resolved_block = ? WHERE lease_id = ?`,
        [lower(a[1]), s(a[2]), s(a[3]), e.blockNumber, s(a[0])],
      );
      break;
    case "ArbiterRegistered":
      db.run(`INSERT INTO arbiters (address, active) VALUES (?, 1) ON CONFLICT(address) DO UPDATE SET active = 1`, [lower(a[0])]);
      break;
    case "ArbiterRemoved":
      db.run(`UPDATE arbiters SET active = 0 WHERE address = ?`, [lower(a[0])]);
      break;
  }
}

/** Suggested REST routes: GET /disputes?arbiter=0x..&status=open, GET /disputes/:leaseId, GET /arbiters */

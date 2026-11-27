// OWNER: Noor. Maps LeaseRegistry events to SQLite rows.
// The status stored here is only a hint from the last event seen: "Ended" is
// never emitted (it follows from the end date) and deadlines move when the
// registry is paused, so the API reads the live status from getLease().
import type { Db, DecodedEvent } from "./dispute";

export const LEASE_SCHEMA = `
CREATE TABLE IF NOT EXISTS leases (
  lease_id          TEXT PRIMARY KEY,
  landlord          TEXT NOT NULL,
  tenant            TEXT NOT NULL,
  deposit_wei       TEXT NOT NULL,
  start             INTEGER NOT NULL,
  end               INTEGER NOT NULL,
  status_hint       TEXT NOT NULL,
  claim_wei         TEXT,
  response_deadline INTEGER,
  to_landlord_wei   TEXT,
  to_tenant_wei     TEXT,
  created_block     INTEGER NOT NULL,
  updated_block     INTEGER NOT NULL,
  updated_log       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS leases_landlord ON leases (landlord);
CREATE INDEX IF NOT EXISTS leases_tenant ON leases (tenant);
CREATE TABLE IF NOT EXISTS evidence (
  tx_hash   TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  lease_id  TEXT NOT NULL,
  kind      INTEGER NOT NULL,
  hash      TEXT NOT NULL,
  cid       TEXT NOT NULL,
  block     INTEGER NOT NULL,
  PRIMARY KEY (tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS evidence_lease ON evidence (lease_id, kind, block);`;

const s = (v: unknown) => String(v);
const lower = (v: unknown) => String(v).toLowerCase();

/** Only apply an update from an event that is newer than the last one applied to the row. */
const NEWER = `(updated_block < ? OR (updated_block = ? AND updated_log < ?))`;

function update(db: Db, e: DecodedEvent, set: string, params: unknown[]) {
  const log = e.logIndex ?? 0;
  db.run(
    `UPDATE leases SET ${set}, updated_block = ?, updated_log = ? WHERE lease_id = ? AND ${NEWER}`,
    [...params, e.blockNumber, log, s(e.args[0]), e.blockNumber, e.blockNumber, log],
  );
}

/** Idempotent: replaying the same events (once or many times) gives the same rows. */
export function handleLeaseEvent(db: Db, e: DecodedEvent) {
  const a = e.args;
  switch (e.name) {
    case "LeaseProposed":
      db.run(
        `INSERT INTO leases (lease_id, landlord, tenant, deposit_wei, start, end, status_hint, created_block, updated_block, updated_log)
         VALUES (?, ?, ?, ?, ?, ?, 'Proposed', ?, ?, ?)
         ON CONFLICT(lease_id) DO NOTHING`,
        [s(a[0]), lower(a[1]), lower(a[2]), s(a[3]), Number(a[4]), Number(a[5]), e.blockNumber, e.blockNumber, e.logIndex ?? 0],
      );
      break;
    case "LeaseFunded":
      update(db, e, `status_hint = 'Active'`, []);
      break;
    case "LeaseCancelled":
      update(db, e, `status_hint = 'Cancelled'`, []);
      break;
    case "ClaimFiled":
      update(db, e, `status_hint = 'Claimed', claim_wei = ?, response_deadline = ?`, [s(a[1]), Number(a[2])]);
      break;
    case "ClaimDisputed":
      update(db, e, `status_hint = 'Disputed'`, []);
      break;
    case "LeaseClosed":
      update(db, e, `status_hint = 'Closed', to_landlord_wei = ?, to_tenant_wei = ?`, [s(a[1]), s(a[2])]);
      break;
    case "EvidenceAnchored":
      db.run(
        `INSERT INTO evidence (tx_hash, log_index, lease_id, kind, hash, cid, block) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tx_hash, log_index) DO NOTHING`,
        [e.txHash ?? "", e.logIndex ?? 0, s(a[0]), Number(a[1]), s(a[2]), s(a[3]), e.blockNumber],
      );
      break;
    // InspectionSubmitted, InspectionConfirmed, DepositReleased, ClaimAccepted,
    // TimeoutRefund: kept in the timeline only (see listener), no row change.
  }
}

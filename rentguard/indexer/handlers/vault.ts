// OWNER: Noor. Maps DepositVault events to SQLite rows.
// Amounts are stored as decimal TEXT (wei does not fit SQLite's 64-bit
// integers) and summed with BigInt in the API, never in SQL.
import type { Db, DecodedEvent } from "./dispute";

export const VAULT_SCHEMA = `
CREATE TABLE IF NOT EXISTS escrows (
  lease_id        TEXT PRIMARY KEY,
  landlord        TEXT NOT NULL,
  tenant          TEXT NOT NULL,
  amount_wei      TEXT NOT NULL,
  to_landlord_wei TEXT,
  to_tenant_wei   TEXT,
  locked_block    INTEGER NOT NULL,
  settled_block   INTEGER
);
CREATE TABLE IF NOT EXISTS credits (
  tx_hash    TEXT NOT NULL,
  log_index  INTEGER NOT NULL,
  account    TEXT NOT NULL,
  lease_id   TEXT NOT NULL,
  amount_wei TEXT NOT NULL,
  block      INTEGER NOT NULL,
  PRIMARY KEY (tx_hash, log_index, account)
);
CREATE INDEX IF NOT EXISTS credits_account ON credits (account);
CREATE TABLE IF NOT EXISTS withdrawals (
  tx_hash    TEXT NOT NULL,
  log_index  INTEGER NOT NULL,
  account    TEXT NOT NULL,
  amount_wei TEXT NOT NULL,
  block      INTEGER NOT NULL,
  PRIMARY KEY (tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS withdrawals_account ON withdrawals (account);`;

const s = (v: unknown) => String(v);
const lower = (v: unknown) => String(v).toLowerCase();

/** Idempotent: every insert is keyed by (tx hash, log index). */
export function handleVaultEvent(db: Db, e: DecodedEvent) {
  const a = e.args;
  const tx = e.txHash ?? "";
  const log = e.logIndex ?? 0;
  switch (e.name) {
    case "Locked":
      db.run(
        `INSERT INTO escrows (lease_id, landlord, tenant, amount_wei, locked_block) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(lease_id) DO NOTHING`,
        [s(a[0]), lower(a[1]), lower(a[2]), s(a[3]), e.blockNumber],
      );
      break;
    case "Settled": {
      // Settled(leaseId, by, toLandlord, toTenant): the parties come from Locked,
      // which the vault guarantees happened first for the same lease.
      const [id, , toL, toT] = a;
      db.run(`UPDATE escrows SET to_landlord_wei = ?, to_tenant_wei = ?, settled_block = ? WHERE lease_id = ?`,
        [s(toL), s(toT), e.blockNumber, s(id)]);
      for (const [col, amt] of [["landlord", toL], ["tenant", toT]] as const) {
        if (BigInt(amt as bigint) === 0n) continue;
        db.run(
          `INSERT INTO credits (tx_hash, log_index, account, lease_id, amount_wei, block)
           SELECT ?, ?, ${col}, lease_id, ?, ? FROM escrows WHERE lease_id = ?
           ON CONFLICT(tx_hash, log_index, account) DO NOTHING`,
          [tx, log, s(amt), e.blockNumber, s(id)],
        );
      }
      break;
    }
    case "Withdrawn":
      db.run(
        `INSERT INTO withdrawals (tx_hash, log_index, account, amount_wei, block) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(tx_hash, log_index) DO NOTHING`,
        [tx, log, lower(a[0]), s(a[1]), e.blockNumber],
      );
      break;
  }
}

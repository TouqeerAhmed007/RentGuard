// OWNER: Noor. SQLite storage for the indexer (Node's built-in node:sqlite,
// the same module test/indexer.dispute.test.ts uses; no native install).
import * as fs from "fs";
import * as path from "path";
import { DISPUTE_SCHEMA, type Db } from "./handlers/dispute";
import { LEASE_SCHEMA } from "./handlers/lease";
import { VAULT_SCHEMA } from "./handlers/vault";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { DatabaseSync } = require("node:sqlite");

const META_SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS timeline (
  tx_hash   TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  lease_id  TEXT NOT NULL,
  contract  TEXT NOT NULL,
  name      TEXT NOT NULL,
  args      TEXT NOT NULL,
  block     INTEGER NOT NULL,
  time      INTEGER,
  PRIMARY KEY (tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS timeline_lease ON timeline (lease_id, block, log_index);`;

const TABLES = ["meta", "timeline", "leases", "evidence", "escrows", "credits", "withdrawals", "disputes", "arbiters"];

export interface IndexerDb extends Db {
  all<T = any>(sql: string, params?: unknown[]): T[];
  get<T = any>(sql: string, params?: unknown[]): T | undefined;
  /** Run fn inside one transaction: a crash mid-batch leaves no half-applied block range. */
  tx(fn: () => void): void;
  getMeta(key: string): string | undefined;
  setMeta(key: string, value: string | number): void;
  /** Drop every table and recreate them empty (used before a full rebuild). */
  reset(): void;
  close(): void;
}

export function openDb(file = ":memory:"): IndexerDb {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  const create = () => db.exec(META_SCHEMA + LEASE_SCHEMA + VAULT_SCHEMA + DISPUTE_SCHEMA);
  create();
  const api: IndexerDb = {
    run: (sql, params = []) => db.prepare(sql).run(...(params as any[])),
    all: (sql, params = []) => db.prepare(sql).all(...(params as any[])),
    get: (sql, params = []) => db.prepare(sql).get(...(params as any[])),
    tx(fn) {
      db.exec("BEGIN");
      try { fn(); db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    getMeta: (key) => (db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as any)?.value,
    setMeta: (key, value) => db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, String(value)),
    reset() {
      for (const t of TABLES) db.exec(`DROP TABLE IF EXISTS ${t}`);
      create();
    },
    close: () => db.close(),
  };
  return api;
}

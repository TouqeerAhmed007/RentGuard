// OWNER: Noor. Event listener: catches up from the deployment block, then polls
// for new blocks. Reads all three contracts' logs in one getLogs call per
// chunk, applies them in (block, logIndex) order inside one transaction per
// chunk, and records the last block synced plus its hash.
//
// Trust and failure handling
//  * Rebuildable: everything here comes from on-chain logs. Delete the DB and
//    it is rebuilt from deployBlock; replaying the same logs changes nothing.
//  * Redeploy / restarted chain: the DB remembers the chain id, addresses and
//    deployBlock. If any of them change, or the hash of the last synced block
//    no longer matches the chain (hardhat node restart, reorg), it resets and
//    rebuilds.
//  * Reorgs on Sepolia: only blocks with CONFIRMATIONS confirmations are read.
//  * Public RPC limits: logs are fetched in CHUNK_SIZE-block ranges.
import { Interface, type Log, type Provider } from "ethers";
import type { IndexerDb } from "./db";
import type { DecodedEvent } from "./handlers/dispute";
import { handleDisputeEvent } from "./handlers/dispute";
import { handleLeaseEvent } from "./handlers/lease";
import { handleVaultEvent } from "./handlers/vault";

export interface ContractEntry { address: string; abi: any; contract?: string }
export interface Deployment {
  chainId: number;
  deployBlock?: number;
  LeaseRegistry?: ContractEntry;
  DepositVault?: ContractEntry;
  DisputeResolver?: ContractEntry;
}

export interface ListenerOptions { chunkSize?: number; confirmations?: number; log?: (msg: string) => void }

type Source = "LeaseRegistry" | "DepositVault" | "DisputeResolver";
const HANDLERS: Record<Source, (db: IndexerDb, e: DecodedEvent) => void> = {
  LeaseRegistry: handleLeaseEvent,
  DepositVault: handleVaultEvent,
  DisputeResolver: handleDisputeEvent,
};

/** BigInts and nested Results become JSON-safe values. */
function plain(v: unknown): unknown {
  if (typeof v === "bigint") return v.toString();
  if (Array.isArray(v)) return v.map(plain);
  return v;
}

export function fingerprint(dep: Deployment) {
  return JSON.stringify([dep.chainId, dep.deployBlock ?? 0,
    dep.LeaseRegistry?.address?.toLowerCase(), dep.DepositVault?.address?.toLowerCase(), dep.DisputeResolver?.address?.toLowerCase()]);
}

export class Listener {
  private readonly sources = new Map<string, { name: Source; iface: Interface }>();
  private readonly chunkSize: number;
  private readonly confirmations: number;
  private readonly log: (msg: string) => void;
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly db: IndexerDb, private readonly provider: Provider, private readonly dep: Deployment, opts: ListenerOptions = {}) {
    this.chunkSize = opts.chunkSize ?? 2000;
    this.confirmations = opts.confirmations ?? 0;
    this.log = opts.log ?? (() => {});
    for (const name of ["LeaseRegistry", "DepositVault", "DisputeResolver"] as const) {
      const c = dep[name];
      if (c?.address && c.abi) this.sources.set(c.address.toLowerCase(), { name, iface: new Interface(c.abi) });
    }
    if (!this.sources.size) throw new Error("No contract addresses in the deployment file. Run scripts/deploy.ts first.");
  }

  get deployBlock() { return this.dep.deployBlock ?? 0; }

  /** Check the chain and the stored state; reset the DB if it belongs to another deployment. */
  async init() {
    const net = await this.provider.getNetwork();
    if (Number(net.chainId) !== Number(this.dep.chainId)) {
      throw new Error(`RPC is chain ${net.chainId} but contracts.json is for chain ${this.dep.chainId}.`);
    }
    const fp = fingerprint(this.dep);
    if (this.db.getMeta("fingerprint") !== fp) {
      if (this.db.getMeta("fingerprint")) this.log("Deployment changed: rebuilding the index from deployBlock.");
      this.db.reset();
      this.db.setMeta("fingerprint", fp);
    }
  }

  lastBlock(): number | undefined {
    const v = this.db.getMeta("last_block");
    return v === undefined ? undefined : Number(v);
  }

  private async chainStillMatches(): Promise<boolean> {
    const last = this.lastBlock();
    if (last === undefined) return true;
    const block = await this.provider.getBlock(last);
    return !!block && block.hash === this.db.getMeta("last_hash");
  }

  /** Sync up to the latest confirmed block. Returns the number of logs applied. */
  async syncOnce(): Promise<number> {
    if (!(await this.chainStillMatches())) {
      this.log("Last synced block is no longer on the chain (node restart or reorg): rebuilding.");
      const fp = this.db.getMeta("fingerprint")!;
      this.db.reset();
      this.db.setMeta("fingerprint", fp);
    }
    const head = await this.provider.getBlockNumber();
    const target = head - this.confirmations;
    let from = (this.lastBlock() ?? this.deployBlock - 1) + 1;
    let applied = 0;
    while (from <= target) {
      const to = Math.min(from + this.chunkSize - 1, target);
      const logs = await this.provider.getLogs({ address: [...this.sources.keys()], fromBlock: from, toBlock: to });
      const sorted = [...logs].sort((x, y) => x.blockNumber - y.blockNumber || x.index - y.index);
      const times = new Map<number, number>();
      for (const l of sorted) {
        if (!times.has(l.blockNumber)) times.set(l.blockNumber, (await this.provider.getBlock(l.blockNumber))?.timestamp ?? 0);
      }
      const toBlock = await this.provider.getBlock(to);
      this.db.tx(() => {
        for (const l of sorted) applied += this.apply(l, times.get(l.blockNumber));
        this.db.setMeta("last_block", to);
        this.db.setMeta("last_hash", toBlock?.hash ?? "");
      });
      from = to + 1;
    }
    this.db.setMeta("head_seen", head);
    return applied;
  }

  private apply(l: Log, time?: number): number {
    const src = this.sources.get(l.address.toLowerCase());
    if (!src) return 0;
    const parsed = src.iface.parseLog({ topics: [...l.topics], data: l.data });
    if (!parsed) return 0;
    const args = [...parsed.args];
    const e: DecodedEvent = { name: parsed.name, args, blockNumber: l.blockNumber, logIndex: l.index, txHash: l.transactionHash };
    HANDLERS[src.name](this.db, e);

    // Every event whose first parameter is leaseId also goes into that lease's timeline.
    const inputs = parsed.fragment.inputs;
    if (inputs[0]?.name === "leaseId") {
      const named: Record<string, unknown> = {};
      inputs.forEach((inp, i) => { named[inp.name] = plain(args[i]); });
      this.db.run(
        `INSERT INTO timeline (tx_hash, log_index, lease_id, contract, name, args, block, time) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tx_hash, log_index) DO NOTHING`,
        [l.transactionHash, l.index, String(args[0]), src.name, parsed.name, JSON.stringify(named), l.blockNumber, time ?? null],
      );
    }
    return 1;
  }

  /** Sync now, then every pollMs. Errors are logged and retried on the next tick. */
  start(pollMs = 2000) {
    this.running = true;
    const tick = async () => {
      if (!this.running) return;
      try {
        const n = await this.syncOnce();
        if (n) this.log(`Indexed ${n} event(s), synced to block ${this.lastBlock()}.`);
      } catch (e: any) {
        this.log(`Sync failed, retrying: ${e?.shortMessage ?? e?.message ?? e}`);
      }
      if (this.running) this.timer = setTimeout(tick, pollMs);
    };
    return tick();
  }

  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
  }
}

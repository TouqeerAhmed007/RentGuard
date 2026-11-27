// OWNER: Noor. Data for the Balance page.
// The withdrawable amount always comes from DepositVault.balanceOf() on-chain:
// it is what withdraw() will actually pay. The history (which lease credited
// what, past withdrawals) comes from the indexer, or from the vault's own
// events when the indexer is down. If the indexer's total disagrees with the
// chain, the page says so and trusts the chain.
import type { Contract, EventLog } from "ethers";
import { DEPLOYMENT } from "./contracts";
import { fetchJson } from "./indexer";

export interface HistoryItem { type: "credit" | "withdrawal"; leaseId?: string; amount: bigint; block: number; tx?: string }

export interface BalanceData {
  /** vault.balanceOf(account): exactly what withdraw() pays. */
  available: bigint;
  /** Vault paused? withdraw() stays open anyway. */
  paused: boolean;
  history: HistoryItem[];
  historySource: "indexer" | "chain" | "none";
  /** Indexer's own figure, when it was used. */
  indexerAvailable?: bigint;
  /** Indexer total differs from the chain (indexer behind or wrong): the chain value is shown. */
  mismatch: boolean;
  historyError?: string;
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

async function historyFromIndexer(account: string, fetcher?: Fetcher) {
  const r = await fetchJson<{ available: string; history: any[] }>(`/balances/${encodeURIComponent(account)}`, fetcher);
  return {
    indexerAvailable: BigInt(r.available),
    history: r.history.map((h) => ({
      type: h.type, leaseId: h.leaseId ?? undefined, amount: BigInt(h.amount), block: Number(h.block),
    })) as HistoryItem[],
  };
}

/** Rebuild the same history from DepositVault events (Locked, Settled, Withdrawn). */
export async function historyFromChain(vault: Contract, account: string): Promise<HistoryItem[]> {
  const from = DEPLOYMENT.deployBlock ?? 0;
  const [asLandlord, asTenant, withdrawn] = await Promise.all([
    vault.queryFilter(vault.filters.Locked(null, account), from),
    vault.queryFilter(vault.filters.Locked(null, null, account), from),
    vault.queryFilter(vault.filters.Withdrawn(account), from),
  ]);
  const roles = new Map<string, "landlord" | "tenant">();
  for (const l of asLandlord) roles.set(String((l as EventLog).args[0]), "landlord");
  for (const l of asTenant) roles.set(String((l as EventLog).args[0]), "tenant");

  const items: HistoryItem[] = [];
  for (const [id, role] of roles) {
    for (const s of await vault.queryFilter(vault.filters.Settled(BigInt(id)), from)) {
      const a = (s as EventLog).args;
      const amount = BigInt(role === "landlord" ? a[2] : a[3]);
      if (amount > 0n) items.push({ type: "credit", leaseId: id, amount, block: s.blockNumber, tx: s.transactionHash });
    }
  }
  for (const w of withdrawn) {
    items.push({ type: "withdrawal", amount: BigInt((w as EventLog).args[1]), block: w.blockNumber, tx: w.transactionHash });
  }
  return items.sort((x, y) => x.block - y.block);
}

export async function loadBalance(account: string, vault: Contract, fetcher?: Fetcher): Promise<BalanceData> {
  const available: bigint = await vault.balanceOf(account); // source of truth
  let paused = false;
  try { paused = await vault.paused(); } catch { /* MockDepositVault has no pause */ }

  try {
    const ix = await historyFromIndexer(account, fetcher);
    return { available, paused, history: ix.history, historySource: "indexer", indexerAvailable: ix.indexerAvailable, mismatch: ix.indexerAvailable !== available };
  } catch (e: any) {
    try {
      const history = await historyFromChain(vault, account);
      return { available, paused, history, historySource: "chain", mismatch: false, historyError: e?.message };
    } catch (e2: any) {
      return { available, paused, history: [], historySource: "none", mismatch: false, historyError: e2?.message ?? e?.message };
    }
  }
}

/** Totals of a history list (credited, withdrawn). */
export function totals(history: HistoryItem[]) {
  let credited = 0n, withdrawn = 0n;
  for (const h of history) (h.type === "credit" ? (credited += h.amount) : (withdrawn += h.amount));
  return { credited, withdrawn };
}

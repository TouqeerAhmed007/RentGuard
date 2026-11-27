// OWNER: Noor. Data for the "My leases" dashboard.
// Reads Noor's indexer API first (fast, one request per list). If the indexer
// is down, slow or misconfigured, falls back to reading the contracts directly
// (Kumail's myLeaseIds + getLease). The dashboard only displays this data:
// every action lives on Lease Detail, which always reads the chain.
import type { Contract, Provider } from "ethers";
import { getLease, myLeaseIds, LeaseStatus as S, sameAddr } from "./leases";

const env = (import.meta as any).env ?? {};
export const INDEXER_URL: string = String(env.VITE_INDEXER_URL ?? "http://127.0.0.1:4000").replace(/\/+$/, "");

/** Same order as the LeaseRegistry Status enum and the indexer's status names. */
export const STATUS_NAMES = ["None", "Proposed", "Active", "Ended", "Claimed", "Disputed", "Closed", "Cancelled"] as const;

export interface DashboardLease {
  id: string;
  role: "landlord" | "tenant";
  status: number;
  deposit: bigint;
  claimAmount: bigint;
  end: number;
  claimDeadline: number;
  responseDeadline: number;
  arbitrationDeadline?: number;
}

export interface Dashboard {
  source: "indexer" | "chain";
  leases: DashboardLease[];
  /** Chain time (block timestamp) when the data was read. */
  chainNow: number;
  /** Credited balance the account can withdraw from the vault. */
  available?: bigint;
  lastBlock?: number;
  lag?: number;
  /** Why the indexer was not used, when source is "chain". */
  indexerError?: string;
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export async function fetchJson<T = any>(path: string, fetcher: Fetcher = fetch, timeoutMs = 3000): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetcher(`${INDEXER_URL}${path}`, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`indexer ${res.status} on ${path}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export interface Sources {
  registry: Contract | null;
  vault?: Contract | null;
  resolver?: Contract | null;
  provider: Provider | null;
  fetcher?: Fetcher;
}

async function fromIndexer(account: string, f: Fetcher): Promise<Dashboard> {
  const a = encodeURIComponent(account);
  const [leases, deadlines, balance, health] = await Promise.all([
    fetchJson<any[]>(`/leases?account=${a}`, f),
    fetchJson<{ now: number; deadlines: any[] }>(`/deadlines?account=${a}`, f),
    fetchJson<{ available: string }>(`/balances/${a}`, f),
    fetchJson<{ lastBlock: number | null; lag: number | null }>(`/health`, f),
  ]);
  const arb = new Map(deadlines.deadlines.filter((d) => d.kind === "arbitration").map((d) => [String(d.leaseId), Number(d.deadline)]));
  return {
    source: "indexer",
    chainNow: deadlines.now,
    available: BigInt(balance.available),
    lastBlock: health.lastBlock ?? undefined,
    lag: health.lag ?? undefined,
    leases: leases.map((l) => ({
      id: String(l.leaseId),
      role: l.role,
      status: Math.max(0, STATUS_NAMES.indexOf(l.status)),
      deposit: BigInt(l.deposit),
      claimAmount: BigInt(l.claimAmount ?? 0),
      end: Number(l.end),
      claimDeadline: Number(l.claimDeadline ?? 0),
      responseDeadline: Number(l.responseDeadline ?? 0),
      arbitrationDeadline: arb.get(String(l.leaseId)),
    })),
  };
}

async function fromChain(account: string, src: Sources): Promise<Dashboard> {
  if (!src.registry || !src.provider) throw new Error("No wallet provider to read the contracts.");
  const ids = await myLeaseIds(src.registry, account);
  const leases = await Promise.all(ids.map(async (id) => {
    const l = await getLease(src.registry!, id);
    let arbitrationDeadline: number | undefined;
    if (l.status === S.Disputed && src.resolver) {
      try { arbitrationDeadline = Number((await src.resolver.getDispute(id)).deadline); } catch { /* optional */ }
    }
    return {
      id: String(id),
      role: sameAddr(l.landlord, account) ? "landlord" : "tenant",
      status: l.status, deposit: l.deposit, claimAmount: l.claimAmount, end: Number(l.end),
      claimDeadline: Number(l.claimDeadline), responseDeadline: Number(l.responseDeadline), arbitrationDeadline,
    } as DashboardLease;
  }));
  const block = await src.provider.getBlock("latest");
  let available: bigint | undefined;
  if (src.vault) { try { available = await src.vault.balanceOf(account); } catch { /* optional */ } }
  return { source: "chain", chainNow: block?.timestamp ?? Math.floor(Date.now() / 1000), available, leases: leases.reverse() };
}

/** Indexer first; contracts directly if it fails. */
export async function loadDashboard(account: string, src: Sources): Promise<Dashboard> {
  try {
    return await fromIndexer(account, src.fetcher ?? fetch);
  } catch (e: any) {
    const reason = e?.name === "AbortError" ? "indexer timed out" : (e?.message ?? "indexer unavailable");
    return { ...(await fromChain(account, src)), indexerError: reason };
  }
}

export interface NextStep { kind: string; deadline?: number; action: string }

/** The running deadline of a lease and what this party should do next. Mirrors the contract's rules. */
export function nextStep(l: DashboardLease, now: number): NextStep {
  const L = l.role === "landlord";
  const past = (t?: number) => !!t && now > t;
  switch (l.status) {
    case S.Proposed:
      return { kind: "funding", action: L ? "Waiting for the tenant to fund (you can cancel)" : "Accept and fund the deposit" };
    case S.Active:
      return { kind: "leaseEnd", deadline: l.end, action: L ? "Lease running; at the end release or claim" : "Lease running; deposit is in escrow" };
    case S.Ended:
      if (past(l.claimDeadline)) return { kind: "claimWindow", deadline: l.claimDeadline, action: L ? "Claim window over: tenant can take a full refund" : "Claim window over: claim your full refund" };
      return { kind: "claimWindow", deadline: l.claimDeadline, action: L ? "Release the deposit or file a claim" : "Waiting for the landlord to release or claim" };
    case S.Claimed:
      if (past(l.responseDeadline)) return { kind: "responseWindow", deadline: l.responseDeadline, action: "Response window over: the claim can be finalized" };
      return { kind: "responseWindow", deadline: l.responseDeadline, action: L ? "Waiting for the tenant to accept or dispute" : "Accept or dispute the claim" };
    case S.Disputed:
      if (past(l.arbitrationDeadline)) return { kind: "arbitration", deadline: l.arbitrationDeadline, action: "Arbiter is late: you can request a new arbiter" };
      return { kind: "arbitration", deadline: l.arbitrationDeadline, action: "With the arbiter" };
    case S.Closed:
      return { kind: "closed", action: "Settled: withdraw your share from Balance" };
    case S.Cancelled:
      return { kind: "cancelled", action: "Cancelled; no deposit was taken" };
    default:
      return { kind: "unknown", action: "" };
  }
}

/** "2d 4h", "3m 05s", "overdue 12s". */
export function fmtCountdown(seconds: number): string {
  const s = Math.abs(Math.round(seconds));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const body = d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : m ? `${m}m ${String(r).padStart(2, "0")}s` : `${r}s`;
  return seconds < 0 ? `overdue ${body}` : body;
}

/** Who has to act next on a lease, by the contract's rules. */
export type Actor = "landlord" | "tenant" | "arbiter" | "either" | "none";

export function nextActor(l: DashboardLease, now: number): Actor {
  const past = (t?: number) => !!t && now > t;
  switch (l.status) {
    case S.Proposed: return "tenant";                                    // fund (landlord may also cancel)
    case S.Ended: return past(l.claimDeadline) ? "tenant" : "landlord";  // refund vs release / claim
    case S.Claimed: return past(l.responseDeadline) ? "landlord" : "tenant"; // finalize vs accept / dispute
    case S.Disputed: return past(l.arbitrationDeadline) ? "either" : "arbiter"; // late arbiter: either party reassigns
    default: return "none";                                              // Active, Closed, Cancelled
  }
}

/** True when the connected wallet is the one the lease is waiting on. */
export const needsYou = (l: DashboardLease, now: number) => {
  const a = nextActor(l, now);
  return a === l.role || a === "either";
};

export type StageState = "done" | "current" | "skipped" | "upcoming";
export const JOURNEY = ["Proposed", "Funded", "Lease ended", "Claim", "Dispute", "Settled"] as const;

/** Where a lease is on its journey, for the tenancy card's track. */
export function journey(l: DashboardLease): StageState[] {
  const at = (i: number): StageState[] => JOURNEY.map((_, k) => (k < i ? "done" : k === i ? "current" : "upcoming"));
  switch (l.status) {
    case S.Proposed: return at(0);
    case S.Active: return at(1);
    case S.Ended: return at(2);
    case S.Claimed: return at(3);
    case S.Disputed: return at(4);
    case S.Closed: {
      const claimed = l.claimAmount > 0n;
      // A closed lease without a claim was released or refunded: claim and dispute never happened.
      // With a claim we cannot tell from the lease alone whether it was disputed, so that stage is shown as passed.
      return ["done", "done", "done", claimed ? "done" : "skipped", "skipped", "done"];
    }
    case S.Cancelled: return ["done", "skipped", "skipped", "skipped", "skipped", "skipped"];
    default: return JOURNEY.map(() => "upcoming");
  }
}

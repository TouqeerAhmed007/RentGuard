// OWNER: Kumail. Read helpers for leases, straight from the LeaseRegistry.
// Noor's indexer serves the same data faster for the dashboard; these are the
// direct-chain fallback and the source for the Lease Detail page.
import { zeroPadValue, toBeHex, type Contract, type EventLog, type Provider } from "ethers";
import { DEPLOYMENT } from "./contracts";

export const LeaseStatus = {
  None: 0, Proposed: 1, Active: 2, Ended: 3, Claimed: 4, Disputed: 5, Closed: 6, Cancelled: 7,
} as const;

export const STATUS_LOOK: Record<number, { text: string; colour: string }> = {
  0: { text: "Not found", colour: "#666" },
  1: { text: "Proposed", colour: "#475569" },
  2: { text: "Active", colour: "#1d4ed8" },
  3: { text: "Ended", colour: "#7c3aed" },
  4: { text: "Claimed", colour: "#b45309" },
  5: { text: "Disputed", colour: "#b91c1c" },
  6: { text: "Closed", colour: "#1d6b2f" },
  7: { text: "Cancelled", colour: "#666" },
};

export const KIND = { LeaseDoc: 0, MoveIn: 1, MoveOut: 2, Claim: 3 } as const;

export interface Lease {
  id: bigint;
  landlord: string;
  tenant: string;
  deposit: bigint;
  claimAmount: bigint;
  start: bigint;
  end: bigint;
  claimDeadline: bigint;
  responseDeadline: bigint;
  status: number;
  moveInByTenant: boolean;
  moveInLocked: boolean;
  moveOutByTenant: boolean;
  moveOutLocked: boolean;
}

export async function getLease(registry: Contract, id: bigint): Promise<Lease> {
  const v = await registry.getLease(id);
  return {
    id, landlord: v.landlord, tenant: v.tenant, deposit: v.deposit, claimAmount: v.claimAmount,
    start: v.start, end: v.end, claimDeadline: v.claimDeadline, responseDeadline: v.responseDeadline,
    status: Number(v.status), moveInByTenant: v.moveInByTenant, moveInLocked: v.moveInLocked,
    moveOutByTenant: v.moveOutByTenant, moveOutLocked: v.moveOutLocked,
  };
}

const fromBlock = () => DEPLOYMENT.deployBlock ?? 0;

/** Lease ids where `account` is landlord or tenant (from LeaseProposed events). */
export async function myLeaseIds(registry: Contract, account: string): Promise<bigint[]> {
  const [asLandlord, asTenant] = await Promise.all([
    registry.queryFilter(registry.filters.LeaseProposed(null, account), fromBlock()),
    registry.queryFilter(registry.filters.LeaseProposed(null, null, account), fromBlock()),
  ]);
  const ids = [...asLandlord, ...asTenant].map((l) => (l as EventLog).args[0] as bigint);
  return [...new Set(ids.map(String))].map(BigInt).sort((a, b) => (a < b ? -1 : 1));
}

export interface TimelineItem { block: number; tx: string; name: string; args: Record<string, unknown>; time?: number }

/** Every registry event for one lease, oldest first. leaseId is the first indexed topic of all of them. */
export async function leaseTimeline(registry: Contract, provider: Provider, id: bigint): Promise<TimelineItem[]> {
  const logs = await provider.getLogs({
    address: await registry.getAddress(),
    fromBlock: fromBlock(),
    toBlock: "latest",
    topics: [null, zeroPadValue(toBeHex(id), 32)],
  });
  const blocks = new Map<number, number>();
  const items: TimelineItem[] = [];
  for (const log of logs) {
    const parsed = registry.interface.parseLog({ topics: [...log.topics], data: log.data });
    if (!parsed) continue;
    const args: Record<string, unknown> = {};
    parsed.fragment.inputs.forEach((inp, i) => { args[inp.name] = parsed.args[i]; });
    if (!blocks.has(log.blockNumber)) blocks.set(log.blockNumber, (await provider.getBlock(log.blockNumber))?.timestamp ?? 0);
    items.push({ block: log.blockNumber, tx: log.transactionHash, name: parsed.name, args, time: blocks.get(log.blockNumber) });
  }
  return items;
}

/** Human text for a timeline event. */
export function describeEvent(e: TimelineItem, fmtEth: (v: bigint) => string, who: (a: string) => string): string {
  const a = e.args as any;
  const kinds = ["lease document", "move-in report", "move-out report", "claim evidence"];
  switch (e.name) {
    case "LeaseProposed": return `Lease proposed by ${who(a.landlord)} for ${fmtEth(a.deposit)} ETH`;
    case "LeaseFunded": return `Deposit of ${fmtEth(a.amount)} ETH paid into escrow by ${who(a.tenant)}`;
    case "LeaseCancelled": return `Proposal cancelled by ${who(a.by)}`;
    case "EvidenceAnchored": return `Hash of the ${kinds[Number(a.kind)]} anchored on-chain`;
    case "InspectionSubmitted": return `${kinds[Number(a.kind)]} submitted by ${who(a.by)}`;
    case "InspectionConfirmed": return `${kinds[Number(a.kind)]} confirmed and locked by ${who(a.by)}`;
    case "DepositReleased": return "Landlord released the full deposit";
    case "ClaimFiled": return `Damage claim of ${fmtEth(a.amount)} ETH filed`;
    case "ClaimAccepted": return a.byTimeout ? "Claim stands: tenant did not respond in time" : "Tenant accepted the claim";
    case "ClaimDisputed": return "Tenant disputed the claim; sent to an arbiter";
    case "TimeoutRefund": return "Landlord did not act in time: full refund to the tenant";
    case "LeaseClosed": return `Closed: landlord ${fmtEth(a.toLandlord)} ETH, tenant ${fmtEth(a.toTenant)} ETH (withdraw from Balance)`;
    default: return e.name;
  }
}

export const sameAddr = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

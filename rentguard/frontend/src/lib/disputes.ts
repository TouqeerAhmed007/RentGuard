// OWNER: Touqeer. Read helpers for disputes and evidence, straight from the chain.
// The indexer can serve the same data faster, but money decisions never rely on it.
import type { Contract, EventLog } from "ethers";
import { DEPLOYMENT, EVIDENCE_KINDS } from "./contracts";

export const DisputeStatus = { None: 0, Open: 1, Resolved: 2 } as const;

export interface Dispute {
  leaseId: bigint;
  landlord: string;
  tenant: string;
  arbiter: string;
  deposit: bigint;
  claimAmount: bigint;
  deadline: bigint;
  evidenceDigest: string;
  status: number;
}

const fromBlock = () => DEPLOYMENT.deployBlock ?? 0;

export async function getDispute(resolver: Contract, leaseId: bigint): Promise<Dispute> {
  const d = await resolver.getDispute(leaseId);
  return {
    leaseId, landlord: d.landlord, tenant: d.tenant, arbiter: d.arbiter, deposit: d.deposit,
    claimAmount: d.claimAmount, deadline: d.deadline, evidenceDigest: d.evidenceDigest, status: Number(d.status),
  };
}

/** Open disputes currently assigned to `arbiter`. */
export async function assignedDisputes(resolver: Contract, arbiter: string): Promise<Dispute[]> {
  const logs = (await resolver.queryFilter(resolver.filters.ArbiterAssigned(null, arbiter), fromBlock())) as EventLog[];
  const ids = [...new Set(logs.map((l) => (l.args[0] as bigint).toString()))].map(BigInt);
  const all = await Promise.all(ids.map((id) => getDispute(resolver, id)));
  return all.filter((d) => d.status === DisputeStatus.Open && d.arbiter.toLowerCase() === arbiter.toLowerCase());
}

/** All open disputes (admin view). */
export async function openDisputes(resolver: Contract): Promise<Dispute[]> {
  const logs = (await resolver.queryFilter(resolver.filters.DisputeOpened(), fromBlock())) as EventLog[];
  const ids = [...new Set(logs.map((l) => (l.args[0] as bigint).toString()))].map(BigInt);
  const all = await Promise.all(ids.map((id) => getDispute(resolver, id)));
  return all.filter((d) => d.status === DisputeStatus.Open);
}

export interface EvidenceRef { kind: number; label: string; hash: string; cid?: string }

/** Current on-chain hash per evidence kind, plus the CID from the latest matching EvidenceAnchored event. */
export async function loadEvidence(registry: Contract, leaseId: bigint): Promise<EvidenceRef[]> {
  const hashes: string[] = [...(await registry.leaseEvidence(leaseId))];
  let logs: EventLog[] = [];
  try {
    logs = (await registry.queryFilter(registry.filters.EvidenceAnchored(leaseId), fromBlock())) as EventLog[];
  } catch { /* registry without the event: show hashes only */ }
  return hashes.map((hash, kind) => {
    // Only trust a CID whose event hash equals the current on-chain hash.
    const match = logs.filter((l) => Number(l.args[1]) === kind && String(l.args[2]).toLowerCase() === hash.toLowerCase()).pop();
    return { kind, label: EVIDENCE_KINDS[kind], hash, cid: match ? String(match.args[3]) : undefined };
  });
}

export const isStalled = (d: Dispute, nowSec: number, arbiterStillRegistered: boolean) =>
  d.status === DisputeStatus.Open &&
  (d.arbiter === "0x0000000000000000000000000000000000000000" || !arbiterStillRegistered || BigInt(nowSec) > d.deadline);

/** Landlord share from a slider position in basis points of the deposit, capped at the claim. */
export function shareFromBps(deposit: bigint, claim: bigint, bps: number): bigint {
  const raw = (deposit * BigInt(Math.max(0, Math.min(10_000, Math.round(bps))))) / 10_000n;
  return raw > claim ? claim : raw;
}

export const maxBps = (deposit: bigint, claim: bigint) =>
  deposit === 0n ? 0 : Number((claim * 10_000n + deposit - 1n) / deposit); // ceil so the claim itself is reachable

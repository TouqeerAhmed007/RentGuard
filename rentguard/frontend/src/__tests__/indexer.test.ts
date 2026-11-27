// OWNER: Noor. Dashboard data layer: indexer mapping, chain fallback, deadline rules.
import { describe, it, expect } from "vitest";
import { loadDashboard, nextStep, fmtCountdown, type DashboardLease } from "../lib/indexer";

const ETH = 10n ** 18n;
const ME = "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc";
const LANDLORD = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8";

const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

/** Fake indexer answering the four routes the dashboard calls. */
const indexer = (url: string) => {
  const p = new URL(url).pathname;
  if (p === "/leases") return json([
    { leaseId: "2", role: "tenant", status: "Disputed", deposit: ETH.toString(), claimAmount: (ETH / 2n).toString(), end: 100, claimDeadline: 220, responseDeadline: 300, live: true },
    { leaseId: "1", role: "tenant", status: "Ended", deposit: ETH.toString(), claimAmount: "0", end: 100, claimDeadline: 220, responseDeadline: 0, live: true },
  ]);
  if (p === "/deadlines") return json({ now: 150, deadlines: [{ leaseId: "2", kind: "arbitration", deadline: 400 }] });
  if (p.startsWith("/balances/")) return json({ available: (ETH / 4n).toString() });
  if (p === "/health") return json({ lastBlock: 42, lag: 0 });
  return json({ error: "no such route" }, 404);
};

/** Fake LeaseRegistry / provider / vault for the chain fallback. */
function chain() {
  const lease = { landlord: LANDLORD, tenant: ME, deposit: ETH, claimAmount: 0n, start: 0n, end: 100n, claimDeadline: 220n, responseDeadline: 0n, status: 3n, moveInByTenant: false, moveInLocked: false, moveOutByTenant: false, moveOutLocked: false };
  const registry: any = {
    filters: { LeaseProposed: (...a: unknown[]) => a },
    queryFilter: async (f: unknown[]) => (f[2] ? [{ args: [7n] }] : []), // tenant filter finds lease 7
    getLease: async () => lease,
  };
  return {
    registry,
    provider: { getBlock: async () => ({ timestamp: 160 }) } as any,
    vault: { balanceOf: async () => 5n } as any,
  };
}

describe("loadDashboard", () => {
  it("maps indexer responses (status names, wei strings, arbitration deadline, balance, block)", async () => {
    const d = await loadDashboard(ME, { ...chain(), fetcher: indexer as any });
    expect(d.source).toBe("indexer");
    expect(d.chainNow).toBe(150);
    expect(d.available).toBe(ETH / 4n);
    expect(d.lastBlock).toBe(42);
    expect(d.leases.map((l) => [l.id, l.status])).toEqual([["2", 5], ["1", 3]]);
    expect(d.leases[0].arbitrationDeadline).toBe(400);
    expect(d.leases[0].claimAmount).toBe(ETH / 2n);
  });

  it("falls back to the contracts when the indexer is down", async () => {
    const down = () => Promise.reject(new TypeError("Failed to fetch"));
    const d = await loadDashboard(ME, { ...chain(), fetcher: down as any });
    expect(d.source).toBe("chain");
    expect(d.indexerError).toMatch(/Failed to fetch/);
    expect(d.chainNow).toBe(160);
    expect(d.available).toBe(5n);
    expect(d.leases).toHaveLength(1);
    expect(d.leases[0]).toMatchObject({ id: "7", role: "tenant", status: 3, claimDeadline: 220 });
  });

  it("falls back when the indexer answers with an error status", async () => {
    const broken = () => json({ error: "internal error" }, 500);
    const d = await loadDashboard(ME, { ...chain(), fetcher: broken as any });
    expect(d.source).toBe("chain");
    expect(d.indexerError).toMatch(/500/);
  });

  it("throws only when neither the indexer nor a provider is available", async () => {
    const down = () => Promise.reject(new Error("down"));
    await expect(loadDashboard(ME, { registry: null, provider: null, fetcher: down as any })).rejects.toThrow(/provider/);
  });
});

describe("nextStep mirrors the contract's windows", () => {
  const base: DashboardLease = { id: "1", role: "landlord", status: 3, deposit: ETH, claimAmount: 0n, end: 100, claimDeadline: 220, responseDeadline: 300 };

  it("Ended: landlord can act up to and including the claim deadline, then the tenant can refund", () => {
    expect(nextStep(base, 220).action).toMatch(/Release the deposit or file a claim/);
    expect(nextStep(base, 221).action).toMatch(/tenant can take a full refund/);
    expect(nextStep({ ...base, role: "tenant" }, 221).action).toMatch(/claim your full refund/);
    expect(nextStep(base, 0).deadline).toBe(220);
  });

  it("Claimed: tenant responds until the response deadline, then the claim can be finalized", () => {
    const c = { ...base, status: 4, role: "tenant" as const };
    expect(nextStep(c, 300).action).toMatch(/Accept or dispute/);
    expect(nextStep(c, 301).action).toMatch(/finalized/);
  });

  it("Active counts down to the lease end; Disputed to the arbiter's deadline", () => {
    expect(nextStep({ ...base, status: 2 }, 0)).toMatchObject({ kind: "leaseEnd", deadline: 100 });
    const d = { ...base, status: 5, arbitrationDeadline: 400 };
    expect(nextStep(d, 400).action).toBe("With the arbiter");
    expect(nextStep(d, 401).action).toMatch(/request a new arbiter/);
  });

  it("Proposed, Closed and Cancelled have no deadline", () => {
    for (const status of [1, 6, 7]) expect(nextStep({ ...base, status }, 0).deadline).toBeUndefined();
    expect(nextStep({ ...base, status: 1, role: "tenant" }, 0).action).toMatch(/fund/);
    expect(nextStep({ ...base, status: 6 }, 0).action).toMatch(/withdraw/);
  });
});

describe("fmtCountdown", () => {
  it("formats days, hours, minutes and overdue", () => {
    expect(fmtCountdown(2 * 86400 + 4 * 3600)).toBe("2d 4h");
    expect(fmtCountdown(3600 + 120)).toBe("1h 2m");
    expect(fmtCountdown(185)).toBe("3m 05s");
    expect(fmtCountdown(9)).toBe("9s");
    expect(fmtCountdown(-12)).toBe("overdue 12s");
  });
});

import { nextActor, needsYou, journey } from "../lib/indexer";

describe("who acts next (Waiting on you)", () => {
  const base: DashboardLease = { id: "1", role: "landlord", status: 3, deposit: ETH, claimAmount: 0n, end: 100, claimDeadline: 220, responseDeadline: 300, arbitrationDeadline: 400 };
  it("follows the contract's windows", () => {
    expect(nextActor({ ...base, status: 1 }, 0)).toBe("tenant");
    expect(nextActor({ ...base, status: 2 }, 0)).toBe("none");
    expect(nextActor(base, 220)).toBe("landlord");
    expect(nextActor(base, 221)).toBe("tenant");
    expect(nextActor({ ...base, status: 4 }, 300)).toBe("tenant");
    expect(nextActor({ ...base, status: 4 }, 301)).toBe("landlord");
    expect(nextActor({ ...base, status: 5 }, 400)).toBe("arbiter");
    expect(nextActor({ ...base, status: 5 }, 401)).toBe("either");
    expect(nextActor({ ...base, status: 6 }, 0)).toBe("none");
  });
  it("needsYou matches the connected wallet's role", () => {
    expect(needsYou(base, 100)).toBe(true);
    expect(needsYou({ ...base, role: "tenant" }, 100)).toBe(false);
    expect(needsYou({ ...base, role: "tenant" }, 221)).toBe(true);
    expect(needsYou({ ...base, status: 5, role: "tenant" }, 401)).toBe(true);
  });
});

describe("journey track", () => {
  const base: DashboardLease = { id: "1", role: "tenant", status: 1, deposit: ETH, claimAmount: 0n, end: 0, claimDeadline: 0, responseDeadline: 0 };
  it("marks the current stage and the ones before it", () => {
    expect(journey({ ...base, status: 4 })).toEqual(["done", "done", "done", "current", "upcoming", "upcoming"]);
  });
  it("skips claim and dispute for a released lease, keeps claim for a claimed one", () => {
    expect(journey({ ...base, status: 6 })).toEqual(["done", "done", "done", "skipped", "skipped", "done"]);
    expect(journey({ ...base, status: 6, claimAmount: 1n })[3]).toBe("done");
  });
  it("a cancelled proposal stops after the first stage", () => {
    expect(journey({ ...base, status: 7 }).filter((s) => s === "done")).toHaveLength(1);
  });
});

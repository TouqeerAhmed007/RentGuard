// OWNER: Noor. Balance page data: chain is the source of truth, history from
// the indexer or the vault's events, mismatch warning.
import { describe, it, expect } from "vitest";
import { loadBalance, historyFromChain, totals } from "../lib/balance";

const ETH = 10n ** 18n;
const ME = "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc";
const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

/** Fake DepositVault: lease 1 (me = tenant) settled 0.6/0.4, lease 2 (me = landlord) settled 1/0, one withdrawal. */
function fakeVault(onChain: bigint, opts: { paused?: boolean; noEvents?: boolean } = {}) {
  const ev = (blockNumber: number, args: unknown[]) => ({ blockNumber, transactionHash: `0x${blockNumber}`, args });
  return {
    balanceOf: async () => onChain,
    paused: async () => opts.paused ?? false,
    filters: opts.noEvents ? {} : {
      Locked: (...a: unknown[]) => ({ ev: "Locked", a }),
      Settled: (...a: unknown[]) => ({ ev: "Settled", a }),
      Withdrawn: (...a: unknown[]) => ({ ev: "Withdrawn", a }),
    },
    queryFilter: async (f: any) => {
      if (f.ev === "Locked" && f.a[1]) return [ev(3, [2n])];        // as landlord
      if (f.ev === "Locked" && f.a[2]) return [ev(2, [1n])];        // as tenant
      if (f.ev === "Settled" && f.a[0] === 1n) return [ev(10, [1n, "0xreg", (ETH * 6n) / 10n, (ETH * 4n) / 10n])];
      if (f.ev === "Settled" && f.a[0] === 2n) return [ev(12, [2n, "0xreg", ETH, 0n])];
      if (f.ev === "Withdrawn") return [ev(11, [ME, (ETH * 4n) / 10n])];
      return [];
    },
  } as any;
}

const indexer = (available: bigint) => (url: string) =>
  new URL(url).pathname.startsWith("/balances/")
    ? json({ available: available.toString(), history: [
        { type: "credit", leaseId: "1", amount: ((ETH * 4n) / 10n).toString(), block: 10 },
        { type: "withdrawal", leaseId: null, amount: ((ETH * 4n) / 10n).toString(), block: 11 },
        { type: "credit", leaseId: "2", amount: ETH.toString(), block: 12 },
      ] })
    : json({}, 404);

describe("loadBalance", () => {
  it("shows the on-chain balance and the indexer's history when they agree", async () => {
    const d = await loadBalance(ME, fakeVault(ETH), indexer(ETH) as any);
    expect(d.available).toBe(ETH);
    expect(d.historySource).toBe("indexer");
    expect(d.mismatch).toBe(false);
    expect(d.history.map((h) => h.type)).toEqual(["credit", "withdrawal", "credit"]);
    expect(totals(d.history)).toEqual({ credited: ETH + (ETH * 4n) / 10n, withdrawn: (ETH * 4n) / 10n });
  });

  it("flags a mismatch and keeps the chain value when the indexer is behind", async () => {
    const d = await loadBalance(ME, fakeVault(ETH), indexer(0n) as any);
    expect(d.available).toBe(ETH);
    expect(d.indexerAvailable).toBe(0n);
    expect(d.mismatch).toBe(true);
  });

  it("rebuilds the history from the vault's events when the indexer is down", async () => {
    const down = () => Promise.reject(new TypeError("Failed to fetch"));
    const d = await loadBalance(ME, fakeVault(ETH, { paused: true }), down as any);
    expect(d.historySource).toBe("chain");
    expect(d.paused).toBe(true);
    expect(d.history.map((h) => [h.type, h.leaseId, h.amount])).toEqual([
      ["credit", "1", (ETH * 4n) / 10n],   // tenant's share of lease 1
      ["withdrawal", undefined, (ETH * 4n) / 10n],
      ["credit", "2", ETH],                // landlord's share of lease 2
    ]);
  });

  it("still returns the balance when no history source works", async () => {
    const down = () => Promise.reject(new Error("down"));
    const d = await loadBalance(ME, fakeVault(5n, { noEvents: true }), down as any);
    expect(d.available).toBe(5n);
    expect(d.historySource).toBe("none");
    expect(d.history).toEqual([]);
  });
});

describe("historyFromChain", () => {
  it("skips zero shares (the vault credits nothing for them)", async () => {
    const v = fakeVault(0n);
    const base = v.queryFilter;
    v.queryFilter = async (f: any) => (f.ev === "Settled" && f.a[0] === 2n ? [{ blockNumber: 12, transactionHash: "0x", args: [2n, "0xreg", 0n, ETH] }] : base(f));
    const h = await historyFromChain(v, ME);
    expect(h.filter((x) => x.leaseId === "2")).toEqual([]); // landlord got 0 on lease 2
  });
});

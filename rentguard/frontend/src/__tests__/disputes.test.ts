import { describe, it, expect } from "vitest";
import { shareFromBps, maxBps, isStalled, DisputeStatus, type Dispute } from "../lib/disputes";

const ETH = 10n ** 18n;

describe("split slider maths", () => {
  it("caps the landlord share at the claim and lets the slider reach it exactly", () => {
    const deposit = ETH, claim = (ETH * 333n) / 1000n; // 0.333 ETH
    const cap = maxBps(deposit, claim);
    expect(shareFromBps(deposit, claim, cap)).toBe(claim);
    expect(shareFromBps(deposit, claim, 10_000)).toBe(claim);
    expect(shareFromBps(deposit, claim, 0)).toBe(0n);
  });
  it("60/40 of a full claim", () => {
    expect(shareFromBps(ETH, ETH, 6000)).toBe((ETH * 6n) / 10n);
  });
  it("clamps out-of-range input", () => {
    expect(shareFromBps(ETH, ETH, -5)).toBe(0n);
    expect(shareFromBps(ETH, ETH, 99999)).toBe(ETH);
  });
});

describe("stalled detection mirrors the contract's reassign rule", () => {
  const base: Dispute = { leaseId: 1n, landlord: "0x1", tenant: "0x2", arbiter: "0xa", deposit: ETH, claimAmount: ETH, deadline: 100n, evidenceDigest: "0x", status: DisputeStatus.Open };
  it("not stalled at the deadline second, stalled one second after", () => {
    expect(isStalled(base, 100, true)).toBe(false);
    expect(isStalled(base, 101, true)).toBe(true);
  });
  it("stalled when unassigned or arbiter removed; never when resolved", () => {
    expect(isStalled({ ...base, arbiter: "0x0000000000000000000000000000000000000000" }, 0, false)).toBe(true);
    expect(isStalled(base, 0, false)).toBe(true);
    expect(isStalled({ ...base, status: DisputeStatus.Resolved }, 999, false)).toBe(false);
  });
});

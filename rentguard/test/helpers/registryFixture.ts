// OWNER: Kumail. Shared fixture for the LeaseRegistry tests (both variants).
// Uses the real optimized DisputeResolver (Touqeer) and MockDepositVault, so these
// tests isolate the registry. test/attacks.test.ts (Noor) runs the registry with
// the real DepositVault.
import { ethers } from "hardhat";
import { expect } from "chai";
import { time } from "@nomicfoundation/hardhat-network-helpers";

export const VARIANTS = ["optimized", "baseline"] as const;
export type Variant = (typeof VARIANTS)[number];

export const CLAIM_WINDOW = 7 * 86400;
export const RESPONSE_WINDOW = 5 * 86400;
export const ARB_WINDOW = 10 * 86400;
export const LEASE_LENGTH = 30 * 86400;
export const DEPOSIT = ethers.parseEther("1");
export const CID = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi"; // realistic 59-char CIDv1

export const Status = { None: 0n, Proposed: 1n, Active: 2n, Ended: 3n, Claimed: 4n, Disputed: 5n, Closed: 6n, Cancelled: 7n } as const;
export const Kind = { LeaseDoc: 0, MoveIn: 1, MoveOut: 2, Claim: 3 } as const;

export const h = (s: string) => ethers.keccak256(ethers.toUtf8Bytes(s));

const BASELINE_MESSAGES: Record<string, string> = {
  NotLandlord: "not landlord",
  NotTenant: "not tenant",
  NotParty: "not a party",
  NotResolver: "not resolver",
  WrongState: "wrong state",
  InvalidTenant: "invalid tenant",
  InvalidAmount: "invalid amount",
  InvalidDates: "invalid dates",
  InvalidHash: "invalid hash",
  InvalidKind: "invalid kind",
  WrongDeposit: "wrong deposit",
  WindowClosed: "window closed",
  WindowOpen: "window still open",
  EvidenceLocked: "evidence locked",
  HashMismatch: "hash mismatch",
  CannotConfirmOwnReport: "cannot confirm own report",
};
// OpenZeppelin errors are custom errors in both versions.
const SHARED_CUSTOM = new Set(["AccessControlUnauthorizedAccount", "EnforcedPause", "ExpectedPause"]);

export async function expectRevert(variant: Variant, p: Promise<unknown>, registry: any, err: string) {
  if (SHARED_CUSTOM.has(err)) return expect(p).to.be.revertedWithCustomError(registry, err);
  if (variant === "optimized") return expect(p).to.be.revertedWithCustomError(registry, err);
  return expect(p).to.be.revertedWith(BASELINE_MESSAGES[err]);
}

export const registryFqn = (v: Variant) => `contracts/${v}/LeaseRegistry.sol:LeaseRegistry`;

async function deploy(variant: Variant) {
  const [admin, landlord, tenant, a1, a2, outsider] = await ethers.getSigners();
  const vault: any = await ethers.deployContract("MockDepositVault");
  const resolver: any = await ethers.deployContract("contracts/optimized/DisputeResolver.sol:DisputeResolver", [
    admin.address, await vault.getAddress(), ARB_WINDOW,
  ]);
  const registry: any = await ethers.deployContract(registryFqn(variant), [
    admin.address, await vault.getAddress(), await resolver.getAddress(), CLAIM_WINDOW, RESPONSE_WINDOW,
  ]);
  await resolver.setRegistry(await registry.getAddress());
  await vault.setCaller(await registry.getAddress(), true);
  await vault.setCaller(await resolver.getAddress(), true);
  await resolver.registerArbiter(a1.address);
  await resolver.registerArbiter(a2.address);
  return { variant, admin, landlord, tenant, a1, a2, outsider, vault, resolver, registry };
}

export type Ctx = Awaited<ReturnType<typeof deploy>>;

export const fixtures = {
  optimized: () => deploy("optimized"),
  baseline: () => deploy("baseline"),
};

/** Landlord proposes a lease starting now. Returns the new lease id. */
export async function propose(ctx: Ctx, opts: { deposit?: bigint; length?: number; tenant?: string; cid?: string } = {}) {
  const now = BigInt(await time.latest());
  const end = now + BigInt(opts.length ?? LEASE_LENGTH);
  await ctx.registry.connect(ctx.landlord).proposeLease(
    opts.tenant ?? ctx.tenant.address, opts.deposit ?? DEPOSIT, now, end, h("lease.pdf"), opts.cid ?? CID,
  );
  return (await ctx.registry.leaseCount()) as bigint;
}

export async function proposeAndFund(ctx: Ctx, opts: { deposit?: bigint; length?: number } = {}) {
  const id = await propose(ctx, opts);
  await ctx.registry.connect(ctx.tenant).acceptAndFund(id, { value: opts.deposit ?? DEPOSIT });
  return id;
}

/** Funded lease whose end date has passed (status Ended). */
export async function endedLease(ctx: Ctx, opts: { deposit?: bigint } = {}) {
  const id = await proposeAndFund(ctx, opts);
  const l = await ctx.registry.getLease(id);
  await time.increaseTo(l.end);
  return id;
}

/** Ended lease with a landlord claim filed. */
export async function claimedLease(ctx: Ctx, opts: { deposit?: bigint; claim?: bigint } = {}) {
  const id = await endedLease(ctx, opts);
  const claim = opts.claim ?? ((opts.deposit ?? DEPOSIT) * 6n) / 10n;
  await ctx.registry.connect(ctx.landlord).fileClaim(id, claim, h("damage photos"), CID);
  return id;
}

/** The registered arbiter assigned to a dispute, as a signer. */
export async function assignedArbiter(ctx: Ctx, leaseId: bigint) {
  const arb = (await ctx.resolver.getDispute(leaseId)).arbiter;
  return [ctx.a1, ctx.a2].find((s) => s.address === arb)!;
}

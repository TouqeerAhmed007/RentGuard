import { ethers } from "hardhat";
import { expect } from "chai";

export const VARIANTS = ["optimized", "baseline"] as const;
export type Variant = (typeof VARIANTS)[number];

export const WINDOW = 3 * 60; // demo arbitration window (seconds)
export const DEPOSIT = ethers.parseEther("1");

// Baseline uses require strings; optimized uses custom errors. Same semantics.
const BASELINE_MESSAGES: Record<string, string> = {
  DisputeExists: "dispute already exists",
  InvalidParties: "invalid parties",
  InvalidDeposit: "invalid deposit",
  InvalidClaim: "invalid claim",
  NotOpen: "dispute not open",
  NotAssignedArbiter: "not assigned arbiter",
  ShareExceedsClaim: "share exceeds claim",
  ReassignNotAllowed: "reassign not allowed",
  NotAuthorized: "not authorized",
  AlreadyArbiter: "already arbiter",
  NotArbiter: "not arbiter",
  AdminCannotArbitrate: "admin cannot arbitrate",
  RegistryAlreadySet: "registry already set",
  UseDedicatedFunction: "use dedicated function",
  ZeroAddress: "arbiter is zero",
  BadConfirmation: "bad confirmation",
  TooManyArbiters: "too many arbiters",
};
// Optimized folds deposit/claim validation into one error.
const OPTIMIZED_ALIASES: Record<string, string> = { InvalidDeposit: "InvalidAmount", InvalidClaim: "InvalidAmount", BadConfirmation: "AccessControlBadConfirmation" };
// Errors inherited from OpenZeppelin are custom errors in both versions.
const SHARED_CUSTOM = new Set(["AccessControlUnauthorizedAccount", "EnforcedPause"]);

export async function expectRevert(variant: Variant, p: Promise<unknown>, contract: any, err: string) {
  if (SHARED_CUSTOM.has(err)) return expect(p).to.be.revertedWithCustomError(contract, err);
  if (variant === "optimized") return expect(p).to.be.revertedWithCustomError(contract, OPTIMIZED_ALIASES[err] ?? err);
  return expect(p).to.be.revertedWith(BASELINE_MESSAGES[err]);
}

async function deploy(variant: Variant, arbiterCount: number) {
  const [admin, landlord, tenant, a1, a2, a3, outsider] = await ethers.getSigners();
  const vault = await ethers.deployContract("MockDepositVault");
  const registry = await ethers.deployContract("MockLeaseRegistry");
  const resolver: any = await ethers.deployContract(`contracts/${variant}/DisputeResolver.sol:DisputeResolver`, [
    admin.address,
    await vault.getAddress(),
    WINDOW,
  ]);
  await resolver.setRegistry(await registry.getAddress());
  await registry.setResolver(await resolver.getAddress());
  await vault.setCaller(await resolver.getAddress(), true);
  const arbiters = [a1, a2, a3].slice(0, arbiterCount);
  for (const a of arbiters) await resolver.registerArbiter(a.address);
  return { admin, landlord, tenant, a1, a2, a3, outsider, vault, registry, resolver, arbiters };
}

/** Funds escrow in the vault and opens a dispute through the registry. */
export async function openDispute(
  ctx: Awaited<ReturnType<typeof deploy>>,
  leaseId: number,
  opts: { deposit?: bigint; claim?: bigint; landlord?: string; tenant?: string } = {},
) {
  const deposit = opts.deposit ?? DEPOSIT;
  const claim = opts.claim ?? (deposit * 6n) / 10n;
  const landlord = opts.landlord ?? ctx.landlord.address;
  const tenant = opts.tenant ?? ctx.tenant.address;
  await ctx.vault.lock(leaseId, landlord, tenant, { value: deposit });
  return ctx.registry.dispute(leaseId, landlord, tenant, deposit, claim);
}

export const fixtures = {
  optimized: { three: () => deploy("optimized", 3), none: () => deploy("optimized", 0), one: () => deploy("optimized", 1) },
  baseline: { three: () => deploy("baseline", 3), none: () => deploy("baseline", 0), one: () => deploy("baseline", 1) },
};

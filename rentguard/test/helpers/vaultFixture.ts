// OWNER: Noor. Fixtures for the DepositVault tests (both variants).
//   vaultOnly   the vault alone; an EOA ("caller") holds REGISTRY_CALLER_ROLE
//               and stands in for the registry/resolver, so every vault rule
//               can be tested directly.
//   fullSystem  real LeaseRegistry + DisputeResolver + DepositVault of the
//               same variant, wired exactly like scripts/deploy.ts (callers
//               granted, then frozen). Used by the attack scenarios.
import { ethers } from "hardhat";
import { expect } from "chai";
import { time } from "@nomicfoundation/hardhat-network-helpers";

export const VARIANTS = ["optimized", "baseline"] as const;
export type Variant = (typeof VARIANTS)[number];

export const DEPOSIT = ethers.parseEther("1");
export const CLAIM_WINDOW = 7 * 86400;
export const RESPONSE_WINDOW = 5 * 86400;
export const ARB_WINDOW = 10 * 86400;
export const LEASE_LENGTH = 30 * 86400;
export const UINT96_MAX = (1n << 96n) - 1n;

export const h = (s: string) => ethers.keccak256(ethers.toUtf8Bytes(s));
export const vaultFqn = (v: Variant) => `contracts/${v}/DepositVault.sol:DepositVault`;

const BASELINE_MESSAGES: Record<string, string> = {
  InvalidAmount: "invalid amount",
  InvalidParties: "invalid parties",
  AlreadyLocked: "already locked",
  NothingEscrowed: "nothing escrowed",
  BadSplit: "bad split",
  NothingToWithdraw: "nothing to withdraw",
  TransferFailed: "transfer failed",
  CallersFrozen: "callers frozen",
  // LeaseRegistry baseline messages used by the attack tests
  WrongState: "wrong state",
};
// OpenZeppelin errors are custom errors in both versions.
const SHARED_CUSTOM = new Set(["AccessControlUnauthorizedAccount", "EnforcedPause", "ExpectedPause"]);

export async function expectRevert(variant: Variant, p: Promise<unknown>, contract: any, err: string) {
  if (SHARED_CUSTOM.has(err) || variant === "optimized") return expect(p).to.be.revertedWithCustomError(contract, err);
  return expect(p).to.be.revertedWith(BASELINE_MESSAGES[err]);
}

async function vaultOnly(variant: Variant) {
  const [admin, landlord, tenant, a1, a2, outsider, caller] = await ethers.getSigners();
  const vault: any = await ethers.deployContract(vaultFqn(variant), [admin.address]);
  const ROLE = await vault.REGISTRY_CALLER_ROLE();
  await vault.grantRole(ROLE, caller.address);
  return { variant, admin, landlord, tenant, a1, a2, outsider, caller, vault, ROLE };
}

async function fullSystem(variant: Variant) {
  const [admin, landlord, tenant, a1, a2, outsider] = await ethers.getSigners();
  const vault: any = await ethers.deployContract(vaultFqn(variant), [admin.address]);
  const resolver: any = await ethers.deployContract(`contracts/${variant}/DisputeResolver.sol:DisputeResolver`, [
    admin.address, await vault.getAddress(), ARB_WINDOW,
  ]);
  const registry: any = await ethers.deployContract(`contracts/${variant}/LeaseRegistry.sol:LeaseRegistry`, [
    admin.address, await vault.getAddress(), await resolver.getAddress(), CLAIM_WINDOW, RESPONSE_WINDOW,
  ]);
  await resolver.setRegistry(await registry.getAddress());
  const ROLE = await vault.REGISTRY_CALLER_ROLE();
  await vault.grantRole(ROLE, await registry.getAddress());
  await vault.grantRole(ROLE, await resolver.getAddress());
  await vault.freezeCallers();
  await resolver.registerArbiter(a1.address);
  await resolver.registerArbiter(a2.address);
  const attacker: any = await ethers.deployContract("AttackerTenant", [await registry.getAddress(), await vault.getAddress()]);
  return { variant, admin, landlord, tenant, a1, a2, outsider, vault, registry, resolver, attacker, ROLE };
}

export type VaultCtx = Awaited<ReturnType<typeof vaultOnly>>;
export type SystemCtx = Awaited<ReturnType<typeof fullSystem>>;

export const fixtures = {
  optimized: { vaultOnly: () => vaultOnly("optimized"), fullSystem: () => fullSystem("optimized") },
  baseline: { vaultOnly: () => vaultOnly("baseline"), fullSystem: () => fullSystem("baseline") },
};

/** Landlord proposes a lease for `tenant` (address), starting now. Returns the id. */
export async function propose(ctx: SystemCtx, tenant: string, deposit = DEPOSIT) {
  const now = BigInt(await time.latest());
  await ctx.registry.connect(ctx.landlord).proposeLease(tenant, deposit, now, now + BigInt(LEASE_LENGTH), h("lease.pdf"), "bafy-lease");
  return (await ctx.registry.leaseCount()) as bigint;
}

/** Normal tenant funds a lease; the lease end date is then passed. */
export async function endedLease(ctx: SystemCtx, deposit = DEPOSIT) {
  const id = await propose(ctx, ctx.tenant.address, deposit);
  await ctx.registry.connect(ctx.tenant).acceptAndFund(id, { value: deposit });
  await time.increaseTo((await ctx.registry.getLease(id)).end);
  return id;
}

/** Lease whose tenant is the AttackerTenant contract, funded and ended. */
export async function attackerLease(ctx: SystemCtx, deposit = DEPOSIT) {
  const id = await propose(ctx, await ctx.attacker.getAddress(), deposit);
  await ctx.attacker.fund(id, { value: deposit });
  await time.increaseTo((await ctx.registry.getLease(id)).end);
  return id;
}

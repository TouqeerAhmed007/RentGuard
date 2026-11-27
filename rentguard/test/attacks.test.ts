// OWNER: Noor. Attack and misuse scenarios for the money path:
//   S1 reentrancy drain   S6 double release / double withdraw   S7 vault bypass
// Each runs against the real LeaseRegistry + DisputeResolver + DepositVault of
// the same variant, wired like scripts/deploy.ts (callers granted, then frozen).
import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture, impersonateAccount, setBalance } from "@nomicfoundation/hardhat-network-helpers";
import {
  VARIANTS, fixtures, expectRevert, endedLease, attackerLease, h, DEPOSIT, type SystemCtx,
} from "./helpers/vaultFixture";

const Mode = { Reenter: 0, Reject: 1, CallSettle: 2, Idle: 3 } as const;

/** Act as a whitelisted contract (registry or resolver) from a test. */
async function as(addr: string) {
  await impersonateAccount(addr);
  await setBalance(addr, ethers.parseEther("10"));
  return ethers.getSigner(addr);
}

const vaultEth = async (ctx: SystemCtx) => ethers.provider.getBalance(await ctx.vault.getAddress());

for (const variant of VARIANTS) {
  describe(`Attack scenarios on the money path (${variant})`, () => {
    const fx = fixtures[variant].fullSystem;

    describe("S1 reentrancy drain", () => {
      it("AttackerTenant re-entering withdraw() from receive() gets its own deposit once and nothing more", async () => {
        const ctx = await loadFixture(fx);
        const honest = await endedLease(ctx);          // someone else's 1 ETH stays escrowed
        const evil = await attackerLease(ctx);         // attacker is the tenant here
        await ctx.registry.connect(ctx.landlord).releaseDeposit(evil); // credits attacker 1 ETH
        expect(await vaultEth(ctx)).to.equal(2n * DEPOSIT);

        await ctx.attacker.setMode(Mode.Reenter);
        await ctx.attacker.setMaxReentries(5);
        await expect(ctx.attacker.attack()).to.changeEtherBalance(ctx.attacker, DEPOSIT);

        expect(await ctx.attacker.reentryAttempts()).to.equal(1n);   // it tried
        expect(await ctx.attacker.reentrySuccesses()).to.equal(0n);  // and was blocked
        expect(await ctx.attacker.totalReceived()).to.equal(DEPOSIT);
        expect(await ctx.vault.balanceOf(await ctx.attacker.getAddress())).to.equal(0n);
        expect(await ctx.vault.escrowOf(honest)).to.equal(DEPOSIT);   // honest escrow untouched
        expect(await vaultEth(ctx)).to.equal(DEPOSIT);
      });

      it("the same attack also fails on a credit from a dispute ruling (resolver path)", async () => {
        const ctx = await loadFixture(fx);
        const honest = await endedLease(ctx);
        const evil = await attackerLease(ctx);
        await ctx.registry.connect(ctx.landlord).fileClaim(evil, DEPOSIT / 2n, h("damage"), "bafy-claim");
        const attackerSigner = await as(await ctx.attacker.getAddress());
        await ctx.registry.connect(attackerSigner).disputeClaim(evil);
        const arb = (await ctx.resolver.getDispute(evil)).arbiter;
        const arbSigner = [ctx.a1, ctx.a2].find((s) => s.address === arb)!;
        await ctx.resolver.connect(arbSigner).resolve(evil, DEPOSIT / 4n); // attacker gets 0.75

        await ctx.attacker.setMode(Mode.Reenter);
        await expect(ctx.attacker.attack()).to.changeEtherBalance(ctx.attacker, (DEPOSIT * 3n) / 4n);
        expect(await ctx.attacker.reentrySuccesses()).to.equal(0n);
        expect(await ctx.vault.escrowOf(honest)).to.equal(DEPOSIT);
        expect(await ctx.vault.balanceOf(ctx.landlord.address)).to.equal(DEPOSIT / 4n);
      });

      it("a tenant contract that refuses ETH cannot lose or corrupt its credit (TransferFailed, then retry)", async () => {
        const ctx = await loadFixture(fx);
        const evil = await attackerLease(ctx);
        await ctx.registry.connect(ctx.landlord).releaseDeposit(evil);

        await ctx.attacker.setMode(Mode.Reject);
        await expectRevert(variant, ctx.attacker.attack(), ctx.vault, "TransferFailed");
        expect(await ctx.vault.balanceOf(await ctx.attacker.getAddress())).to.equal(DEPOSIT); // rolled back, still owed

        await ctx.attacker.setMode(Mode.Idle);
        await expect(ctx.attacker.attack()).to.changeEtherBalance(ctx.attacker, DEPOSIT);
      });
    });

    describe("S6 double release and double withdraw", () => {
      it("a lease releases once: the registry rejects a second release", async () => {
        const ctx = await loadFixture(fx);
        const id = await endedLease(ctx);
        await ctx.registry.connect(ctx.landlord).releaseDeposit(id);
        await expectRevert(variant, ctx.registry.connect(ctx.landlord).releaseDeposit(id), ctx.registry, "WrongState");
        await expectRevert(variant, ctx.registry.connect(ctx.tenant).claimTimeoutRefund(id), ctx.registry, "WrongState");
        expect(await ctx.vault.balanceOf(ctx.tenant.address)).to.equal(DEPOSIT);
      });

      it("even posing as the registry, a second settle of the same lease is rejected by the vault", async () => {
        const ctx = await loadFixture(fx);
        const id = await endedLease(ctx);
        await ctx.registry.connect(ctx.landlord).releaseDeposit(id);
        const reg = await as(await ctx.registry.getAddress());
        await expectRevert(variant, ctx.vault.connect(reg).settle(id, 0, DEPOSIT), ctx.vault, "NothingEscrowed");
        await expectRevert(variant, ctx.vault.connect(reg).settle(id, DEPOSIT, 0), ctx.vault, "NothingEscrowed");
        await expectRevert(variant,
          ctx.vault.connect(reg).lock(id, ctx.landlord.address, ctx.tenant.address, { value: DEPOSIT }),
          ctx.vault, "AlreadyLocked");
        expect(await ctx.vault.balanceOf(ctx.tenant.address)).to.equal(DEPOSIT);
        expect(await ctx.vault.balanceOf(ctx.landlord.address)).to.equal(0n);
      });

      it("after a dispute ruling, neither the registry flow nor a replayed resolver settle pays again", async () => {
        const ctx = await loadFixture(fx);
        const id = await endedLease(ctx);
        await ctx.registry.connect(ctx.landlord).fileClaim(id, DEPOSIT, h("damage"), "bafy-claim");
        await ctx.registry.connect(ctx.tenant).disputeClaim(id);
        const arb = (await ctx.resolver.getDispute(id)).arbiter;
        const arbSigner = [ctx.a1, ctx.a2].find((s) => s.address === arb)!;
        await ctx.resolver.connect(arbSigner).resolve(id, (DEPOSIT * 6n) / 10n);

        await expectRevert(variant, ctx.registry.connect(ctx.tenant).acceptClaim(id), ctx.registry, "WrongState");
        await expectRevert(variant, ctx.registry.connect(ctx.landlord).finalizeClaim(id), ctx.registry, "WrongState");
        const res = await as(await ctx.resolver.getAddress());
        await expectRevert(variant, ctx.vault.connect(res).settle(id, DEPOSIT, 0), ctx.vault, "NothingEscrowed");
        expect(await ctx.vault.balanceOf(ctx.landlord.address)).to.equal((DEPOSIT * 6n) / 10n);
        expect(await ctx.vault.balanceOf(ctx.tenant.address)).to.equal((DEPOSIT * 4n) / 10n);
      });

      it("a credit withdraws once, and total paid out equals total deposited", async () => {
        const ctx = await loadFixture(fx);
        const a = await endedLease(ctx);
        const b = await endedLease(ctx);
        await ctx.registry.connect(ctx.landlord).releaseDeposit(a);
        await ctx.registry.connect(ctx.landlord).fileClaim(b, DEPOSIT / 2n, h("damage"), "bafy-claim");
        await ctx.registry.connect(ctx.tenant).acceptClaim(b);

        await expect(ctx.vault.connect(ctx.tenant).withdraw()).to.changeEtherBalance(ctx.tenant, DEPOSIT + DEPOSIT / 2n);
        await expect(ctx.vault.connect(ctx.landlord).withdraw()).to.changeEtherBalance(ctx.landlord, DEPOSIT / 2n);
        await expectRevert(variant, ctx.vault.connect(ctx.tenant).withdraw(), ctx.vault, "NothingToWithdraw");
        await expectRevert(variant, ctx.vault.connect(ctx.landlord).withdraw(), ctx.vault, "NothingToWithdraw");
        expect(await vaultEth(ctx)).to.equal(0n);
      });
    });

    describe("S7 bypassing the registry to call the vault directly", () => {
      it("no account can call settle or lock directly: outsider, parties, arbiter or admin", async () => {
        const ctx = await loadFixture(fx);
        const id = await endedLease(ctx);
        for (const s of [ctx.outsider, ctx.landlord, ctx.tenant, ctx.a1, ctx.admin]) {
          await expectRevert(variant, ctx.vault.connect(s).settle(id, DEPOSIT, 0), ctx.vault, "AccessControlUnauthorizedAccount");
          await expectRevert(variant,
            ctx.vault.connect(s).lock(999, s.address, ctx.tenant.address === s.address ? ctx.landlord.address : ctx.tenant.address, { value: DEPOSIT }),
            ctx.vault, "AccessControlUnauthorizedAccount");
        }
        expect(await ctx.vault.escrowOf(id)).to.equal(DEPOSIT);
      });

      it("the attacker contract cannot call settle from inside its receive() either", async () => {
        const ctx = await loadFixture(fx);
        const honest = await endedLease(ctx);
        const evil = await attackerLease(ctx);
        await ctx.registry.connect(ctx.landlord).releaseDeposit(evil);
        await ctx.attacker.setSettleTarget(honest, DEPOSIT);
        await ctx.attacker.setMode(Mode.CallSettle);
        await ctx.attacker.attack();
        expect(await ctx.attacker.reentrySuccesses()).to.equal(0n);
        expect(await ctx.vault.escrowOf(honest)).to.equal(DEPOSIT);
      });

      it("after deployment the admin cannot add itself (or anyone) as a caller, or remove the real ones", async () => {
        const ctx = await loadFixture(fx);
        expect(await ctx.vault.callersFrozen()).to.equal(true);
        await expectRevert(variant, ctx.vault.connect(ctx.admin).grantRole(ctx.ROLE, ctx.admin.address), ctx.vault, "CallersFrozen");
        await expectRevert(variant, ctx.vault.connect(ctx.admin).grantRole(ctx.ROLE, ctx.outsider.address), ctx.vault, "CallersFrozen");
        await expectRevert(variant, ctx.vault.connect(ctx.admin).revokeRole(ctx.ROLE, await ctx.registry.getAddress()), ctx.vault, "CallersFrozen");
        expect(await ctx.vault.hasRole(ctx.ROLE, ctx.admin.address)).to.equal(false);
      });

      it("even a whitelisted caller can only credit the lease's recorded landlord and tenant", async () => {
        const ctx = await loadFixture(fx);
        const id = await endedLease(ctx);
        const reg = await as(await ctx.registry.getAddress());
        await ctx.vault.connect(reg).settle(id, DEPOSIT / 2n, DEPOSIT / 2n);
        for (const s of [ctx.admin, ctx.outsider, ctx.a1]) expect(await ctx.vault.balanceOf(s.address)).to.equal(0n);
        expect(await ctx.vault.balanceOf(await ctx.registry.getAddress())).to.equal(0n);
        expect(await ctx.vault.balanceOf(ctx.landlord.address)).to.equal(DEPOSIT / 2n);
      });

      it("an admin pause of the vault cannot trap credited money", async () => {
        const ctx = await loadFixture(fx);
        const id = await endedLease(ctx);
        await ctx.vault.connect(ctx.admin).pause();
        await ctx.registry.connect(ctx.landlord).releaseDeposit(id); // settle is not pausable
        await expect(ctx.vault.connect(ctx.tenant).withdraw()).to.changeEtherBalance(ctx.tenant, DEPOSIT);
      });
    });
  });
}

describe("S1 contrast: why CEI and nonReentrant are needed", () => {
  it("the same AttackerTenant drains a vault that pays before zeroing the balance", async () => {
    const [, victim1, victim2] = await ethers.getSigners();
    const vuln: any = await ethers.deployContract("VulnerableVault");
    const attacker: any = await ethers.deployContract("AttackerTenant", [ethers.ZeroAddress, await vuln.getAddress()]);
    const five = ethers.parseEther("5");
    await vuln.credit(victim1.address, { value: ethers.parseEther("3") });
    await vuln.credit(victim2.address, { value: ethers.parseEther("2") });
    await vuln.credit(await attacker.getAddress(), { value: DEPOSIT }); // attacker is owed only 1 ETH

    await attacker.setMode(Mode.Reenter);
    await attacker.setMaxReentries(5);
    await attacker.attack();

    expect(await attacker.reentrySuccesses()).to.equal(5n);
    expect(await attacker.totalReceived()).to.equal(DEPOSIT + five); // 6 ETH taken for a 1 ETH credit
    expect(await ethers.provider.getBalance(await vuln.getAddress())).to.equal(0n); // victims' 5 ETH gone
  });
});

// OWNER: Noor. DepositVault unit tests: normal, boundary, failure and
// unauthorized cases. Runs against both baseline and optimized.
// The "caller" signer holds REGISTRY_CALLER_ROLE and stands in for the
// registry / resolver, so the vault's own rules are tested in isolation.
import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture, setBalance } from "@nomicfoundation/hardhat-network-helpers";
import { VARIANTS, fixtures, expectRevert, DEPOSIT, UINT96_MAX, type VaultCtx } from "./helpers/vaultFixture";

const lock = (ctx: VaultCtx, id: number | bigint, value = DEPOSIT) =>
  ctx.vault.connect(ctx.caller).lock(id, ctx.landlord.address, ctx.tenant.address, { value });

for (const variant of VARIANTS) {
  describe(`DepositVault (${variant})`, () => {
    const fx = fixtures[variant].vaultOnly;

    describe("deployment", () => {
      it("gives the admin DEFAULT_ADMIN and ADMIN roles, starts unpaused and unfrozen", async () => {
        const ctx = await loadFixture(fx);
        expect(await ctx.vault.hasRole(await ctx.vault.ADMIN_ROLE(), ctx.admin.address)).to.equal(true);
        expect(await ctx.vault.hasRole(await ctx.vault.DEFAULT_ADMIN_ROLE(), ctx.admin.address)).to.equal(true);
        expect(await ctx.vault.paused()).to.equal(false);
        expect(await ctx.vault.callersFrozen()).to.equal(false);
      });

      it("rejects a zero admin address", async () => {
        const ctx = await loadFixture(fx);
        await expect(ethers.deployContract(`contracts/${variant}/DepositVault.sol:DepositVault`, [ethers.ZeroAddress]))
          .to.be.revertedWithCustomError(ctx.vault, "ZeroAddress");
      });

      it("rejects plain ETH sent without lock()", async () => {
        const ctx = await loadFixture(fx);
        await expect(ctx.outsider.sendTransaction({ to: await ctx.vault.getAddress(), value: 1n })).to.be.reverted;
      });
    });

    describe("lock (normal)", () => {
      it("escrows the deposit, records both parties and emits Locked", async () => {
        const ctx = await loadFixture(fx);
        const tx = lock(ctx, 1);
        await expect(tx).to.emit(ctx.vault, "Locked").withArgs(1, ctx.landlord.address, ctx.tenant.address, DEPOSIT);
        await expect(tx).to.changeEtherBalances([ctx.caller, ctx.vault], [-DEPOSIT, DEPOSIT]);
        expect(await ctx.vault.escrowOf(1)).to.equal(DEPOSIT);
        const [l, t] = await ctx.vault.partiesOf(1);
        expect([l, t]).to.deep.equal([ctx.landlord.address, ctx.tenant.address]);
      });

      it("keeps separate escrows per lease", async () => {
        const ctx = await loadFixture(fx);
        await lock(ctx, 1, DEPOSIT);
        await lock(ctx, 2, 3n * DEPOSIT);
        expect(await ctx.vault.escrowOf(1)).to.equal(DEPOSIT);
        expect(await ctx.vault.escrowOf(2)).to.equal(3n * DEPOSIT);
        expect(await ctx.vault.escrowOf(3)).to.equal(0n);
      });
    });

    describe("lock (boundary and failure)", () => {
      it("accepts a 1 wei deposit", async () => {
        const ctx = await loadFixture(fx);
        await lock(ctx, 1, 1n);
        expect(await ctx.vault.escrowOf(1)).to.equal(1n);
      });

      it("accepts exactly uint96 max and rejects uint96 max + 1", async () => {
        const ctx = await loadFixture(fx);
        await setBalance(ctx.caller.address, UINT96_MAX * 3n);
        await expectRevert(variant, lock(ctx, 2, UINT96_MAX + 1n), ctx.vault, "InvalidAmount");
        await lock(ctx, 1, UINT96_MAX);
        expect(await ctx.vault.escrowOf(1)).to.equal(UINT96_MAX);
      });

      it("rejects a zero deposit", async () => {
        const ctx = await loadFixture(fx);
        await expectRevert(variant, lock(ctx, 1, 0n), ctx.vault, "InvalidAmount");
      });

      it("rejects zero, missing or identical parties", async () => {
        const ctx = await loadFixture(fx);
        const v = ctx.vault.connect(ctx.caller);
        const Z = ethers.ZeroAddress;
        await expectRevert(variant, v.lock(1, Z, ctx.tenant.address, { value: DEPOSIT }), ctx.vault, "InvalidParties");
        await expectRevert(variant, v.lock(1, ctx.landlord.address, Z, { value: DEPOSIT }), ctx.vault, "InvalidParties");
        await expectRevert(variant, v.lock(1, ctx.landlord.address, ctx.landlord.address, { value: DEPOSIT }), ctx.vault, "InvalidParties");
      });

      it("rejects locking the same lease twice, even after it was settled", async () => {
        const ctx = await loadFixture(fx);
        await lock(ctx, 1);
        await expectRevert(variant, lock(ctx, 1), ctx.vault, "AlreadyLocked");
        await ctx.vault.connect(ctx.caller).settle(1, 0, DEPOSIT);
        await expectRevert(variant, lock(ctx, 1), ctx.vault, "AlreadyLocked");
      });

      it("is blocked while paused and works again after unpause", async () => {
        const ctx = await loadFixture(fx);
        await ctx.vault.connect(ctx.admin).pause();
        await expectRevert(variant, lock(ctx, 1), ctx.vault, "EnforcedPause");
        await ctx.vault.connect(ctx.admin).unpause();
        await lock(ctx, 1);
      });
    });

    describe("settle (normal)", () => {
      for (const [label, toL, toT] of [
        ["all to the tenant", 0n, DEPOSIT],
        ["all to the landlord", DEPOSIT, 0n],
        ["a 60 / 40 split", (DEPOSIT * 6n) / 10n, (DEPOSIT * 4n) / 10n],
      ] as const) {
        it(`credits ${label} and zeroes the escrow`, async () => {
          const ctx = await loadFixture(fx);
          await lock(ctx, 1);
          const tx = ctx.vault.connect(ctx.caller).settle(1, toL, toT);
          await expect(tx).to.emit(ctx.vault, "Settled").withArgs(1, ctx.caller.address, toL, toT);
          await expect(tx).to.changeEtherBalance(ctx.vault, 0n); // credits only, no ETH leaves
          expect(await ctx.vault.escrowOf(1)).to.equal(0n);
          expect(await ctx.vault.balanceOf(ctx.landlord.address)).to.equal(toL);
          expect(await ctx.vault.balanceOf(ctx.tenant.address)).to.equal(toT);
        });
      }

      it("adds up credits from several leases", async () => {
        const ctx = await loadFixture(fx);
        await lock(ctx, 1);
        await lock(ctx, 2);
        await ctx.vault.connect(ctx.caller).settle(1, 0, DEPOSIT);
        await ctx.vault.connect(ctx.caller).settle(2, DEPOSIT / 2n, DEPOSIT / 2n);
        expect(await ctx.vault.balanceOf(ctx.tenant.address)).to.equal(DEPOSIT + DEPOSIT / 2n);
        expect(await ctx.vault.balanceOf(ctx.landlord.address)).to.equal(DEPOSIT / 2n);
      });

      it("only ever credits the two recorded parties", async () => {
        const ctx = await loadFixture(fx);
        await lock(ctx, 1);
        await ctx.vault.connect(ctx.caller).settle(1, DEPOSIT / 2n, DEPOSIT / 2n);
        for (const s of [ctx.caller, ctx.admin, ctx.outsider, ctx.a1]) {
          expect(await ctx.vault.balanceOf(s.address)).to.equal(0n);
        }
      });

      it("still works while paused, so decided releases are never trapped", async () => {
        const ctx = await loadFixture(fx);
        await lock(ctx, 1);
        await ctx.vault.connect(ctx.admin).pause();
        await ctx.vault.connect(ctx.caller).settle(1, 0, DEPOSIT);
        expect(await ctx.vault.balanceOf(ctx.tenant.address)).to.equal(DEPOSIT);
      });
    });

    describe("settle (boundary and failure)", () => {
      it("rejects a split that is 1 wei short or 1 wei over", async () => {
        const ctx = await loadFixture(fx);
        await lock(ctx, 1);
        const v = ctx.vault.connect(ctx.caller);
        await expectRevert(variant, v.settle(1, DEPOSIT / 2n, DEPOSIT / 2n - 1n), ctx.vault, "BadSplit");
        await expectRevert(variant, v.settle(1, DEPOSIT / 2n, DEPOSIT / 2n + 1n), ctx.vault, "BadSplit");
        await expectRevert(variant, v.settle(1, DEPOSIT + 1n, 0), ctx.vault, "BadSplit");
        expect(await ctx.vault.escrowOf(1)).to.equal(DEPOSIT);
      });

      it("rejects a lease that was never locked", async () => {
        const ctx = await loadFixture(fx);
        await expectRevert(variant, ctx.vault.connect(ctx.caller).settle(42, 0, 0), ctx.vault, "NothingEscrowed");
      });

      it("rejects settling the same lease a second time", async () => {
        const ctx = await loadFixture(fx);
        await lock(ctx, 1);
        await ctx.vault.connect(ctx.caller).settle(1, 0, DEPOSIT);
        await expectRevert(variant, ctx.vault.connect(ctx.caller).settle(1, 0, DEPOSIT), ctx.vault, "NothingEscrowed");
        await expectRevert(variant, ctx.vault.connect(ctx.caller).settle(1, 0, 0), ctx.vault, "NothingEscrowed");
      });

      it("settles a 1 wei escrow", async () => {
        const ctx = await loadFixture(fx);
        await lock(ctx, 1, 1n);
        await ctx.vault.connect(ctx.caller).settle(1, 1n, 0n);
        expect(await ctx.vault.balanceOf(ctx.landlord.address)).to.equal(1n);
      });
    });

    describe("withdraw", () => {
      it("sends the whole credit, zeroes it and emits Withdrawn", async () => {
        const ctx = await loadFixture(fx);
        await lock(ctx, 1);
        await ctx.vault.connect(ctx.caller).settle(1, 0, DEPOSIT);
        const tx = ctx.vault.connect(ctx.tenant).withdraw();
        await expect(tx).to.emit(ctx.vault, "Withdrawn").withArgs(ctx.tenant.address, DEPOSIT);
        await expect(tx).to.changeEtherBalances([ctx.tenant, ctx.vault], [DEPOSIT, -DEPOSIT]);
        expect(await ctx.vault.balanceOf(ctx.tenant.address)).to.equal(0n);
        // Baseline keeps an on-chain history array (what O4 removes); optimized relies on the event.
        if (variant === "baseline") expect(await ctx.vault.withdrawalCount()).to.equal(1n);
      });

      it("rejects a withdraw with nothing credited, and a second withdraw", async () => {
        const ctx = await loadFixture(fx);
        await expectRevert(variant, ctx.vault.connect(ctx.outsider).withdraw(), ctx.vault, "NothingToWithdraw");
        await lock(ctx, 1);
        await ctx.vault.connect(ctx.caller).settle(1, 0, DEPOSIT);
        await ctx.vault.connect(ctx.tenant).withdraw();
        await expectRevert(variant, ctx.vault.connect(ctx.tenant).withdraw(), ctx.vault, "NothingToWithdraw");
      });

      it("pays only the caller's own credit and leaves other escrow untouched", async () => {
        const ctx = await loadFixture(fx);
        await lock(ctx, 1);
        await lock(ctx, 2);
        await ctx.vault.connect(ctx.caller).settle(1, DEPOSIT / 4n, (DEPOSIT * 3n) / 4n);
        await expect(ctx.vault.connect(ctx.landlord).withdraw()).to.changeEtherBalance(ctx.landlord, DEPOSIT / 4n);
        expect(await ctx.vault.balanceOf(ctx.tenant.address)).to.equal((DEPOSIT * 3n) / 4n);
        expect(await ctx.vault.escrowOf(2)).to.equal(DEPOSIT);
        expect(await ethers.provider.getBalance(await ctx.vault.getAddress())).to.equal(DEPOSIT + (DEPOSIT * 3n) / 4n);
      });

      it("stays open while paused, so users can always recover credited funds", async () => {
        const ctx = await loadFixture(fx);
        await lock(ctx, 1);
        await ctx.vault.connect(ctx.caller).settle(1, 0, DEPOSIT);
        await ctx.vault.connect(ctx.admin).pause();
        await expect(ctx.vault.connect(ctx.tenant).withdraw()).to.changeEtherBalance(ctx.tenant, DEPOSIT);
      });
    });

    describe("unauthorized callers", () => {
      it("nobody without REGISTRY_CALLER_ROLE can lock, including the admin and the parties", async () => {
        const ctx = await loadFixture(fx);
        for (const s of [ctx.admin, ctx.landlord, ctx.tenant, ctx.a1, ctx.outsider]) {
          await expectRevert(variant, ctx.vault.connect(s).lock(1, ctx.landlord.address, ctx.tenant.address, { value: DEPOSIT }), ctx.vault, "AccessControlUnauthorizedAccount");
        }
      });

      it("nobody without REGISTRY_CALLER_ROLE can settle, including the admin and the parties", async () => {
        const ctx = await loadFixture(fx);
        await lock(ctx, 1);
        for (const s of [ctx.admin, ctx.landlord, ctx.tenant, ctx.a1, ctx.outsider]) {
          await expectRevert(variant, ctx.vault.connect(s).settle(1, 0, DEPOSIT), ctx.vault, "AccessControlUnauthorizedAccount");
        }
        expect(await ctx.vault.escrowOf(1)).to.equal(DEPOSIT);
      });

      it("only the admin can pause, unpause and freeze callers", async () => {
        const ctx = await loadFixture(fx);
        for (const s of [ctx.landlord, ctx.tenant, ctx.caller, ctx.outsider]) {
          await expectRevert(variant, ctx.vault.connect(s).pause(), ctx.vault, "AccessControlUnauthorizedAccount");
          await expectRevert(variant, ctx.vault.connect(s).freezeCallers(), ctx.vault, "AccessControlUnauthorizedAccount");
        }
        await ctx.vault.connect(ctx.admin).pause();
        await expectRevert(variant, ctx.vault.connect(ctx.outsider).unpause(), ctx.vault, "AccessControlUnauthorizedAccount");
      });

      it("only the admin can grant REGISTRY_CALLER_ROLE", async () => {
        const ctx = await loadFixture(fx);
        await expectRevert(variant, ctx.vault.connect(ctx.outsider).grantRole(ctx.ROLE, ctx.outsider.address), ctx.vault, "AccessControlUnauthorizedAccount");
        await expectRevert(variant, ctx.vault.connect(ctx.caller).grantRole(ctx.ROLE, ctx.outsider.address), ctx.vault, "AccessControlUnauthorizedAccount");
      });
    });

    describe("freezeCallers", () => {
      it("blocks granting and revoking REGISTRY_CALLER_ROLE afterwards", async () => {
        const ctx = await loadFixture(fx);
        await expect(ctx.vault.connect(ctx.admin).freezeCallers()).to.emit(ctx.vault, "CallerListFrozen").withArgs(ctx.admin.address);
        expect(await ctx.vault.callersFrozen()).to.equal(true);
        await expectRevert(variant, ctx.vault.connect(ctx.admin).grantRole(ctx.ROLE, ctx.admin.address), ctx.vault, "CallersFrozen");
        await expectRevert(variant, ctx.vault.connect(ctx.admin).revokeRole(ctx.ROLE, ctx.caller.address), ctx.vault, "CallersFrozen");
        expect(await ctx.vault.hasRole(ctx.ROLE, ctx.caller.address)).to.equal(true);
      });

      it("does not affect other roles", async () => {
        const ctx = await loadFixture(fx);
        await ctx.vault.connect(ctx.admin).freezeCallers();
        const ADMIN = await ctx.vault.ADMIN_ROLE();
        await ctx.vault.connect(ctx.admin).grantRole(ADMIN, ctx.a1.address);
        expect(await ctx.vault.hasRole(ADMIN, ctx.a1.address)).to.equal(true);
      });

      it("before freezing, the admin can still revoke a caller", async () => {
        const ctx = await loadFixture(fx);
        await ctx.vault.connect(ctx.admin).revokeRole(ctx.ROLE, ctx.caller.address);
        await expectRevert(variant, lock(ctx, 1), ctx.vault, "AccessControlUnauthorizedAccount");
      });
    });
  });
}

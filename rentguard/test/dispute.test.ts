import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";
import { VARIANTS, fixtures, openDispute, expectRevert, WINDOW, DEPOSIT } from "./helpers/disputeFixture";

const OPEN = 1n;
const RESOLVED = 2n;

for (const variant of VARIANTS) {
  describe(`DisputeResolver (${variant})`, () => {
    const three = fixtures[variant].three;

    describe("normal flow", () => {
      it("opens a dispute, snapshots evidence and assigns an arbiter with a deadline", async () => {
        const ctx = await loadFixture(three);
        await expect(openDispute(ctx, 1)).to.emit(ctx.resolver, "DisputeOpened").and.to.emit(ctx.resolver, "ArbiterAssigned");
        const d = await ctx.resolver.getDispute(1);
        expect(d.status).to.equal(OPEN);
        expect(d.arbiter).to.equal(ctx.a1.address);
        expect(d.deadline).to.equal(BigInt(await time.latest()) + BigInt(WINDOW));
        expect(d.deposit).to.equal(DEPOSIT);
      });

      it("assigns arbiters round robin", async () => {
        const ctx = await loadFixture(three);
        const got: string[] = [];
        for (let i = 1; i <= 4; i++) {
          await openDispute(ctx, i);
          got.push((await ctx.resolver.getDispute(i)).arbiter);
        }
        expect(got).to.deep.equal([ctx.a1.address, ctx.a2.address, ctx.a3.address, ctx.a1.address]);
      });

      it("resolves a 60/40 split: credits the vault and closes the lease", async () => {
        const ctx = await loadFixture(three);
        await openDispute(ctx, 1, { claim: DEPOSIT });
        const share = (DEPOSIT * 6n) / 10n;
        await expect(ctx.resolver.connect(ctx.a1).resolve(1, share))
          .to.emit(ctx.resolver, "DisputeResolved")
          .withArgs(1, ctx.a1.address, share, DEPOSIT - share);
        expect(await ctx.vault.balanceOf(ctx.landlord.address)).to.equal(share);
        expect(await ctx.vault.balanceOf(ctx.tenant.address)).to.equal(DEPOSIT - share);
        expect(await ctx.vault.escrowOf(1)).to.equal(0);
        expect(await ctx.registry.closed(1)).to.equal(true);
        expect((await ctx.resolver.getDispute(1)).status).to.equal(RESOLVED);
      });

      it("parties can withdraw what the ruling credited", async () => {
        const ctx = await loadFixture(three);
        await openDispute(ctx, 1);
        await ctx.resolver.connect(ctx.a1).resolve(1, 0);
        await expect(ctx.vault.connect(ctx.tenant).withdraw()).to.changeEtherBalance(ctx.tenant, DEPOSIT);
      });
    });

    describe("boundaries", () => {
      it("allows split 0/100 and 100/0", async () => {
        const ctx = await loadFixture(three);
        await openDispute(ctx, 1, { claim: DEPOSIT });
        await openDispute(ctx, 2, { claim: DEPOSIT });
        await ctx.resolver.connect(ctx.a1).resolve(1, 0);
        await ctx.resolver.connect(ctx.a2).resolve(2, DEPOSIT);
        expect(await ctx.vault.balanceOf(ctx.tenant.address)).to.equal(DEPOSIT);
        expect(await ctx.vault.balanceOf(ctx.landlord.address)).to.equal(DEPOSIT);
      });

      it("landlord share may equal the claim but not claim + 1 wei", async () => {
        const ctx = await loadFixture(three);
        const claim = ethers.parseEther("0.3");
        await openDispute(ctx, 1, { claim });
        await expectRevert(variant, ctx.resolver.connect(ctx.a1).resolve(1, claim + 1n), ctx.resolver, "ShareExceedsClaim");
        await ctx.resolver.connect(ctx.a1).resolve(1, claim);
        expect(await ctx.vault.balanceOf(ctx.landlord.address)).to.equal(claim);
      });

      it("works with a 1 wei deposit", async () => {
        const ctx = await loadFixture(three);
        await openDispute(ctx, 1, { deposit: 1n, claim: 1n });
        await ctx.resolver.connect(ctx.a1).resolve(1, 1n);
        expect(await ctx.vault.balanceOf(ctx.landlord.address)).to.equal(1n);
      });

      it("reassign is refused at the deadline second and allowed one second later", async () => {
        const ctx = await loadFixture(three);
        await openDispute(ctx, 1);
        const deadline = (await ctx.resolver.getDispute(1)).deadline;
        await time.setNextBlockTimestamp(deadline);
        await expectRevert(variant, ctx.resolver.connect(ctx.tenant).reassign(1), ctx.resolver, "ReassignNotAllowed");
        await time.setNextBlockTimestamp(deadline + 1n);
        await expect(ctx.resolver.connect(ctx.tenant).reassign(1)).to.emit(ctx.resolver, "ArbiterAssigned");
      });

      it("rejects deposit 0, claim 0 and claim above deposit", async () => {
        const ctx = await loadFixture(three);
        const r = ctx.registry;
        await expectRevert(variant, r.dispute(1, ctx.landlord.address, ctx.tenant.address, 0, 0), ctx.resolver, "InvalidDeposit");
        await expectRevert(variant, r.dispute(1, ctx.landlord.address, ctx.tenant.address, DEPOSIT, 0), ctx.resolver, "InvalidClaim");
        await expectRevert(variant, r.dispute(1, ctx.landlord.address, ctx.tenant.address, DEPOSIT, DEPOSIT + 1n), ctx.resolver, "InvalidClaim");
      });

      it("rejects a deposit that does not fit uint96", async () => {
        const ctx = await loadFixture(three);
        const big = 2n ** 96n;
        await expectRevert(variant, ctx.registry.dispute(1, ctx.landlord.address, ctx.tenant.address, big, 1n), ctx.resolver, "InvalidDeposit");
      });
    });

    describe("reassignment and arbiter management", () => {
      it("moves a stalled dispute to a different arbiter; the old one can no longer rule", async () => {
        const ctx = await loadFixture(three);
        await openDispute(ctx, 1);
        await time.increase(WINDOW + 1);
        await ctx.resolver.connect(ctx.landlord).reassign(1);
        const d = await ctx.resolver.getDispute(1);
        expect(d.arbiter).to.equal(ctx.a2.address);
        expect(d.deadline).to.be.greaterThan(BigInt(await time.latest()));
        await expectRevert(variant, ctx.resolver.connect(ctx.a1).resolve(1, 0), ctx.resolver, "NotAssignedArbiter");
        await ctx.resolver.connect(ctx.a2).resolve(1, 0);
      });

      it("lets the assigned arbiter still rule after the deadline if nobody reassigned", async () => {
        const ctx = await loadFixture(three);
        await openDispute(ctx, 1);
        await time.increase(WINDOW * 5);
        await ctx.resolver.connect(ctx.a1).resolve(1, 0);
      });

      it("allows immediate reassignment when the assigned arbiter is removed", async () => {
        const ctx = await loadFixture(three);
        await openDispute(ctx, 1);
        await ctx.resolver.removeArbiter(ctx.a1.address);
        await expectRevert(variant, ctx.resolver.connect(ctx.a1).resolve(1, 0), ctx.resolver, "NotAssignedArbiter");
        await ctx.resolver.connect(ctx.tenant).reassign(1);
        expect((await ctx.resolver.getDispute(1)).arbiter).to.not.equal(ctx.a1.address);
      });

      it("leaves a dispute unassigned when no arbiter exists, then recovers", async () => {
        const ctx = await loadFixture(fixtures[variant].none);
        await expect(openDispute(ctx, 1)).to.emit(ctx.resolver, "DisputeUnassigned");
        expect((await ctx.resolver.getDispute(1)).arbiter).to.equal(ethers.ZeroAddress);
        await ctx.resolver.registerArbiter(ctx.a1.address);
        await ctx.resolver.reassign(1);
        expect((await ctx.resolver.getDispute(1)).arbiter).to.equal(ctx.a1.address);
      });

      it("keeps the only arbiter and refreshes its deadline when no alternative exists", async () => {
        const ctx = await loadFixture(fixtures[variant].one);
        await openDispute(ctx, 1);
        const before = (await ctx.resolver.getDispute(1)).deadline;
        await time.increase(WINDOW + 1);
        await ctx.resolver.connect(ctx.tenant).reassign(1);
        const d = await ctx.resolver.getDispute(1);
        expect(d.arbiter).to.equal(ctx.a1.address);
        expect(d.deadline).to.be.greaterThan(before);
      });

      it("removes an arbiter from the rotation (swap and pop)", async () => {
        const ctx = await loadFixture(three);
        await expect(ctx.resolver.removeArbiter(ctx.a1.address)).to.emit(ctx.resolver, "ArbiterRemoved");
        const list = [...(await ctx.resolver.getArbiters())];
        expect(list).to.have.members([ctx.a2.address, ctx.a3.address]);
        expect(await ctx.resolver.hasRole(await ctx.resolver.ARBITER_ROLE(), ctx.a1.address)).to.equal(false);
        await expectRevert(variant, ctx.resolver.removeArbiter(ctx.a1.address), ctx.resolver, "NotArbiter");
      });

      it("an arbiter renouncing the role is taken off the list", async () => {
        const ctx = await loadFixture(three);
        const role = await ctx.resolver.ARBITER_ROLE();
        await ctx.resolver.connect(ctx.a2).renounceRole(role, ctx.a2.address);
        expect([...(await ctx.resolver.getArbiters())]).to.not.include(ctx.a2.address);
        await expectRevert(variant, ctx.resolver.connect(ctx.a3).renounceRole(role, ctx.a2.address), ctx.resolver, "BadConfirmation");
      });

      it("ordinary role management still works for non-arbiter roles", async () => {
        const ctx = await loadFixture(three);
        const adm = await ctx.resolver.ADMIN_ROLE();
        const caller = await ctx.resolver.REGISTRY_CALLER_ROLE();
        await ctx.resolver.grantRole(adm, ctx.outsider.address);
        expect(await ctx.resolver.hasRole(adm, ctx.outsider.address)).to.equal(true);
        await ctx.resolver.revokeRole(adm, ctx.outsider.address);
        expect(await ctx.resolver.hasRole(adm, ctx.outsider.address)).to.equal(false);
        await expectRevert(variant, ctx.resolver.revokeRole(caller, await ctx.registry.getAddress()), ctx.resolver, "UseDedicatedFunction");
        await expectRevert(variant, ctx.resolver.renounceRole(caller, ctx.admin.address), ctx.resolver, "UseDedicatedFunction");
        await ctx.resolver.grantRole(adm, ctx.outsider.address);
        await ctx.resolver.connect(ctx.outsider).renounceRole(adm, ctx.outsider.address);
        expect(await ctx.resolver.hasRole(adm, ctx.outsider.address)).to.equal(false);
      });

      if (variant === "baseline") {
        it("baseline keeps an on-chain ruling history", async () => {
          const ctx = await loadFixture(three);
          await openDispute(ctx, 1);
          await ctx.resolver.connect(ctx.a1).resolve(1, 0);
          expect(await ctx.resolver.rulingCount()).to.equal(1);
        });
      }

      it("rejects duplicate, zero and admin arbiters", async () => {
        const ctx = await loadFixture(three);
        await expectRevert(variant, ctx.resolver.registerArbiter(ctx.a1.address), ctx.resolver, "AlreadyArbiter");
        await expectRevert(variant, ctx.resolver.registerArbiter(ethers.ZeroAddress), ctx.resolver, "ZeroAddress");
        await expectRevert(variant, ctx.resolver.registerArbiter(ctx.admin.address), ctx.resolver, "AdminCannotArbitrate");
      });
    });

    describe("failure cases", () => {
      it("only the registry may open disputes", async () => {
        const ctx = await loadFixture(three);
        await expectRevert(variant,
          ctx.resolver.connect(ctx.outsider).openDispute(1, ctx.landlord.address, ctx.tenant.address, DEPOSIT, DEPOSIT),
          ctx.resolver, "AccessControlUnauthorizedAccount");
      });

      it("a lease can only be disputed once", async () => {
        const ctx = await loadFixture(three);
        await openDispute(ctx, 1);
        await expectRevert(variant, ctx.registry.dispute(1, ctx.landlord.address, ctx.tenant.address, DEPOSIT, 1n), ctx.resolver, "DisputeExists");
      });

      it("rejects zero or identical parties", async () => {
        const ctx = await loadFixture(three);
        await expectRevert(variant, ctx.registry.dispute(1, ethers.ZeroAddress, ctx.tenant.address, DEPOSIT, 1n), ctx.resolver, "InvalidParties");
        await expectRevert(variant, ctx.registry.dispute(1, ctx.tenant.address, ctx.tenant.address, DEPOSIT, 1n), ctx.resolver, "InvalidParties");
      });

      it("cannot resolve twice, or resolve an unknown dispute", async () => {
        const ctx = await loadFixture(three);
        await openDispute(ctx, 1);
        await ctx.resolver.connect(ctx.a1).resolve(1, 0);
        await expectRevert(variant, ctx.resolver.connect(ctx.a1).resolve(1, 0), ctx.resolver, "NotOpen");
        await expectRevert(variant, ctx.resolver.connect(ctx.a1).resolve(99, 0), ctx.resolver, "NotOpen");
        await expectRevert(variant, ctx.resolver.reassign(99), ctx.resolver, "NotOpen");
      });

      it("outsiders cannot reassign", async () => {
        const ctx = await loadFixture(three);
        await openDispute(ctx, 1);
        await time.increase(WINDOW + 1);
        await expectRevert(variant, ctx.resolver.connect(ctx.outsider).reassign(1), ctx.resolver, "NotAuthorized");
      });

      it("non-admins cannot pause, register, remove arbiters or set the registry", async () => {
        const ctx = await loadFixture(three);
        const o = ctx.resolver.connect(ctx.outsider);
        for (const p of [o.pause(), o.registerArbiter(ctx.outsider.address), o.removeArbiter(ctx.a1.address), o.setRegistry(ctx.outsider.address)]) {
          await expectRevert(variant, p, ctx.resolver, "AccessControlUnauthorizedAccount");
        }
      });

      it("pause blocks resolve and reassign; unpause restores them", async () => {
        const ctx = await loadFixture(three);
        await openDispute(ctx, 1);
        await ctx.resolver.pause();
        await expectRevert(variant, ctx.resolver.connect(ctx.a1).resolve(1, 0), ctx.resolver, "EnforcedPause");
        await expectRevert(variant, ctx.resolver.reassign(1), ctx.resolver, "EnforcedPause");
        await ctx.resolver.unpause();
        await ctx.resolver.connect(ctx.a1).resolve(1, 0);
      });

      it("a vault rejection reverts the whole ruling (atomic)", async () => {
        const ctx = await loadFixture(three);
        await openDispute(ctx, 1);
        await ctx.vault.setCaller(await ctx.resolver.getAddress(), false);
        await expect(ctx.resolver.connect(ctx.a1).resolve(1, 0)).to.be.revertedWithCustomError(ctx.vault, "NotCaller");
        expect((await ctx.resolver.getDispute(1)).status).to.equal(OPEN);
      });

      it("constructor rejects a zero vault or zero window", async () => {
        const [admin] = await ethers.getSigners();
        const F = await ethers.getContractFactory(`contracts/${variant}/DisputeResolver.sol:DisputeResolver`);
        await expect(F.deploy(admin.address, ethers.ZeroAddress, WINDOW)).to.be.reverted;
        await expect(F.deploy(admin.address, admin.address, 0)).to.be.reverted;
        await expect(F.deploy(ethers.ZeroAddress, admin.address, WINDOW)).to.be.reverted;
      });
    });
  });
}

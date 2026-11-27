// Security scenarios owned by Touqeer: S4 arbiter collusion, S5 evidence swap,
// S8 compromised admin key. Runs against both baseline and optimized.
import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";
import { VARIANTS, fixtures, openDispute, expectRevert, WINDOW, DEPOSIT } from "./helpers/disputeFixture";

const h = (s: string) => ethers.keccak256(ethers.toUtf8Bytes(s));

for (const variant of VARIANTS) {
  describe(`Dispute security scenarios (${variant})`, () => {
    const three = fixtures[variant].three;

    describe("S4 arbiter collusion", () => {
      it("never assigns the landlord or tenant as arbiter, even when they are registered arbiters", async () => {
        const ctx = await loadFixture(three);
        // a1 is a registered arbiter acting as landlord, a2 as tenant: only a3 is eligible.
        for (let i = 1; i <= 3; i++) {
          await openDispute(ctx, i, { landlord: ctx.a1.address, tenant: ctx.a2.address });
          expect((await ctx.resolver.getDispute(i)).arbiter).to.equal(ctx.a3.address);
        }
      });

      it("reassignment also skips the parties", async () => {
        const ctx = await loadFixture(three);
        await openDispute(ctx, 1, { landlord: ctx.a1.address, tenant: ctx.tenant.address });
        await time.increase(WINDOW + 1);
        for (let k = 0; k < 4; k++) {
          await ctx.resolver.connect(ctx.tenant).reassign(1);
          expect((await ctx.resolver.getDispute(1)).arbiter).to.not.equal(ctx.a1.address);
          await time.increase(WINDOW + 1);
        }
      });

      it("only the assigned arbiter may rule; other arbiters and parties are rejected", async () => {
        const ctx = await loadFixture(three);
        await openDispute(ctx, 1);
        for (const s of [ctx.a2, ctx.a3, ctx.landlord, ctx.tenant, ctx.admin, ctx.outsider]) {
          await expectRevert(variant, ctx.resolver.connect(s).resolve(1, 0), ctx.resolver, "NotAssignedArbiter");
        }
      });

      it("shares always sum exactly to the deposit and the landlord never gets more than claimed", async () => {
        const ctx = await loadFixture(three);
        const claim = ethers.parseEther("0.4");
        await openDispute(ctx, 1, { claim });
        await expectRevert(variant, ctx.resolver.connect(ctx.a1).resolve(1, DEPOSIT), ctx.resolver, "ShareExceedsClaim");
        await ctx.resolver.connect(ctx.a1).resolve(1, claim);
        const total = (await ctx.vault.balanceOf(ctx.landlord.address)) + (await ctx.vault.balanceOf(ctx.tenant.address));
        expect(total).to.equal(DEPOSIT);
      });
    });

    describe("S5 evidence swap", () => {
      it("snapshots the evidence digest when the dispute opens and flags any later change", async () => {
        const ctx = await loadFixture(three);
        const ev: [string, string, string, string] = [h("lease.pdf"), h("move-in"), h("move-out"), h("claim")];
        await ctx.registry.setEvidence(1, ev);
        const expected = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["bytes32", "bytes32", "bytes32", "bytes32"], ev));
        await expect(openDispute(ctx, 1)).to.emit(ctx.resolver, "DisputeOpened")
          .withArgs(1, ctx.landlord.address, ctx.tenant.address, DEPOSIT, (DEPOSIT * 6n) / 10n, expected);
        expect((await ctx.resolver.getDispute(1)).evidenceDigest).to.equal(expected);
        expect(await ctx.resolver.evidenceUnchanged(1)).to.equal(true);

        // Landlord swaps the move-in photos after the dispute started.
        await ctx.registry.setEvidence(1, [ev[0], h("new move-in photos"), ev[2], ev[3]]);
        expect(await ctx.resolver.evidenceUnchanged(1)).to.equal(false);
      });

      it("evidenceUnchanged reverts for a lease with no dispute", async () => {
        const ctx = await loadFixture(three);
        await expectRevert(variant, ctx.resolver.evidenceUnchanged(7), ctx.resolver, "NotOpen");
      });
    });

    describe("S8 compromised admin key", () => {
      it("admin cannot rule, cannot make itself an arbiter, and cannot grant ARBITER_ROLE directly", async () => {
        const ctx = await loadFixture(three);
        await openDispute(ctx, 1);
        const arb = await ctx.resolver.ARBITER_ROLE();
        await expectRevert(variant, ctx.resolver.resolve(1, DEPOSIT), ctx.resolver, "NotAssignedArbiter");
        await expectRevert(variant, ctx.resolver.registerArbiter(ctx.admin.address), ctx.resolver, "AdminCannotArbitrate");
        await expectRevert(variant, ctx.resolver.grantRole(arb, ctx.admin.address), ctx.resolver, "UseDedicatedFunction");
        await expectRevert(variant, ctx.resolver.revokeRole(arb, ctx.a1.address), ctx.resolver, "UseDedicatedFunction");
      });

      it("admin cannot grief openDispute with an unbounded arbiter list", async () => {
        const ctx = await loadFixture(three);
        const max = Number(await ctx.resolver.MAX_ARBITERS());
        for (let i = 3; i < max; i++) await ctx.resolver.registerArbiter(ethers.Wallet.createRandom().address);
        await expectRevert(variant, ctx.resolver.registerArbiter(ethers.Wallet.createRandom().address), ctx.resolver, "TooManyArbiters");
        // Worst case: both parties are arbiters and sit at the front of the rotation.
        const tx = await openDispute(ctx, 1, { landlord: ctx.a1.address, tenant: ctx.a2.address });
        expect((await tx.wait())!.gasUsed).to.be.lessThan(500_000n);
      });

      it("admin cannot promote an arbiter to admin", async () => {
        const ctx = await loadFixture(three);
        const adm = await ctx.resolver.ADMIN_ROLE();
        await expectRevert(variant, ctx.resolver.grantRole(adm, ctx.a1.address), ctx.resolver, "AdminCannotArbitrate");
      });

      it("admin cannot impersonate the registry to open fake disputes or re-point it", async () => {
        const ctx = await loadFixture(three);
        const caller = await ctx.resolver.REGISTRY_CALLER_ROLE();
        await expectRevert(variant, ctx.resolver.grantRole(caller, ctx.admin.address), ctx.resolver, "UseDedicatedFunction");
        await expectRevert(variant,
          ctx.resolver.openDispute(5, ctx.landlord.address, ctx.tenant.address, DEPOSIT, DEPOSIT),
          ctx.resolver, "AccessControlUnauthorizedAccount");
        await expectRevert(variant, ctx.resolver.setRegistry(ctx.admin.address), ctx.resolver, "RegistryAlreadySet");
      });

      it("admin cannot pull a live dispute away from its arbiter before the window ends", async () => {
        const ctx = await loadFixture(three);
        await openDispute(ctx, 1);
        await expectRevert(variant, ctx.resolver.reassign(1), ctx.resolver, "ReassignNotAllowed");
      });

      it("admin has no function that moves funds; pausing does not stop withdrawals", async () => {
        const ctx = await loadFixture(three);
        await openDispute(ctx, 1);
        await ctx.resolver.connect(ctx.a1).resolve(1, 0);
        await ctx.resolver.pause();
        await expect(ctx.vault.connect(ctx.tenant).withdraw()).to.changeEtherBalance(ctx.tenant, DEPOSIT);
        // Every state-changing selector on the resolver that is not role management.
        const fns = ctx.resolver.interface.fragments
          .filter((f: any) => f.type === "function" && !["view", "pure"].includes(f.stateMutability))
          .map((f: any) => f.name);
        expect(fns).to.not.include.members(["withdraw", "settle", "sweep", "emergencyWithdraw"]);
        expect(await ethers.provider.getBalance(await ctx.resolver.getAddress())).to.equal(0);
      });
    });
  });
}

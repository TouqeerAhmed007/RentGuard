// OWNER: Kumail. Project-specific misuse scenarios for LeaseRegistry:
//   S2 inflated or late claim
//   S3 hostage and ghosting (timeouts), including the pause-extension rule
//   plus the registry side of S5 (locked move-in evidence, no writes while Disputed)
// Runs against both variants.
import { expect } from "chai";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";
import {
  VARIANTS, fixtures, expectRevert, proposeAndFund, endedLease, claimedLease,
  Status, Kind, h, CID, DEPOSIT, CLAIM_WINDOW, RESPONSE_WINDOW,
} from "./helpers/registryFixture";

for (const variant of VARIANTS) {
  describe(`LeaseRegistry security scenarios (${variant})`, () => {
    const fx = fixtures[variant];

    describe("S2 inflated or late claim", () => {
      it("landlord cannot claim more than the escrowed deposit", async () => {
        const ctx = await loadFixture(fx);
        const id = await endedLease(ctx);
        await expectRevert(variant, ctx.registry.connect(ctx.landlord).fileClaim(id, DEPOSIT * 2n, h("x"), CID), ctx.registry, "InvalidAmount");
        await expectRevert(variant, ctx.registry.connect(ctx.landlord).fileClaim(id, 0, h("x"), CID), ctx.registry, "InvalidAmount");
      });

      it("landlord cannot claim before the lease ends (while the tenant still lives there)", async () => {
        const ctx = await loadFixture(fx);
        const id = await proposeAndFund(ctx);
        await expectRevert(variant, ctx.registry.connect(ctx.landlord).fileClaim(id, 1n, h("x"), CID), ctx.registry, "WrongState");
      });

      it("landlord cannot claim after the claim window, once the tenant may already have been refunded", async () => {
        const ctx = await loadFixture(fx);
        const id = await endedLease(ctx);
        await time.increase(CLAIM_WINDOW + 1);
        await expectRevert(variant, ctx.registry.connect(ctx.landlord).fileClaim(id, 1n, h("x"), CID), ctx.registry, "WindowClosed");
        await ctx.registry.connect(ctx.tenant).claimTimeoutRefund(id);
        await expectRevert(variant, ctx.registry.connect(ctx.landlord).fileClaim(id, 1n, h("x"), CID), ctx.registry, "WrongState");
      });

      it("landlord cannot file a second claim or raise the amount after filing", async () => {
        const ctx = await loadFixture(fx);
        const id = await claimedLease(ctx, { claim: 1n });
        await expectRevert(variant, ctx.registry.connect(ctx.landlord).fileClaim(id, DEPOSIT, h("x"), CID), ctx.registry, "WrongState");
        expect((await ctx.registry.getLease(id)).claimAmount).to.equal(1n);
      });

      it("a claim needs evidence (a non-empty hash)", async () => {
        const ctx = await loadFixture(fx);
        const id = await endedLease(ctx);
        await expectRevert(variant,
          ctx.registry.connect(ctx.landlord).fileClaim(id, 1n, "0x" + "00".repeat(32), CID), ctx.registry, "InvalidHash");
      });
    });

    describe("S3 hostage and ghosting", () => {
      it("silent landlord: tenant gets a full refund once the claim window passes, not before", async () => {
        const ctx = await loadFixture(fx);
        const id = await endedLease(ctx);
        await expectRevert(variant, ctx.registry.connect(ctx.tenant).claimTimeoutRefund(id), ctx.registry, "WindowOpen");
        const l = await ctx.registry.getLease(id);
        await time.increaseTo(l.claimDeadline + 1n);
        await expect(ctx.registry.connect(ctx.tenant).claimTimeoutRefund(id))
          .to.emit(ctx.registry, "TimeoutRefund").withArgs(id)
          .and.to.emit(ctx.registry, "LeaseClosed").withArgs(id, 0, DEPOSIT);
        expect(await ctx.vault.balanceOf(ctx.tenant.address)).to.equal(DEPOSIT);
      });

      it("silent tenant: the claim stands once the response window passes, not before", async () => {
        const ctx = await loadFixture(fx);
        const claim = (DEPOSIT * 3n) / 10n;
        const id = await claimedLease(ctx, { claim });
        await expectRevert(variant, ctx.registry.connect(ctx.landlord).finalizeClaim(id), ctx.registry, "WindowOpen");
        await time.increase(RESPONSE_WINDOW + 1);
        await expect(ctx.registry.connect(ctx.landlord).finalizeClaim(id))
          .to.emit(ctx.registry, "ClaimAccepted").withArgs(id, true);
        expect(await ctx.vault.balanceOf(ctx.landlord.address)).to.equal(claim);
        expect(await ctx.vault.balanceOf(ctx.tenant.address)).to.equal(DEPOSIT - claim);
        // and the tenant can no longer dispute
        await expectRevert(variant, ctx.registry.connect(ctx.tenant).disputeClaim(id), ctx.registry, "WrongState");
      });

      it("pause during the response window extends it: the tenant can still dispute after unpause", async () => {
        const ctx = await loadFixture(fx);
        const id = await claimedLease(ctx);
        const before = (await ctx.registry.getLease(id)).responseDeadline;

        await time.increase(RESPONSE_WINDOW - 60);           // one minute left
        await ctx.registry.connect(ctx.admin).pause();
        await time.increase(3 * 86400);                       // admin keeps it paused for 3 days
        await ctx.registry.connect(ctx.admin).unpause();

        const after = (await ctx.registry.getLease(id)).responseDeadline;
        expect(after - before).to.be.greaterThanOrEqual(3n * 86400n);
        // Without the extension the claim would auto-accept right now.
        await expectRevert(variant, ctx.registry.connect(ctx.landlord).finalizeClaim(id), ctx.registry, "WindowOpen");
        await ctx.registry.connect(ctx.tenant).disputeClaim(id);
        expect((await ctx.registry.getLease(id)).status).to.equal(Status.Disputed);
      });

      it("pause during the claim window extends it for the landlord too", async () => {
        const ctx = await loadFixture(fx);
        const id = await endedLease(ctx);
        await time.increase(CLAIM_WINDOW - 60);
        await ctx.registry.connect(ctx.admin).pause();
        await time.increase(86400);
        await ctx.registry.connect(ctx.admin).unpause();
        await expectRevert(variant, ctx.registry.connect(ctx.tenant).claimTimeoutRefund(id), ctx.registry, "WindowOpen");
        await ctx.registry.connect(ctx.landlord).fileClaim(id, 1n, h("x"), CID);
      });

      it("timeouts cannot fire while paused", async () => {
        const ctx = await loadFixture(fx);
        const id = await claimedLease(ctx);
        await time.increase(RESPONSE_WINDOW + 1);
        await ctx.registry.connect(ctx.admin).pause();
        await expectRevert(variant, ctx.registry.connect(ctx.landlord).finalizeClaim(id), ctx.registry, "EnforcedPause");
      });
    });

    describe("S5 evidence swap (registry side)", () => {
      it("a confirmed move-in report can never be replaced", async () => {
        const ctx = await loadFixture(fx);
        const id = await proposeAndFund(ctx);
        await ctx.registry.connect(ctx.landlord).submitInspection(id, Kind.MoveIn, h("clean flat"), CID);
        await ctx.registry.connect(ctx.tenant).confirmInspection(id, Kind.MoveIn, h("clean flat"));
        for (const s of [ctx.landlord, ctx.tenant]) {
          await expectRevert(variant, ctx.registry.connect(s).submitInspection(id, Kind.MoveIn, h("doctored"), CID), ctx.registry, "EvidenceLocked");
        }
        expect((await ctx.registry.leaseEvidence(id))[1]).to.equal(h("clean flat"));
      });

      it("confirmation is bound to the exact hash the confirmer saw (no last-second swap)", async () => {
        const ctx = await loadFixture(fx);
        const id = await proposeAndFund(ctx);
        await ctx.registry.connect(ctx.landlord).submitInspection(id, Kind.MoveIn, h("version A"), CID);
        // landlord swaps the file just before the tenant's confirmation lands
        await ctx.registry.connect(ctx.landlord).submitInspection(id, Kind.MoveIn, h("version B"), CID);
        await expectRevert(variant, ctx.registry.connect(ctx.tenant).confirmInspection(id, Kind.MoveIn, h("version A")), ctx.registry, "HashMismatch");
      });

      it("no evidence can be added or confirmed once the claim is disputed", async () => {
        const ctx = await loadFixture(fx);
        const id = await claimedLease(ctx);
        await ctx.registry.connect(ctx.landlord).submitInspection(id, Kind.MoveOut, h("move-out"), CID);
        await ctx.registry.connect(ctx.tenant).disputeClaim(id);
        await expectRevert(variant, ctx.registry.connect(ctx.landlord).submitInspection(id, Kind.MoveOut, h("new"), CID), ctx.registry, "WrongState");
        await expectRevert(variant, ctx.registry.connect(ctx.tenant).confirmInspection(id, Kind.MoveOut, h("move-out")), ctx.registry, "WrongState");
        expect(await ctx.resolver.evidenceUnchanged(id)).to.equal(true);
      });
    });
  });
}

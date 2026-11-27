// OWNER: Kumail. LeaseRegistry lifecycle tests: normal, boundary and failure
// cases, plus negative tests for every unauthorized action. Runs against both
// the baseline and the optimized contract to prove they behave the same.
import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";
import {
  VARIANTS, fixtures, expectRevert, propose, proposeAndFund, endedLease, claimedLease, assignedArbiter,
  Status, Kind, h, CID, DEPOSIT, CLAIM_WINDOW, RESPONSE_WINDOW, LEASE_LENGTH,
} from "./helpers/registryFixture";

for (const variant of VARIANTS) {
  describe(`LeaseRegistry (${variant})`, () => {
    const fx = fixtures[variant];

    // ---------------------------------------------------------------- normal
    describe("normal flows", () => {
      it("W1 proposes a lease, stores the lease-doc hash and emits the CID", async () => {
        const ctx = await loadFixture(fx);
        const now = BigInt(await time.latest());
        const end = now + BigInt(LEASE_LENGTH);
        await expect(ctx.registry.connect(ctx.landlord).proposeLease(ctx.tenant.address, DEPOSIT, now, end, h("lease.pdf"), CID))
          .to.emit(ctx.registry, "LeaseProposed").withArgs(1, ctx.landlord.address, ctx.tenant.address, DEPOSIT, now, end)
          .and.to.emit(ctx.registry, "EvidenceAnchored").withArgs(1, Kind.LeaseDoc, h("lease.pdf"), CID);
        const l = await ctx.registry.getLease(1);
        expect(l.status).to.equal(Status.Proposed);
        expect(l.landlord).to.equal(ctx.landlord.address);
        expect(l.deposit).to.equal(DEPOSIT);
        expect((await ctx.registry.leaseEvidence(1))[0]).to.equal(h("lease.pdf"));
      });

      it("W2 tenant funds the exact deposit; the vault holds it in escrow", async () => {
        const ctx = await loadFixture(fx);
        const id = await propose(ctx);
        const tx = await ctx.registry.connect(ctx.tenant).acceptAndFund(id, { value: DEPOSIT });
        await expect(tx).to.emit(ctx.registry, "LeaseFunded").withArgs(id, ctx.tenant.address, DEPOSIT);
        await expect(tx).to.changeEtherBalance(ctx.vault, DEPOSIT);
        expect(await ctx.vault.escrowOf(id)).to.equal(DEPOSIT);
        expect((await ctx.registry.getLease(id)).status).to.equal(Status.Active);
      });

      it("W3 move-in report: landlord submits, tenant confirms, then it is locked", async () => {
        const ctx = await loadFixture(fx);
        const id = await proposeAndFund(ctx);
        await expect(ctx.registry.connect(ctx.landlord).submitInspection(id, Kind.MoveIn, h("move-in"), CID))
          .to.emit(ctx.registry, "EvidenceAnchored").withArgs(id, Kind.MoveIn, h("move-in"), CID);
        await expect(ctx.registry.connect(ctx.tenant).confirmInspection(id, Kind.MoveIn, h("move-in")))
          .to.emit(ctx.registry, "InspectionConfirmed").withArgs(id, Kind.MoveIn, ctx.tenant.address, h("move-in"));
        const l = await ctx.registry.getLease(id);
        expect(l.moveInLocked).to.equal(true);
        expect(l.moveInByTenant).to.equal(false);
      });

      it("W3 tenant can answer with a counter-report, which the landlord must then confirm", async () => {
        const ctx = await loadFixture(fx);
        const id = await proposeAndFund(ctx);
        await ctx.registry.connect(ctx.landlord).submitInspection(id, Kind.MoveIn, h("landlord version"), CID);
        await ctx.registry.connect(ctx.tenant).submitInspection(id, Kind.MoveIn, h("tenant version"), CID);
        expect((await ctx.registry.getLease(id)).moveInByTenant).to.equal(true);
        await ctx.registry.connect(ctx.landlord).confirmInspection(id, Kind.MoveIn, h("tenant version"));
        expect((await ctx.registry.leaseEvidence(id))[1]).to.equal(h("tenant version"));
      });

      it("Ended is derived from the end date without any transaction", async () => {
        const ctx = await loadFixture(fx);
        const id = await proposeAndFund(ctx);
        const l = await ctx.registry.getLease(id);
        await time.increaseTo(l.end - 1n);
        expect(await ctx.registry.statusOf(id)).to.equal(Status.Active);
        await time.increaseTo(l.end);
        expect(await ctx.registry.statusOf(id)).to.equal(Status.Ended);
      });

      it("W4 landlord releases the full deposit; tenant withdraws it", async () => {
        const ctx = await loadFixture(fx);
        const id = await endedLease(ctx);
        await expect(ctx.registry.connect(ctx.landlord).releaseDeposit(id))
          .to.emit(ctx.registry, "LeaseClosed").withArgs(id, 0, DEPOSIT);
        expect((await ctx.registry.getLease(id)).status).to.equal(Status.Closed);
        expect(await ctx.vault.balanceOf(ctx.tenant.address)).to.equal(DEPOSIT);
        await expect(ctx.vault.connect(ctx.tenant).withdraw()).to.changeEtherBalance(ctx.tenant, DEPOSIT);
      });

      it("W5 + W6 landlord files a claim and the tenant accepts it", async () => {
        const ctx = await loadFixture(fx);
        const id = await endedLease(ctx);
        const claim = ethers.parseEther("0.3");
        const tx = ctx.registry.connect(ctx.landlord).fileClaim(id, claim, h("damage"), CID);
        await expect(tx).to.emit(ctx.registry, "ClaimFiled").and.to.emit(ctx.registry, "EvidenceAnchored").withArgs(id, Kind.Claim, h("damage"), CID);
        expect((await ctx.registry.getLease(id)).status).to.equal(Status.Claimed);
        await expect(ctx.registry.connect(ctx.tenant).acceptClaim(id))
          .to.emit(ctx.registry, "LeaseClosed").withArgs(id, claim, DEPOSIT - claim);
        expect(await ctx.vault.balanceOf(ctx.landlord.address)).to.equal(claim);
        expect(await ctx.vault.balanceOf(ctx.tenant.address)).to.equal(DEPOSIT - claim);
      });

      it("W6 + W7 tenant disputes, the arbiter rules 60/40, the registry closes via markResolved", async () => {
        const ctx = await loadFixture(fx);
        const id = await claimedLease(ctx, { claim: DEPOSIT });
        await expect(ctx.registry.connect(ctx.tenant).disputeClaim(id))
          .to.emit(ctx.registry, "ClaimDisputed").withArgs(id)
          .and.to.emit(ctx.resolver, "DisputeOpened");
        expect((await ctx.registry.getLease(id)).status).to.equal(Status.Disputed);

        const arbiter = await assignedArbiter(ctx, id);
        const share = (DEPOSIT * 6n) / 10n;
        await expect(ctx.resolver.connect(arbiter).resolve(id, share))
          .to.emit(ctx.registry, "LeaseClosed").withArgs(id, share, DEPOSIT - share);
        expect((await ctx.registry.getLease(id)).status).to.equal(Status.Closed);
        expect(await ctx.vault.balanceOf(ctx.landlord.address)).to.equal(share);
        expect(await ctx.vault.balanceOf(ctx.tenant.address)).to.equal(DEPOSIT - share);
      });

      it("the dispute snapshot covers the registry's evidence hashes", async () => {
        const ctx = await loadFixture(fx);
        const id = await proposeAndFund(ctx);
        await ctx.registry.connect(ctx.landlord).submitInspection(id, Kind.MoveIn, h("move-in"), CID);
        await ctx.registry.connect(ctx.tenant).confirmInspection(id, Kind.MoveIn, h("move-in"));
        await time.increaseTo((await ctx.registry.getLease(id)).end);
        await ctx.registry.connect(ctx.landlord).fileClaim(id, DEPOSIT, h("damage"), CID);
        await ctx.registry.connect(ctx.tenant).disputeClaim(id);
        const ev = [h("lease.pdf"), h("move-in"), ethers.ZeroHash, h("damage")];
        const digest = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["bytes32", "bytes32", "bytes32", "bytes32"], ev));
        expect((await ctx.resolver.getDispute(id)).evidenceDigest).to.equal(digest);
        expect(await ctx.resolver.evidenceUnchanged(id)).to.equal(true);
      });

      it("W1 either party may cancel an unfunded proposal", async () => {
        const ctx = await loadFixture(fx);
        const a = await propose(ctx);
        const b = await propose(ctx);
        await expect(ctx.registry.connect(ctx.landlord).cancelProposal(a)).to.emit(ctx.registry, "LeaseCancelled").withArgs(a, ctx.landlord.address);
        await ctx.registry.connect(ctx.tenant).cancelProposal(b);
        expect((await ctx.registry.getLease(a)).status).to.equal(Status.Cancelled);
        expect((await ctx.registry.getLease(b)).status).to.equal(Status.Cancelled);
      });

      it("lease ids are sequential and leases are independent", async () => {
        const ctx = await loadFixture(fx);
        const a = await proposeAndFund(ctx);
        const b = await proposeAndFund(ctx, { deposit: 2n * DEPOSIT });
        expect([a, b]).to.deep.equal([1n, 2n]);
        expect(await ctx.vault.escrowOf(a)).to.equal(DEPOSIT);
        expect(await ctx.vault.escrowOf(b)).to.equal(2n * DEPOSIT);
      });
    });

    // ---------------------------------------------------------------- boundary
    describe("boundaries", () => {
      it("a claim equal to the deposit is allowed; deposit + 1 wei is rejected", async () => {
        const ctx = await loadFixture(fx);
        const a = await endedLease(ctx);
        await expectRevert(variant, ctx.registry.connect(ctx.landlord).fileClaim(a, DEPOSIT + 1n, h("x"), CID), ctx.registry, "InvalidAmount");
        await ctx.registry.connect(ctx.landlord).fileClaim(a, DEPOSIT, h("x"), CID);
        expect((await ctx.registry.getLease(a)).claimAmount).to.equal(DEPOSIT);
      });

      it("a claim at exactly the deadline second is accepted; one second later is rejected", async () => {
        const ctx = await loadFixture(fx);
        const a = await proposeAndFund(ctx);
        const b = await proposeAndFund(ctx);
        const la = await ctx.registry.getLease(a);
        const lb = await ctx.registry.getLease(b);
        expect(la.claimDeadline).to.equal(la.end + BigInt(CLAIM_WINDOW));

        await time.increaseTo(la.claimDeadline - 1n);           // lease is Ended, one second left
        await time.setNextBlockTimestamp(la.claimDeadline);     // the claim lands on the last allowed second
        await ctx.registry.connect(ctx.landlord).fileClaim(a, 1n, h("x"), CID);
        await time.increaseTo(lb.claimDeadline + 1n);
        await expectRevert(variant, ctx.registry.connect(ctx.landlord).fileClaim(b, 1n, h("x"), CID), ctx.registry, "WindowClosed");
      });

      it("dispute at exactly the response deadline is accepted; one second later is rejected", async () => {
        const ctx = await loadFixture(fx);
        const a = await claimedLease(ctx);
        const deadline = (await ctx.registry.getLease(a)).responseDeadline;
        expect(deadline).to.equal(BigInt(await time.latest()) + BigInt(RESPONSE_WINDOW));
        await time.setNextBlockTimestamp(deadline);
        await ctx.registry.connect(ctx.tenant).disputeClaim(a);

        const b = await claimedLease(ctx);
        const db = (await ctx.registry.getLease(b)).responseDeadline;
        await time.increaseTo(db + 1n);
        await expectRevert(variant, ctx.registry.connect(ctx.tenant).disputeClaim(b), ctx.registry, "WindowClosed");
      });

      it("works with a 1 wei deposit", async () => {
        const ctx = await loadFixture(fx);
        const id = await endedLease(ctx, { deposit: 1n });
        await ctx.registry.connect(ctx.landlord).fileClaim(id, 1n, h("x"), CID);
        await ctx.registry.connect(ctx.tenant).acceptClaim(id);
        expect(await ctx.vault.balanceOf(ctx.landlord.address)).to.equal(1n);
      });

      it("accepts the largest uint96 deposit and rejects one wei more", async () => {
        const ctx = await loadFixture(fx);
        const now = BigInt(await time.latest());
        const max = 2n ** 96n - 1n;
        await ctx.registry.connect(ctx.landlord).proposeLease(ctx.tenant.address, max, now, now + 100n, h("l"), CID);
        await expectRevert(variant,
          ctx.registry.connect(ctx.landlord).proposeLease(ctx.tenant.address, max + 1n, now, now + 100n, h("l"), CID),
          ctx.registry, "InvalidAmount");
      });

      it("funding is refused once the end date has passed", async () => {
        const ctx = await loadFixture(fx);
        const id = await propose(ctx, { length: 100 });
        await time.increase(100);
        await expectRevert(variant, ctx.registry.connect(ctx.tenant).acceptAndFund(id, { value: DEPOSIT }), ctx.registry, "WindowClosed");
      });
    });

    // ---------------------------------------------------------------- failure
    describe("input and state validation", () => {
      it("rejects bad proposals", async () => {
        const ctx = await loadFixture(fx);
        const now = BigInt(await time.latest());
        const r = ctx.registry.connect(ctx.landlord);
        await expectRevert(variant, r.proposeLease(ethers.ZeroAddress, DEPOSIT, now, now + 100n, h("l"), CID), ctx.registry, "InvalidTenant");
        await expectRevert(variant, r.proposeLease(ctx.landlord.address, DEPOSIT, now, now + 100n, h("l"), CID), ctx.registry, "InvalidTenant");
        await expectRevert(variant, r.proposeLease(ctx.tenant.address, 0, now, now + 100n, h("l"), CID), ctx.registry, "InvalidAmount");
        await expectRevert(variant, r.proposeLease(ctx.tenant.address, DEPOSIT, now, now, h("l"), CID), ctx.registry, "InvalidDates");
        await expectRevert(variant, r.proposeLease(ctx.tenant.address, DEPOSIT, now - 200n, now - 100n, h("l"), CID), ctx.registry, "InvalidDates");
        await expectRevert(variant, r.proposeLease(ctx.tenant.address, DEPOSIT, now, now + 100n, ethers.ZeroHash, CID), ctx.registry, "InvalidHash");
      });

      it("rejects the wrong msg.value", async () => {
        const ctx = await loadFixture(fx);
        const id = await propose(ctx);
        await expectRevert(variant, ctx.registry.connect(ctx.tenant).acceptAndFund(id, { value: DEPOSIT - 1n }), ctx.registry, "WrongDeposit");
        await expectRevert(variant, ctx.registry.connect(ctx.tenant).acceptAndFund(id, { value: DEPOSIT + 1n }), ctx.registry, "WrongDeposit");
      });

      it("rejects out-of-order calls (wrong state)", async () => {
        const ctx = await loadFixture(fx);
        const id = await propose(ctx);
        const L = ctx.registry.connect(ctx.landlord);
        const T = ctx.registry.connect(ctx.tenant);
        await expectRevert(variant, L.fileClaim(id, 1n, h("x"), CID), ctx.registry, "WrongState");    // not funded
        await expectRevert(variant, L.releaseDeposit(id), ctx.registry, "WrongState");
        await T.acceptAndFund(id, { value: DEPOSIT });
        await expectRevert(variant, T.acceptAndFund(id, { value: DEPOSIT }), ctx.registry, "WrongState"); // double fund
        await expectRevert(variant, L.cancelProposal(id), ctx.registry, "WrongState");                    // already funded
        await expectRevert(variant, L.fileClaim(id, 1n, h("x"), CID), ctx.registry, "WrongState");        // lease not over
        await expectRevert(variant, T.disputeClaim(id), ctx.registry, "WrongState");                      // no claim
        await expectRevert(variant, ctx.registry.connect(ctx.tenant).acceptAndFund(99, { value: DEPOSIT }), ctx.registry, "WrongState"); // unknown id
      });

      it("S6 double release: a closed lease cannot be settled again", async () => {
        const ctx = await loadFixture(fx);
        const id = await endedLease(ctx);
        await ctx.registry.connect(ctx.landlord).releaseDeposit(id);
        await expectRevert(variant, ctx.registry.connect(ctx.landlord).releaseDeposit(id), ctx.registry, "WrongState");
        await expectRevert(variant, ctx.registry.connect(ctx.landlord).fileClaim(id, 1n, h("x"), CID), ctx.registry, "WrongState");
        await expectRevert(variant, ctx.registry.connect(ctx.tenant).claimTimeoutRefund(id), ctx.registry, "WrongState");
      });

      it("rejects invalid inspection input", async () => {
        const ctx = await loadFixture(fx);
        const id = await proposeAndFund(ctx);
        const L = ctx.registry.connect(ctx.landlord);
        await expectRevert(variant, L.submitInspection(id, Kind.LeaseDoc, h("x"), CID), ctx.registry, "InvalidKind");
        await expectRevert(variant, L.submitInspection(id, Kind.Claim, h("x"), CID), ctx.registry, "InvalidKind");
        await expectRevert(variant, L.submitInspection(id, Kind.MoveIn, ethers.ZeroHash, CID), ctx.registry, "InvalidHash");
        await expectRevert(variant, ctx.registry.connect(ctx.tenant).confirmInspection(id, Kind.MoveIn, h("x")), ctx.registry, "InvalidHash"); // nothing to confirm
        await L.submitInspection(id, Kind.MoveIn, h("move-in"), CID);
        await expectRevert(variant, L.confirmInspection(id, Kind.MoveIn, h("move-in")), ctx.registry, "CannotConfirmOwnReport");
      });

      it("move-in reports are only accepted during the lease", async () => {
        const ctx = await loadFixture(fx);
        const id = await endedLease(ctx);
        await expectRevert(variant, ctx.registry.connect(ctx.landlord).submitInspection(id, Kind.MoveIn, h("late"), CID), ctx.registry, "WrongState");
        // the move-out report is fine after the end date
        await ctx.registry.connect(ctx.tenant).submitInspection(id, Kind.MoveOut, h("move-out"), CID);
        await ctx.registry.connect(ctx.landlord).confirmInspection(id, Kind.MoveOut, h("move-out"));
        expect((await ctx.registry.getLease(id)).moveOutLocked).to.equal(true);
      });

      it("markResolved only accepts the resolver and only for a disputed lease", async () => {
        const ctx = await loadFixture(fx);
        const id = await claimedLease(ctx);
        for (const s of [ctx.admin, ctx.landlord, ctx.tenant, ctx.a1, ctx.outsider]) {
          await expectRevert(variant, ctx.registry.connect(s).markResolved(id, 0, DEPOSIT), ctx.registry, "NotResolver");
        }
      });
    });

    // ---------------------------------------------------------------- negative (unauthorized)
    describe("unauthorized actions", () => {
      it("only the named tenant can fund", async () => {
        const ctx = await loadFixture(fx);
        const id = await propose(ctx);
        for (const s of [ctx.landlord, ctx.outsider, ctx.admin]) {
          await expectRevert(variant, ctx.registry.connect(s).acceptAndFund(id, { value: DEPOSIT }), ctx.registry, "NotTenant");
        }
      });

      it("outsiders cannot cancel, inspect or confirm", async () => {
        const ctx = await loadFixture(fx);
        const p = await propose(ctx);
        await expectRevert(variant, ctx.registry.connect(ctx.outsider).cancelProposal(p), ctx.registry, "NotParty");
        const id = await proposeAndFund(ctx);
        await expectRevert(variant, ctx.registry.connect(ctx.outsider).submitInspection(id, Kind.MoveIn, h("x"), CID), ctx.registry, "NotParty");
        await ctx.registry.connect(ctx.landlord).submitInspection(id, Kind.MoveIn, h("move-in"), CID);
        await expectRevert(variant, ctx.registry.connect(ctx.outsider).confirmInspection(id, Kind.MoveIn, h("move-in")), ctx.registry, "NotParty");
      });

      it("only the landlord can release or file a claim (a tenant claim fails)", async () => {
        const ctx = await loadFixture(fx);
        const id = await endedLease(ctx);
        for (const s of [ctx.tenant, ctx.outsider, ctx.admin]) {
          await expectRevert(variant, ctx.registry.connect(s).releaseDeposit(id), ctx.registry, "NotLandlord");
          await expectRevert(variant, ctx.registry.connect(s).fileClaim(id, 1n, h("x"), CID), ctx.registry, "NotLandlord");
        }
      });

      it("only the tenant can accept or dispute a claim", async () => {
        const ctx = await loadFixture(fx);
        const id = await claimedLease(ctx);
        for (const s of [ctx.landlord, ctx.outsider, ctx.admin]) {
          await expectRevert(variant, ctx.registry.connect(s).acceptClaim(id), ctx.registry, "NotTenant");
          await expectRevert(variant, ctx.registry.connect(s).disputeClaim(id), ctx.registry, "NotTenant");
        }
      });

      it("outsiders cannot trigger timeouts", async () => {
        const ctx = await loadFixture(fx);
        const a = await endedLease(ctx);
        await time.increase(CLAIM_WINDOW + 1);
        await expectRevert(variant, ctx.registry.connect(ctx.outsider).claimTimeoutRefund(a), ctx.registry, "NotParty");
        const b = await claimedLease(ctx);
        await time.increase(RESPONSE_WINDOW + 1);
        await expectRevert(variant, ctx.registry.connect(ctx.outsider).finalizeClaim(b), ctx.registry, "NotParty");
      });

      it("only the admin can pause or unpause", async () => {
        const ctx = await loadFixture(fx);
        for (const s of [ctx.landlord, ctx.tenant, ctx.a1, ctx.outsider]) {
          await expectRevert(variant, ctx.registry.connect(s).pause(), ctx.registry, "AccessControlUnauthorizedAccount");
        }
        await ctx.registry.connect(ctx.admin).pause();
        await expectRevert(variant, ctx.registry.connect(ctx.landlord).unpause(), ctx.registry, "AccessControlUnauthorizedAccount");
      });

      it("every state-changing user call reverts while paused", async () => {
        const ctx = await loadFixture(fx);
        const p = await propose(ctx);
        const ended = await endedLease(ctx);
        const claimed = await claimedLease(ctx);
        await ctx.registry.connect(ctx.admin).pause();
        const now = BigInt(await time.latest());
        const L = ctx.registry.connect(ctx.landlord);
        const T = ctx.registry.connect(ctx.tenant);
        // Functions, so each call only starts when it is checked.
        const calls = [
          () => L.proposeLease(ctx.tenant.address, DEPOSIT, now, now + 1000n, h("l"), CID),
          () => L.cancelProposal(p),
          () => T.acceptAndFund(p, { value: DEPOSIT }),
          () => T.submitInspection(ended, Kind.MoveOut, h("x"), CID),
          () => T.confirmInspection(ended, Kind.MoveOut, h("x")),
          () => L.releaseDeposit(ended),
          () => L.fileClaim(ended, 1n, h("x"), CID),
          () => T.claimTimeoutRefund(ended),
          () => T.acceptClaim(claimed),
          () => T.disputeClaim(claimed),
          () => L.finalizeClaim(claimed),
        ];
        for (const c of calls) await expectRevert(variant, c(), ctx.registry, "EnforcedPause");
        await ctx.registry.connect(ctx.admin).unpause();
        await L.releaseDeposit(ended); // works again
      });
    });
  });
}

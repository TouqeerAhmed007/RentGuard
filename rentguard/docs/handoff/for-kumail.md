# For Kumail: what LeaseRegistry and RentGuardRoles need from my side

**RentGuardRoles** (`contracts/shared/RentGuardRoles.sol`) is a draft I wrote so my contract compiles. Please take it over. Keep the three role constants, `onlyAdmin`, `pause()`/`unpause()` and the `constructor(address admin)` signature. If you change any of them, tell me.

**Interface to implement** (`contracts/shared/interfaces/ILeaseRegistry.sol`):

1. `markResolved(leaseId, landlordShare, tenantShare)`
   * Revert unless `msg.sender == disputeResolver` and the lease is `Disputed`. Then set it to `Closed`.
   * It runs inside the resolver's `resolve()`. `nonReentrant` on it is fine (separate lock per contract), but don't call back into the resolver from here.
2. `leaseEvidence(leaseId)` returns `(leaseDoc, moveIn, moveOut, claimEvidence)` as bytes32. It must be a plain `view` with no `nonReentrant`, because I call it during `openDispute`.
3. `event EvidenceAnchored(uint256 indexed leaseId, uint8 indexed kind, bytes32 hash, string cid)`. Emit it every time a hash is stored, with kind 0 lease doc, 1 move-in, 2 move-out, 3 claim evidence. My arbiter panel and Noor's indexer find CIDs only through this event (O2).

**In `disputeClaim(leaseId)`** (tenant, inside the response window):
```solidity
lease.status = Status.Disputed;                    // effects first
resolver.openDispute(leaseId, lease.landlord, lease.tenant, lease.deposit, lease.claimAmount);
```
`openDispute` reverts on a second dispute for the same lease and on bad amounts, so your validation and mine back each other up.

**S5 (my test, your function).** In `submitInspection`, lock the move-in hash once both parties confirm. After that, any write to it should revert. Also refuse evidence writes while the lease is `Disputed`. Otherwise an honest late upload will trigger my "evidence changed" warning.

**Pause and timeouts.** While the registry is paused, `claimTimeoutRefund` and the claim auto-accept should not fire, or the deadlines should be extended by the paused time. Otherwise an admin pause during the response window lets the claim auto-accept against a tenant who was blocked from disputing.

**Constructor.** `scripts/deploy.ts` assumes `LeaseRegistry(admin, vault, resolver, claimWindow, responseWindow)` and marks it `TODO(Kumail)`. Change it there if yours is different.

**Frontend.** On Lease Detail, render `<DisputeStatusCard leaseId={id} />` when the state is Disputed or Closed. It shows the arbiter and the countdown, and gives the parties the "Request a new arbiter" button. For uploads, use `<EvidenceUpload label="Lease PDF" encrypt onUploaded={({cid, hash}) => ...} />` and pass `hash` to `proposeLease`, `submitInspection` and `fileClaim`. Emit `cid` in `EvidenceAnchored`.

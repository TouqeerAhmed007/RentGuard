# 3. Lease lifecycle (state machine)

*Author: Kumail*

```mermaid
stateDiagram-v2
  [*] --> Proposed: proposeLease (landlord)
  Proposed --> Cancelled: cancelProposal (either party)
  Proposed --> Active: acceptAndFund (tenant pays exact deposit)
  Active --> Ended: end date reached (derived, no transaction)
  Ended --> Closed: releaseDeposit (landlord)\nor claimTimeoutRefund after claim window
  Ended --> Claimed: fileClaim (landlord, within claim window)
  Claimed --> Closed: acceptClaim (tenant)\nor finalizeClaim after response window
  Claimed --> Disputed: disputeClaim (tenant, within response window)
  Disputed --> Closed: resolve (arbiter) → markResolved
  Closed --> [*]: parties withdraw from DepositVault
  Cancelled --> [*]
```

`LeaseRegistry.Status` is `None, Proposed, Active, Ended, Claimed, Disputed, Closed, Cancelled`. Every function checks the current state first and reverts with `WrongState(current)` otherwise. That single rule blocks double funding, double release (S6), claims before the lease ends (S2) and any out-of-order call.

## Design decisions

**Ended is derived, not stored.** Nothing on a blockchain runs on its own when a date passes, so there is no transaction that could move a lease from Active to Ended. Instead the registry stores Active and an internal `_status()` returns Ended whenever `block.timestamp >= end`. Every function, the `statusOf()` view and `getLease()` read the status through `_status()`, so the contract, the UI and the tests always agree, with no "someone has to poke the contract" step.

**Windows.** The claim window starts at the lease end; the response window starts when the claim is filed. Both are `immutable` constructor parameters (O5). Production values are 7 and 5 days (arbitration 10 days in `DisputeResolver`); the demo deployment on localhost uses 2, 2 and 3 minutes so the whole flow fits in a live demo. Boundaries are inclusive: a claim at exactly the last second is accepted and one second later is rejected, and the tests check both.

**Pauses can't make anyone miss a deadline.** If the admin pauses the registry during the tenant's response window and unpauses after it would have closed, the landlord could otherwise call `finalizeClaim` immediately and win against a tenant who was blocked from disputing. The registry records the total time it has spent paused (`pausedTime()`), and each lease stores a mark of that total when its current window began (`pauseMark`). Effective deadline = stored deadline + paused time since the mark. Timeout functions are also `whenNotPaused`. This is conservative: a pause during the lease term also extends the claim window slightly, which only ever gives both parties more time.

**Inspections.** Either party may anchor the move-in or move-out report. The submitter is recorded and the **other** party must confirm it with `confirmInspection(leaseId, kind, expectedHash)`; passing the hash prevents the submitter from swapping the file between the moment the other party looked at it and the moment their confirmation lands. Once confirmed, the report is locked for good. Uploading a counter-report replaces the unconfirmed version and hands the confirmation to the other side; every version remains visible through `EvidenceAnchored` events. Move-in reports are only accepted while the lease is Active; no evidence can be written once a claim is Disputed, so the arbiter's snapshot (section 7, S5) holds.

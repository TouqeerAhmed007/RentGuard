# 4. Contract architecture and inheritance

*Author: Kumail. Diagrams: `docs/architecture.md` (Touqeer).*

```mermaid
classDiagram
  direction LR
  class AccessControl
  class Pausable
  class ReentrancyGuard
  class RentGuardRoles {
    <<abstract>>
    ADMIN_ROLE
    ARBITER_ROLE
    REGISTRY_CALLER_ROLE
    pause() / unpause()
    onlyAdmin
  }
  AccessControl <|-- RentGuardRoles
  Pausable <|-- RentGuardRoles
  ReentrancyGuard <|-- RentGuardRoles
  RentGuardRoles <|-- LeaseRegistry
  RentGuardRoles <|-- DepositVault
  RentGuardRoles <|-- DisputeResolver
  ILeaseRegistry <|.. LeaseRegistry
  LeaseRegistry ..> DepositVault : lock / settle
  LeaseRegistry ..> DisputeResolver : openDispute
  DisputeResolver ..> DepositVault : settle
  DisputeResolver ..> LeaseRegistry : leaseEvidence / markResolved
```

## The contracts

| Contract | Responsibility | Owner |
|---|---|---|
| `RentGuardRoles` (abstract) | One definition of the roles, the pause switch and the reentrancy lock, built on audited OpenZeppelin code and inherited by all three contracts | Kumail (first draft by Touqeer) |
| `LeaseRegistry` | Lease records, the lifecycle state machine, deadlines, inspection evidence hashes. The entry point for landlords and tenants. Holds **no** ETH. | Kumail |
| `DepositVault` | Holds all ETH. Per-lease escrow, per-address credits, pull-payment `withdraw()`. Only contracts with `REGISTRY_CALLER_ROLE` may lock or settle. | Noor |
| `DisputeResolver` | Opens disputes, assigns an arbiter round-robin (never a party), enforces the split rules, instructs the vault, calls back into the registry | Touqeer |

## How they interact

1. **Funding.** `LeaseRegistry.acceptAndFund` checks the state, the caller and `msg.value`, marks the lease Active, then forwards the ETH with `vault.lock{value}(leaseId, landlord, tenant)`. The vault records both parties so that `settle` can only ever credit those two addresses, whoever calls it.
2. **Ending without a dispute.** `releaseDeposit`, `acceptClaim`, `claimTimeoutRefund` and `finalizeClaim` all end in `_close`, which sets Closed and then calls `vault.settle(leaseId, toLandlord, toTenant)`. The vault requires the two shares to add up to the escrow.
3. **Dispute.** `disputeClaim` sets Disputed **before** calling `resolver.openDispute(leaseId, landlord, tenant, deposit, claim)`. The resolver reads `registry.leaseEvidence(leaseId)` (a plain view) to snapshot the evidence digest and assigns an arbiter.
4. **Ruling.** The arbiter calls `DisputeResolver.resolve`, which marks the dispute Resolved, calls `vault.settle`, then `registry.markResolved`. The registry accepts that call only from the resolver address fixed in its constructor, only for a Disputed lease, and only if the shares add up to the deposit.

The resolver is set once in the registry's constructor (`immutable`), and the registry is set once in the resolver (`setRegistry` is one-shot). A compromised admin key cannot re-point either link.

## Why inheritance here

Access control and pausing must behave **identically** in all three contracts, and they are the code where a mistake is most dangerous. Writing them once in `RentGuardRoles`, on top of OpenZeppelin's `AccessControl`, `Pausable` and `ReentrancyGuard`, gives one place to review and test, the same role names everywhere (the frontend checks roles with the same constants), and the same `pause()` / `unpause()` entry point for the admin. `LeaseRegistry` extends the inherited behaviour where it needs to: it overrides the internal `_pause()` / `_unpause()` hooks to record paused time for the deadline extension (section 3).

## Why composition (separate contracts) here

- **Money is isolated from business logic.** The vault is small, has a tiny attack surface and only whitelisted contracts may move funds. A bug in the lease state machine cannot directly drain ETH, because the registry never holds any.
- **Arbitration changes independently.** Arbiter assignment, conflict checks and reassignment can evolve without touching lease rules, and each contract's tests stay focused.
- **Clear ownership.** Each team member owns one contract with a written interface (`contracts/shared/interfaces/`), agreed in week 1, which is what let the three slices be built and tested in parallel against mocks.

This is a real separation of responsibilities with cross-contract calls and callbacks, not one contract split across files.

## Reused code

OpenZeppelin Contracts 5.x (`AccessControl`, `Pausable`, `ReentrancyGuard`) are used under the MIT licence. Everything else in `contracts/` is original team work.

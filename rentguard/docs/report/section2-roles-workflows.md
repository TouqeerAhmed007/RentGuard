# 2. Roles and workflows

*Author: Kumail*

## Roles

RentGuard has four roles. Admin and Arbiter are global roles held in `AccessControl` (inherited from `RentGuardRoles`). Landlord and Tenant are **per-lease** roles: any wallet can be a landlord on one lease and a tenant on another, so they are checked against the lease record, not against a global role.

| Role | Who | Can | Cannot |
|---|---|---|---|
| Admin | Deployer (`ADMIN_ROLE`) | Register / remove arbiters, pause / unpause, reassign stalled disputes | Move, release or withdraw any escrowed funds; rule on a dispute; become an arbiter |
| Landlord | Wallet that called `proposeLease` | Propose and cancel, submit / confirm inspections, release the deposit, file a claim, finalize a claim after the tenant's timeout | Take more than the deposit, claim before the lease ends or after the claim window, touch evidence while a dispute is open |
| Tenant | Wallet named in the proposal | Accept and fund, submit / confirm inspections, accept or dispute a claim, take a refund after the landlord's timeout | Fund a lease they are not named in, dispute after the response window |
| Arbiter | Wallet with `ARBITER_ROLE` | Rule on a dispute assigned to them, splitting the deposit | Rule on a lease they are a party to, rule on someone else's dispute, award the landlord more than the claim |

## Workflows

The brief asks for at least three meaningful workflows. RentGuard has nine, each mapped to a contract function and a state change (see the state machine in section 3).

| No. | Workflow | Actor | Function | State change |
|---|---|---|---|---|
| W1 | Propose a lease with the hash of the encrypted lease PDF; or cancel before funding | Landlord (cancel: either) | `proposeLease`, `cancelProposal` | none → Proposed → Cancelled |
| W2 | Accept and pay the exact deposit into escrow | Tenant | `acceptAndFund` | Proposed → Active |
| W3 | Move-in / move-out inspection: one party anchors the report, the other confirms the exact hash, after which it is locked; or uploads a counter-report | Both | `submitInspection`, `confirmInspection` | Active (evidence added / locked) |
| W4 | Release the full deposit after the lease ends | Landlord | `releaseDeposit` | Ended → Closed |
| W5 | File a damage claim (≤ deposit) with evidence inside the claim window | Landlord | `fileClaim` | Ended → Claimed |
| W6 | Accept the claim, or dispute it inside the response window | Tenant | `acceptClaim`, `disputeClaim` | Claimed → Closed / Disputed |
| W7 | Rule on the dispute with a split (shares sum to the deposit) | Arbiter | `DisputeResolver.resolve` → `LeaseRegistry.markResolved` | Disputed → Closed |
| W8 | Timeouts: refund if the landlord is silent; claim stands if the tenant is silent | Either party | `claimTimeoutRefund`, `finalizeClaim` | Ended / Claimed → Closed |
| W9 | Withdraw credited balance (pull payment); emergency pause | Any / Admin | `DepositVault.withdraw`, `pause` | balance → 0 / paused |

Every path that ends a lease goes through one internal function, `_close`, which marks the lease Closed **before** a single call to `DepositVault.settle`. The vault only credits balances; parties withdraw separately (W9). No ETH is pushed to anyone during a lifecycle call.

## Why the complexity is relevant, not artificial

Each workflow answers a real way deposits go wrong: W3 is the "photos were taken later" argument, W5/W6 are the "you damaged it" / "no I didn't" argument, W7 resolves it without court, and W8 stops either side from winning by simply going silent. Remove any one of them and a common real-world failure comes back.

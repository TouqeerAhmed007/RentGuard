<div class="title-page">

# RentGuard: Rental Security Deposit Escrow DApp

**Blockchain Empowerment Project, Fall 2026**

**Team:** Kumail, Noor, Touqeer

**Date:** 27 November 2026

</div>

<div class="page-break"></div>

## Table of contents

- [1. Problem and blockchain justification](#1-problem-and-blockchain-justification)
    - [1.1 The problem](#11-the-problem)
    - [1.2 Why a blockchain fits this problem](#12-why-a-blockchain-fits-this-problem)
    - [1.3 What stays off-chain](#13-what-stays-off-chain)
- [2. Roles and workflows](#2-roles-and-workflows)
    - [2.1 Roles](#21-roles)
    - [2.2 Workflows](#22-workflows)
    - [2.3 Why the complexity is relevant, not artificial](#23-why-the-complexity-is-relevant-not-artificial)
- [3. Lease lifecycle (state machine)](#3-lease-lifecycle-state-machine)
    - [3.1 Design decisions](#31-design-decisions)
- [4. Contract architecture and inheritance](#4-contract-architecture-and-inheritance)
    - [4.1 The contracts](#41-the-contracts)
    - [4.2 How they interact](#42-how-they-interact)
    - [4.3 Why inheritance here](#43-why-inheritance-here)
    - [4.4 Why composition (separate contracts) here](#44-why-composition-separate-contracts-here)
    - [4.5 Reused code](#45-reused-code)
- [5. Hybrid on-chain / off-chain design](#5-hybrid-on-chain--off-chain-design)
- [6. Gas measurement and optimization](#6-gas-measurement-and-optimization)
    - [6.1 Methodology](#61-methodology)
    - [6.2 Optimizations](#62-optimizations)
    - [6.3 Results](#63-results)
    - [6.4 Discussion](#64-discussion)
- [7. Smart-contract security](#7-smart-contract-security)
    - [7.1 Threat model](#71-threat-model)
    - [7.2 Controls applied](#72-controls-applied)
    - [7.3 Attack and misuse scenarios](#73-attack-and-misuse-scenarios)
    - [7.4 Negative tests for unauthorized actions](#74-negative-tests-for-unauthorized-actions)
    - [7.5 Test evidence](#75-test-evidence)
    - [7.6 Known limitations](#76-known-limitations)
    - [7.7 Reused code](#77-reused-code)
- [8. Frontend and integration](#8-frontend-and-integration)
    - [8.1 Screenshots](#81-screenshots)
- [9. Testing, deployment and results](#9-testing-deployment-and-results)
    - [9.1 Automated tests](#91-automated-tests)
    - [9.2 Deployment and reproducibility](#92-deployment-and-reproducibility)
    - [9.3 Demo run screenshots](#93-demo-run-screenshots)
    - [9.4 Limitations of the testing](#94-limitations-of-the-testing)
- [10. Work distribution and justification](#10-work-distribution-and-justification)
    - [10.1 Principle](#101-principle)
    - [10.2 Contribution matrix](#102-contribution-matrix)
    - [10.3 Contribution by deliverable area](#103-contribution-by-deliverable-area)
    - [10.4 Shared work and each member's distinct part](#104-shared-work-and-each-members-distinct-part)
    - [10.5 Third-party code](#105-third-party-code)
- [11. Limitations and future work](#11-limitations-and-future-work)
- [Appendix A. RentGuard architecture (Touqeer)](#appendix-a-rentguard-architecture-touqeer)
    - [A.1 Inheritance and calls](#a1-inheritance-and-calls)
    - [A.2 Components and trust boundaries](#a2-components-and-trust-boundaries)
    - [A.3 Dispute flow](#a3-dispute-flow)
    - [A.4 On-chain / off-chain data map](#a4-on-chain--off-chain-data-map)

<div class="page-break"></div>

## 1. Problem and blockchain justification

*Author: Kumail*

### 1.1 The problem

Security deposits are one of the most common causes of landlord–tenant conflict. The landlord holds the tenant's money for the whole lease, so at move-out the tenant has no leverage. A landlord can withhold the deposit without proof; a tenant can deny damage they caused. Move-in photos are easy to dispute because either side can claim they were taken later or edited. The amounts are usually too small to justify court, so in practice **whoever holds the money wins**.

### 1.2 Why a blockchain fits this problem

| Need | What the chain provides | How RentGuard uses it |
|---|---|---|
| Neutral custody | Code-controlled escrow that neither party can override | The deposit sits in `DepositVault`. It leaves only through rules both parties accepted when the lease was proposed and funded. |
| Evidence nobody can back-date | Immutable data with a block timestamp | The keccak256 hash of the lease PDF, inspection reports and damage evidence is anchored on-chain. A file either matches its hash or it doesn't. |
| Deadlines nobody can stall | Time checks enforced in code | The claim, response and arbitration windows are enforced by the contracts. A silent party loses by timeout (S3) instead of freezing the money. |
| Auditable outcome | Public event log | Every proposal, payment, claim, dispute and ruling is an event. The full history of a lease can be rebuilt by anyone. |

**Why not an ordinary database?** Whoever runs the database (the landlord, an agency or a platform) can edit records or keep the money. The value of RentGuard comes specifically from removing that single trusted party. A conventional escrow service solves custody but reintroduces a middleman who must be trusted with both the money and the evidence.

**Where blockchain does not help, and what we did about it.** The chain cannot judge whether a scratch on the floor is "damage". That judgement stays with a human arbiter (section 7, S4), and the contracts limit what the arbiter can do: the arbiter can only split the escrowed deposit, never award the landlord more than was claimed, and cannot be a party to the lease.

### 1.3 What stays off-chain

| Data | Where | Why |
|---|---|---|
| Names, CNIC, phone numbers, property address | Inside the lease PDF, AES-256-GCM encrypted in the browser, on IPFS | Privacy. The brief forbids sensitive personal data on-chain. |
| Lease PDF, inspection photos, damage evidence | IPFS (only a 32-byte hash on-chain) | Too large and too expensive for contract storage. |
| CIDs (where a file lives) | Only in the `EvidenceAnchored` event | Saves storage (optimization O2, section 6). |
| Dashboards, search, deadline lists | Event indexer (SQLite) | Speed and convenience. Rebuildable from events; never used for money decisions. |

What **is** on-chain is exactly what must be enforced or proven: the deposit, the lease state and its deadlines, the two parties' wallet addresses (needed for authorization), the claim amount, the ruling and the evidence hashes.

<div class="page-break"></div>

## 2. Roles and workflows

*Author: Kumail*

### 2.1 Roles

RentGuard has four roles. Admin and Arbiter are global roles held in `AccessControl` (inherited from `RentGuardRoles`). Landlord and Tenant are **per-lease** roles: any wallet can be a landlord on one lease and a tenant on another, so they are checked against the lease record, not against a global role.

| Role | Who | Can | Cannot |
|---|---|---|---|
| Admin | Deployer (`ADMIN_ROLE`) | Register / remove arbiters, pause / unpause, reassign stalled disputes | Move, release or withdraw any escrowed funds; rule on a dispute; become an arbiter |
| Landlord | Wallet that called `proposeLease` | Propose and cancel, submit / confirm inspections, release the deposit, file a claim, finalize a claim after the tenant's timeout | Take more than the deposit, claim before the lease ends or after the claim window, touch evidence while a dispute is open |
| Tenant | Wallet named in the proposal | Accept and fund, submit / confirm inspections, accept or dispute a claim, take a refund after the landlord's timeout | Fund a lease they are not named in, dispute after the response window |
| Arbiter | Wallet with `ARBITER_ROLE` | Rule on a dispute assigned to them, splitting the deposit | Rule on a lease they are a party to, rule on someone else's dispute, award the landlord more than the claim |

### 2.2 Workflows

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

### 2.3 Why the complexity is relevant, not artificial

Each workflow answers a real way deposits go wrong: W3 is the "photos were taken later" argument, W5/W6 are the "you damaged it" / "no I didn't" argument, W7 resolves it without court, and W8 stops either side from winning by simply going silent. Remove any one of them and a common real-world failure comes back.

<div class="page-break"></div>

## 3. Lease lifecycle (state machine)

*Author: Kumail*

![Figure 3.1: Lease lifecycle (state machine)](figures/fig-3-1-lease-lifecycle.png)

*Figure 3.1: Lease lifecycle (state machine)*

`LeaseRegistry.Status` is `None, Proposed, Active, Ended, Claimed, Disputed, Closed, Cancelled`. Every function checks the current state first and reverts with `WrongState(current)` otherwise. That single rule blocks double funding, double release (S6), claims before the lease ends (S2) and any out-of-order call.

### 3.1 Design decisions

**Ended is derived, not stored.** Nothing on a blockchain runs on its own when a date passes, so there is no transaction that could move a lease from Active to Ended. Instead the registry stores Active and an internal `_status()` returns Ended whenever `block.timestamp >= end`. Every function, the `statusOf()` view and `getLease()` read the status through `_status()`, so the contract, the UI and the tests always agree, with no "someone has to poke the contract" step.

**Windows.** The claim window starts at the lease end; the response window starts when the claim is filed. Both are `immutable` constructor parameters (O5). Production values are 7 and 5 days (arbitration 10 days in `DisputeResolver`); the demo deployment on localhost uses 2, 2 and 3 minutes so the whole flow fits in a live demo. Boundaries are inclusive: a claim at exactly the last second is accepted and one second later is rejected, and the tests check both.

**Pauses can't make anyone miss a deadline.** If the admin pauses the registry during the tenant's response window and unpauses after it would have closed, the landlord could otherwise call `finalizeClaim` immediately and win against a tenant who was blocked from disputing. The registry records the total time it has spent paused (`pausedTime()`), and each lease stores a mark of that total when its current window began (`pauseMark`). Effective deadline = stored deadline + paused time since the mark. Timeout functions are also `whenNotPaused`. This is conservative: a pause during the lease term also extends the claim window slightly, which only ever gives both parties more time.

**Inspections.** Either party may anchor the move-in or move-out report. The submitter is recorded and the **other** party must confirm it with `confirmInspection(leaseId, kind, expectedHash)`; passing the hash prevents the submitter from swapping the file between the moment the other party looked at it and the moment their confirmation lands. Once confirmed, the report is locked for good. Uploading a counter-report replaces the unconfirmed version and hands the confirmation to the other side; every version remains visible through `EvidenceAnchored` events. Move-in reports are only accepted while the lease is Active; no evidence can be written once a claim is Disputed, so the arbiter's snapshot (section 7, S5) holds.

<div class="page-break"></div>

## 4. Contract architecture and inheritance

*Author: Kumail. Diagrams: `docs/architecture.md` (Touqeer).*

![Figure 4.1: Contract inheritance and calls](figures/fig-4-1-contract-inheritance.png)

*Figure 4.1: Contract inheritance and calls*

### 4.1 The contracts

| Contract | Responsibility | Owner |
|---|---|---|
| `RentGuardRoles` (abstract) | One definition of the roles, the pause switch and the reentrancy lock, built on audited OpenZeppelin code and inherited by all three contracts | Kumail (first draft by Touqeer) |
| `LeaseRegistry` | Lease records, the lifecycle state machine, deadlines, inspection evidence hashes. The entry point for landlords and tenants. Holds **no** ETH. | Kumail |
| `DepositVault` | Holds all ETH. Per-lease escrow, per-address credits, pull-payment `withdraw()`. Only contracts with `REGISTRY_CALLER_ROLE` may lock or settle. | Noor |
| `DisputeResolver` | Opens disputes, assigns an arbiter round-robin (never a party), enforces the split rules, instructs the vault, calls back into the registry | Touqeer |

### 4.2 How they interact

1. **Funding.** `LeaseRegistry.acceptAndFund` checks the state, the caller and `msg.value`, marks the lease Active, then forwards the ETH with `vault.lock{value}(leaseId, landlord, tenant)`. The vault records both parties so that `settle` can only ever credit those two addresses, whoever calls it.
2. **Ending without a dispute.** `releaseDeposit`, `acceptClaim`, `claimTimeoutRefund` and `finalizeClaim` all end in `_close`, which sets Closed and then calls `vault.settle(leaseId, toLandlord, toTenant)`. The vault requires the two shares to add up to the escrow.
3. **Dispute.** `disputeClaim` sets Disputed **before** calling `resolver.openDispute(leaseId, landlord, tenant, deposit, claim)`. The resolver reads `registry.leaseEvidence(leaseId)` (a plain view) to snapshot the evidence digest and assigns an arbiter.
4. **Ruling.** The arbiter calls `DisputeResolver.resolve`, which marks the dispute Resolved, calls `vault.settle`, then `registry.markResolved`. The registry accepts that call only from the resolver address fixed in its constructor, only for a Disputed lease, and only if the shares add up to the deposit.

The resolver is set once in the registry's constructor (`immutable`), and the registry is set once in the resolver (`setRegistry` is one-shot). A compromised admin key cannot re-point either link.

### 4.3 Why inheritance here

Access control and pausing must behave **identically** in all three contracts, and they are the code where a mistake is most dangerous. Writing them once in `RentGuardRoles`, on top of OpenZeppelin's `AccessControl`, `Pausable` and `ReentrancyGuard`, gives one place to review and test, the same role names everywhere (the frontend checks roles with the same constants), and the same `pause()` / `unpause()` entry point for the admin. `LeaseRegistry` extends the inherited behaviour where it needs to: it overrides the internal `_pause()` / `_unpause()` hooks to record paused time for the deadline extension (section 3).

### 4.4 Why composition (separate contracts) here

- **Money is isolated from business logic.** The vault is small, has a tiny attack surface and only whitelisted contracts may move funds. A bug in the lease state machine cannot directly drain ETH, because the registry never holds any.
- **Arbitration changes independently.** Arbiter assignment, conflict checks and reassignment can evolve without touching lease rules, and each contract's tests stay focused.
- **Clear ownership.** Each team member owns one contract with a written interface (`contracts/shared/interfaces/`), agreed in week 1, which is what let the three slices be built and tested in parallel against mocks.

This is a real separation of responsibilities with cross-contract calls and callbacks, not one contract split across files.

### 4.5 Reused code

OpenZeppelin Contracts 5.x (`AccessControl`, `Pausable`, `ReentrancyGuard`) are used under the MIT licence. Everything else in `contracts/` is original team work.

<div class="page-break"></div>

## 5. Hybrid on-chain / off-chain design

RentGuard keeps on-chain only what has to be enforced or proven: the deposit, the lease state and its deadlines, the parties' addresses, the claim and the ruling, and a 32-byte keccak256 hash of every document. Everything large or personal lives off-chain, in two real components.

**IPFS.** The lease PDF, inspection photos and damage evidence go to a local Kubo node, with Pinata as a backup pin. The browser computes the keccak256 of the exact bytes it uploads, and that hash goes to the contract. We never take the hash from the IPFS node. The CID is emitted in an `EvidenceAnchored` event instead of being stored, which is optimization O2. When anyone opens a file later, the frontend downloads it, hashes it again and shows **Verified** or **Tampered**. A CID from an event is only trusted if that event's hash equals the current on-chain hash, and CIDs are checked against a strict format before they go into a gateway URL.

The lease PDF holds names, CNIC numbers and the property address, so it is encrypted in the browser with AES-256-GCM before upload. The key is shared between landlord and tenant off-chain. We hash the ciphertext, so anyone can check integrity without being able to read the file.

**Event indexer.** A Node.js listener stores events in SQLite and serves "my leases", deadlines and dispute lists over REST. Every row can be rebuilt by replaying events from the deployment block, and the dispute handler is tested by replaying the same events twice. The indexer is never used for authorization or for any decision about money. If it is down, the frontend reads the contracts directly.

**Failure handling.**

| Failure | Handling |
|---|---|
| IPFS file unavailable | Two gateways tried in order. If both fail the UI shows *Unavailable*, not *Tampered*, and a party can upload their original copy to prove it matches the on-chain hash. |
| Evidence file swapped | Hash mismatch shows a red *Tampered* badge. |
| Evidence hash changed on-chain during a dispute | DisputeResolver saves a digest of all four evidence hashes when the dispute opens. `evidenceUnchanged()` returns false afterwards, and the arbiter panel shows a warning. |
| Indexer down or wrong | Direct contract reads. Money paths never touch it. |
| Huge or hostile file | Downloads stop at 25 MB, with a timeout per gateway. |

**Trade-offs.** Storing CIDs only in events makes the indexer or a log query necessary to locate a file. Hashing the ciphertext means a party who loses the key can still prove which file existed but can't read it. The arbiter is a trusted human: the system limits what an arbiter can do but can't judge evidence quality.

<div class="page-break"></div>

## 6. Gas measurement and optimization

*Author: Kumail (methodology, LeaseRegistry rows, compiled sheet). DisputeResolver rows: Touqeer. DepositVault rows: Noor.*

### 6.1 Methodology

Savings are only claimed from comparable executions.

- **Two versions of each contract.** `contracts/baseline/` is a deliberately straightforward version; `contracts/optimized/` applies the optimizations. Both have the same external interface and events, and the **same test suites run against both** (`for (const variant of VARIANTS)` in every test file), which proves the behaviour is identical.
- **Same conditions.** solc 0.8.24, optimizer enabled with 200 runs, EVM `cancun`, Hardhat network, identical scripted inputs. Each version starts from a fresh deployment and runs the same sequence of transactions.
- **Isolation.** Both registry versions call the same optimized `DisputeResolver` and the same vault, so a difference in the registry rows comes from the registry alone. The DepositVault rows (`test/gas.vault.test.ts`) measure the vault on its own, with a test account holding `REGISTRY_CALLER_ROLE` as the caller; in every run both parties withdraw, so each run starts from the same storage state.
- **Measurement.** `receipt.gasUsed` of each transaction, averaged over 10 runs (`test/gas.registry.test.ts`, `test/gas.dispute.test.ts`), cross-checked with `REPORT_GAS=true npx hardhat test` (hardhat-gas-reporter). The tests write `docs/gas/*-gas.json`; `scripts/gas-sheet.ts` builds the sheet (`docs/gas/gas-sheet.md` / `.csv`) from those files, so no number is typed by hand.
- **% change** = (optimized − baseline) / baseline × 100.

### 6.2 Optimizations

| No. | Optimization | Baseline | Optimized | Why it saves gas | Trade-off |
|---|---|---|---|---|---|
| O1 | Struct packing | Every lease field `uint256`, status `uint256`, separate bools: 10 slots + hashes | `uint96` amounts next to the two addresses, `uint40` timestamps, `uint8` status and a `uint8` bit-flag field: 3 slots + hashes | A fresh storage slot costs 22,100 gas to write; packing cuts the number of slots touched by every write | Narrower types need overflow reasoning: `uint96` still holds ~79 billion ETH and `uint40` timestamps last beyond the year 36,000; both are checked on input. Bit flags are less readable than named bools. |
| O2 | `bytes32` hash on-chain, CID only in an event | CID string stored in storage next to the hash (a 59-character CIDv1 takes 3 slots) | Only the 32-byte hash is stored; the CID is emitted in `EvidenceAnchored` | Event data costs ~8 gas/byte vs ~20,000 gas per new storage slot | Contracts can't read CIDs; the UI/indexer must find them in logs. The UI only trusts a CID whose event hash equals the current on-chain hash. |
| O3 | Custom errors | `require(cond, "string")` | `if (!cond) revert Err()` | Smaller bytecode and cheaper reverts (no string stored or ABI-encoded) | The frontend has to decode errors from the ABI (`lib/tx.ts` does this for all three contracts). |
| O4 | Events instead of on-chain history | Every action pushes a `HistoryEntry` (lease id, actor, action string, timestamp) into a storage array | Only events; the indexer and the Lease Detail timeline rebuild history from logs | Removes several new storage slots per action | Contracts cannot read history on-chain; the timeline depends on log queries or the indexer. |
| O5 | Immutable windows and cached reads | Windows and contract addresses in storage; lease fields re-read from storage repeatedly via `_leases[id].field` | `immutable` windows/addresses (read from bytecode), a single storage pointer, status read once per call | Each avoided cold `SLOAD` saves 2,100 gas, each warm one 100 | Windows and linked contracts cannot be changed without redeploying (also a security benefit). |

### 6.3 Results

Generated by `scripts/gas-sheet.ts` (also in `docs/gas/gas-sheet.md` / `.csv`). Average `gasUsed` over 10 runs.

| Operation | Contract | Baseline gas | Optimized gas | % change | Optimizations applied | Measured by |
|---|---|---:|---:|---:|---|---|
| `resolve` | DisputeResolver | 216,416 | 94,732 | -56.23% | O3, O4, O5, O1 | Touqeer |
| `openDispute` | DisputeResolver | 262,514 | 170,893 | -34.90% | O1, O3, O5 | Touqeer |
| `proposeLease` | LeaseRegistry | 357,242 | 128,362 | -64.07% | O1, O2, O3 | Kumail |
| `acceptAndFund` | LeaseRegistry | 218,079 | 117,579 | -46.08% | O1, O3, O5 | Kumail |
| `submitInspection` | LeaseRegistry | 225,988 | 60,746 | -73.12% | O1, O2, O4 | Kumail |
| `fileClaim` | LeaseRegistry | 279,820 | 69,030 | -75.33% | O1, O2, O3, O4, O5 | Kumail |
| `disputeClaim` | LeaseRegistry | 268,052 | 163,499 | -39.00% | O1, O3, O4, O5 | Kumail |
| `lock` | DepositVault | 118,360 | 73,970 | -37.50% | O1, O3 | Noor |
| `settle` | DepositVault | 78,906 | 76,375 | -3.21% | O1, O3, O5 | Noor |
| `withdraw` | DepositVault | 105,813 | 32,485 | -69.30% | O3, O4, O5 | Noor |

**Measurement environment.** All rows were measured on the Hardhat network (EVM `cancun`) with the project's compiler settings (solc 0.8.24, optimizer 200 runs, OpenZeppelin 5.6.1) by `test/gas.registry.test.ts`, `test/gas.dispute.test.ts` and `test/gas.vault.test.ts`. Each contract is measured in isolation, so a difference in its rows comes from that contract alone: the LeaseRegistry rows use the real optimized `DisputeResolver` and `MockDepositVault`, the DisputeResolver rows use `MockDepositVault` and `MockLeaseRegistry`, and the DepositVault rows call the vault directly from an account holding `REGISTRY_CALLER_ROLE`. Both versions of each contract were measured under identical conditions, so the percentages are valid comparisons. `proposeLease` can differ by ±1 gas between runs, because its calldata contains block timestamps (zero and non-zero bytes are priced differently) and the 10-run average is rounded down.

The gas tests skip writing results under `npx hardhat coverage`, because coverage instruments the contracts and inflates every number. To regenerate the sheet:

```bash
npx hardhat test test/gas.registry.test.ts test/gas.dispute.test.ts test/gas.vault.test.ts   # rewrites docs/gas/*-gas.json
npx hardhat run scripts/gas-sheet.ts                                                        # rewrites docs/gas/gas-sheet.md and .csv
```

### 6.4 Discussion

The biggest savings come from **not creating storage slots**. `fileClaim` (−75%) and `submitInspection` (−73%) are almost pure storage writes: in the baseline each one stores the CID string (3 new slots for a 59-character CIDv1) and pushes a history entry with an action string (about 4 more slots), all of which O2 and O4 remove, and O1 packs the claim amount, deadline and status into slots the lease already uses. `proposeLease` (−64%) creates a new lease, so it still pays for the packed lease slots and the lease-document hash, but packing cuts the lease record from 10 slots plus hashes and strings down to 3 slots plus hashes.

`disputeClaim` (−39%) changes the least because most of its cost is the call into `DisputeResolver.openDispute`, which is identical for both versions; only the registry's own part (status update, history entry, re-reads) is optimized. `acceptAndFund` (−46%) similarly includes the ETH transfer into the vault, which both versions pay equally, but the baseline also writes a history entry and re-reads storage. Custom errors (O3) mainly reduce deployment size and the cost of failed transactions, so they show up less in these success-path averages.

None of the optimizations weakens a security check: every validation in the baseline exists in the optimized version, and the same negative and attack tests pass against both.

**DepositVault (Noor).** `withdraw` (−69%) saves the most because the baseline pushes every withdrawal into an on-chain `withdrawals` array (three new storage slots per call), which O4 replaces with the `Withdrawn` event; the optimized version also reads the balance once instead of twice (O5) and uses custom errors (O3). `lock` (−38%) shows O1 directly: the baseline writes four slots per lease (escrow amount, landlord, tenant, a `locked` flag), while the optimized struct packs the landlord and a `uint96` amount into one slot and needs only two. `settle` (−3%) is the instructive case. With packing alone, the first optimized version was **more expensive** than the baseline (81,291 vs 78,906 gas, +3.02%): the baseline zeroes its whole escrow slot and receives the storage refund for clearing a slot, while the packed version only zeroed the `amount` field, so the slot stayed non-zero (the landlord address was still in it) and earned no refund. The fix clears the whole slot (landlord and amount), keeping the tenant field as the marker that blocks a second `lock` of the same lease. The trade-off is that `partiesOf` returns a zero landlord after settlement; the `Locked` event keeps the permanent record. Packing is not automatically cheaper: it helps writes of new data and hurts when a field has to be cleared on its own.

<div class="page-break"></div>

## 7. Smart-contract security

*Author: Noor (threat model, vault controls, S1, S6, S7, this package). Scenario owners: S2, S3 Kumail; S4, S5, S8 Touqeer. Every scenario below has automated tests that run against both the baseline and the optimized contracts.*

### 7.1 Threat model

#### 7.1.1 Assets

| Asset | Where it lives | What losing it means |
|---|---|---|
| Escrowed deposits (ETH) | `DepositVault` balance, per lease in `escrowOf(leaseId)` | Direct financial loss for a tenant or landlord |
| Credited balances | `DepositVault.balanceOf(account)` after settlement | Money already decided but not yet withdrawn |
| Lease state and deadlines | `LeaseRegistry` | A wrong transition can release or keep a deposit unfairly |
| Evidence integrity | 32-byte hashes in `LeaseRegistry`; files on IPFS | A swapped photo or lease PDF changes the outcome of a dispute |
| Role privileges | `ADMIN_ROLE`, `ARBITER_ROLE`, `REGISTRY_CALLER_ROLE` (OpenZeppelin `AccessControl`) | Whoever holds them can pause, rule, or move money between the parties |
| Personal data | Inside the AES-encrypted lease PDF only, never on-chain | Privacy breach |

#### 7.1.2 Actors

| Actor | Trusted for | Can try to |
|---|---|---|
| Landlord | Nothing beyond their own lease | Claim more than the deposit, claim late, swap evidence, stall |
| Tenant (wallet or contract) | Nothing beyond their own lease | Re-enter the vault, refuse payment, stall, act as landlord |
| Arbiter | Judging one assigned dispute | Collude with a party, rule an invalid split, rule on a dispute they are not assigned |
| Admin (deployer key) | Pausing and managing arbiters | If the key is stolen: drain funds, add itself as a caller, freeze money forever |
| External attacker | Nothing | Call the vault or registry directly, front-run, call with crafted inputs |
| Indexer, IPFS node, frontend host | Convenience only | Serve wrong data, go offline |

#### 7.1.3 Trust boundaries

![Figure 7.1: Trust boundaries](figures/fig-7-1-trust-boundaries.png)

*Figure 7.1: Trust boundaries*

| Boundary | Rule |
|---|---|
| B1 wallet → frontend | Every state change is a transaction the user signs in MetaMask. The frontend never holds a key. |
| B2 frontend → contracts | Contracts trust nothing from the UI: every caller, state, amount, deadline and hash is checked again on-chain. |
| B3 registry / resolver → vault | Only the two contracts holding `REGISTRY_CALLER_ROLE` can lock or settle. The role list is frozen after deployment. |
| B4 indexer / IPFS → frontend | Indexer data is never used for permissions or money; the Balance page shows `vault.balanceOf()` from the chain and warns if the indexer disagrees. IPFS files are re-hashed in the browser and shown as Verified or Tampered. |

#### 7.1.4 Threats considered (summary)

| Threat | Example | Covered by |
|---|---|---|
| Theft of escrow | Re-entrancy, direct `settle()` call, admin key misuse | S1, S7, S8 |
| Paying twice | Double release, double settle, double withdraw | S6 |
| Unfair outcome | Inflated or late claim, colluding arbiter, swapped evidence | S2, S4, S5 |
| Denial of service | Silent party, admin pause, payee that rejects ETH | S3, S8, S1 (reject case) |
| Privacy | Personal data on a public chain | Only hashes on-chain; lease PDF encrypted in the browser (section 5) |

### 7.2 Controls applied

| Control | Where | Why it is needed |
|---|---|---|
| Role-based access (OpenZeppelin `AccessControl`, inherited from `RentGuardRoles`) | All three contracts | One audited implementation of roles for the whole system; admin, arbiter and caller powers are separate |
| Per-lease party checks | `LeaseRegistry` (`NotLandlord`, `NotTenant`, `NotParty`), `DisputeResolver` (`NotAssignedArbiter`) | A role alone is not enough: only *this* lease's landlord can claim, only *this* dispute's arbiter can rule |
| State machine validation | Every registry function checks the status first (`WrongState`) | Blocks out-of-order calls, double release and actions on cancelled or closed leases |
| Input validation | Deposit > 0 and ≤ `uint96`, claim ≤ deposit, exact `msg.value`, end after start, tenant ≠ landlord, non-zero hashes, split sums to the escrow | Bad input can never reach storage or money |
| Checks-effects-interactions | Registry closes the lease before calling the vault; vault zeroes escrow before crediting and the balance before sending ETH | A re-entering call finds the state already updated |
| `nonReentrant` | Vault `settle`, `withdraw`; registry and resolver entry points that call out | Second line of defence if a CEI ordering is ever broken by a future change |
| Pull payments | Settlement only credits balances; ETH leaves only through `withdraw()` | One failing or malicious payee cannot block the other party's payout or the lifecycle |
| Safe external call | `call{value: amount}("")` with the result checked (`TransferFailed`), no `transfer()` | Works with smart-contract wallets; a failure reverts instead of silently losing funds |
| Pausable emergency stop | Registry and resolver user functions; vault `lock` only | Stops new activity during an incident; `settle` and `withdraw` stay open so a pause can never trap decided funds |
| Pause-adjusted deadlines | Registry adds paused time to every window | A pause cannot make a party miss their claim or response window |
| Frozen caller list | `DepositVault.freezeCallers()`, called by `deploy.ts` | After deployment nobody, including the admin, can add or remove a contract that moves money |
| Immutable wiring | Vault, resolver and windows are `immutable` in the registry; `setRegistry` is one-shot | A compromised admin cannot re-point the contracts to malicious ones |
| Bounded loops | Arbiter list capped (`TooManyArbiters`) | Gas griefing of `openDispute` is impossible |

### 7.3 Attack and misuse scenarios

| # | Scenario | Mitigation and why it is needed | Tests (file → group) | Owner |
|---|---|---|---|---|
| S1 | **Re-entrancy drain.** A malicious tenant contract (`AttackerTenant.sol`) calls `withdraw()` again from its `receive()` | CEI (balance zeroed before the call) + `nonReentrant`. Without them the vault pays the same credit repeatedly: the same attacker takes **6 ETH for a 1 ETH credit** from `VulnerableVault.sol`, the deliberately broken contrast | `attacks.test.ts` → *S1 reentrancy drain* (3 per variant), *S1 contrast* | Noor |
| S1b | **Payee rejects ETH** | Pull payments + checked call: the withdraw reverts with `TransferFailed`, the credit stays intact, the other party is unaffected | `attacks.test.ts` → *refuses ETH* | Noor |
| S2 | **Inflated or late claim** | Claim ≤ deposit, only after the end date and within the claim window, one claim only, evidence hash required | `registry.security.test.ts` → *S2* (5 per variant) | Kumail |
| S3 | **Hostage and ghosting** (one party never acts) | `claimTimeoutRefund` and `finalizeClaim` after the windows; deadlines extended by paused time; timeouts blocked while paused | `registry.security.test.ts` → *S3* (5 per variant) | Kumail |
| S4 | **Arbiter collusion** | Parties are never assigned (also on reassignment); only the assigned arbiter rules; landlord share ≤ claim; shares sum to the deposit (checked in the resolver and again in the vault) | `dispute.security.test.ts` → *S4* (4 per variant) | Touqeer |
| S5 | **Evidence swap** | Move-in report locked once confirmed, confirmation bound to the exact hash, no evidence changes while disputed, evidence digest snapshotted when the dispute opens; frontend shows Tampered on hash mismatch | `registry.security.test.ts` → *S5 (registry side)*, `dispute.security.test.ts` → *S5* | Touqeer (registry side Kumail) |
| S6 | **Double release / double withdraw** | Registry moves to Closed before the vault call; vault zeroes escrow before crediting and a lease id can be locked only once; balance zeroed before sending | `attacks.test.ts` → *S6* (4 per variant), `vault.test.ts` → *settle (boundary and failure)* | Noor |
| S7 | **Bypassing the registry** (calling `settle` / `lock` directly) | `REGISTRY_CALLER_ROLE` on both; caller list frozen; `settle` can only credit the two parties recorded at `lock`, so even a whitelisted caller cannot pay a third address | `attacks.test.ts` → *S7* (5 per variant), `vault.test.ts` → *unauthorized callers* | Noor |
| S8 | **Compromised admin key** | Admin has no function that moves funds; cannot rule, become an arbiter, promote roles, re-point the registry, add vault callers (frozen) or trap credits (withdraw open while paused) | `dispute.security.test.ts` → *S8* (6 per variant), `attacks.test.ts` → *admin cannot add itself*, *admin pause cannot trap credited money* | Touqeer (vault part Noor) |

### 7.4 Negative tests for unauthorized actions

| Unauthorized action | Expected revert | Test |
|---|---|---|
| Non-tenant funds a lease | `NotTenant` | `registry.test.ts` → *only the named tenant can fund* |
| Tenant or outsider releases or files a claim | `NotLandlord` | `registry.test.ts` → *only the landlord can release or file a claim* |
| Landlord or outsider accepts or disputes a claim | `NotTenant` | `registry.test.ts` → *only the tenant can accept or dispute* |
| Outsider triggers a timeout | `NotParty` | `registry.test.ts` → *outsiders cannot trigger timeouts* |
| Non-arbiter or another arbiter rules | `NotAssignedArbiter` | `dispute.security.test.ts` → *only the assigned arbiter may rule* |
| Non-admin pauses, registers or removes arbiters, sets the registry | `AccessControlUnauthorizedAccount` | `registry.test.ts`, `dispute.test.ts` → *non-admins cannot…* |
| Anyone except the registry opens a dispute | `AccessControlUnauthorizedAccount` | `dispute.test.ts` → *only the registry may open disputes* |
| Any account (admin included) calls `DepositVault.lock` or `settle` | `AccessControlUnauthorizedAccount` | `vault.test.ts`, `attacks.test.ts` → *S7* |
| Admin grants or revokes `REGISTRY_CALLER_ROLE` after deploy | `CallersFrozen` | `vault.test.ts` → *freezeCallers*, `attacks.test.ts` → *S7* |
| Any user call while paused | `EnforcedPause` | `registry.test.ts` → *every state-changing user call reverts while paused* |

**Live demo version (segment 5).** In the UI, the tenant ticks "Demo: also show actions I am not allowed to take" on an Ended lease and presses *File claim*; the contract rejects it and the toast shows `NotLandlord`. Then `npx hardhat test test/attacks.test.ts --grep "S1"` shows the re-entrancy attack failing on the real vault and succeeding on `VulnerableVault`.

### 7.5 Test evidence

| Suite | Tests |
|---|---:|
| Contracts, indexer and gas (`npx hardhat test`) | 281 passing |
| of which attack and misuse scenarios (`registry.security`, `dispute.security`, `attacks`) | 75 |
| of which unauthorized-caller and other negative-access tests (`registry`, `dispute`, `vault`) | 46 |
| Frontend (`cd frontend && npm test`) | 43 passing (4 skipped: need a live node) |
| `DepositVault` coverage (`npx hardhat coverage`) | 100% lines, both versions |

Mutation check: removing `nonReentrant` from the optimized `withdraw()` and moving the balance reset after the transfer makes both optimized S1 tests fail, so the tests detect the bug they target. Details: `docs/test-evidence/noor-vault-tests.md`, `docs/test-evidence/kumail-registry-tests.md`.

### 7.6 Known limitations

- **The arbiter is a trusted human.** The contracts limit what an arbiter can do (no self-dealing, bounded split, deadline and reassignment) but cannot judge whether the ruling is fair. Future work: staked or DAO-selected arbiters, appeals.
- **The admin chooses arbiters.** That is a centralization point. The admin cannot rule or move funds, but could register colluding arbiters. Future work: arbiter registry governed by a multisig or DAO.
- **A pause can delay settlement.** While the registry is paused, deadlines are extended and timeouts cannot fire, so escrowed (not yet settled) deposits wait until unpause. Credited balances can always be withdrawn.
- **Block timestamps can drift by a few seconds.** Acceptable for day-scale windows; the 2-minute demo windows are for the presentation only.
- **ETH price risk.** The deposit is in ETH, so its value can change during the lease. Future work: an ERC-20 stablecoin deposit.
- **No upgradeability.** A bug fix needs a redeploy and migration. This is deliberate: there is no admin path that can swap contract code.
- **Off-chain availability.** If IPFS loses a file, the hash still proves what it was, but the content is gone unless a party re-uploads it (Pinata backup pin reduces this). The indexer can be down; the frontend then reads the chain directly.
- **Key management is the user's.** A stolen landlord or tenant key can act on that party's leases. A stolen admin key can pause the system and manage arbiters (see S8 for what it cannot do).
- **Not audited.** OpenZeppelin components are audited; the RentGuard contracts are tested but have not had an external audit.

### 7.7 Reused code

OpenZeppelin Contracts 5.x (`AccessControl`, `Pausable`, `ReentrancyGuard`), MIT licence, inherited through `contracts/shared/RentGuardRoles.sol`. All other contract, test and attack code is the team's own work.

<div class="page-break"></div>

## 8. Frontend and integration

The DApp is React + Vite with ethers v6 and MetaMask. Users sign every transaction in their wallet, and private keys never reach the app.

**Wallet and network.** `WalletProvider` connects through `eth_requestAccounts` and listens for account and chain changes. If the wallet is on another chain, it blocks every page and offers a one-click switch, adding the network to MetaMask when it is missing. Chain ID and contract addresses come from `contracts.json`, which the deploy script writes.

**Role-aware routing.** After connecting, the app reads `hasRole(ADMIN_ROLE)` and `hasRole(ARBITER_ROLE)` from DisputeResolver and only then routes the user, so the menu never flashes the wrong role. Landlord and tenant are per-lease roles, so every wallet sees the lease pages, and each action button is enabled only for the right party in the right state. `RequireRole` guards the Arbiter and Admin pages. The contracts still enforce every rule on their own, and the UI only hides options.

**Lease pages (Kumail).** *Create Lease* is the landlord's form: tenant address, deposit, dates (with demo shortcuts for 2- and 10-minute leases) and the lease PDF, which is encrypted in the browser and uploaded to IPFS before its hash is sent with `proposeLease`. The form repeats the contract's checks (valid tenant address different from the landlord, deposit above zero, end after start) so most mistakes never cost gas, and it states exactly what goes on-chain. After the transaction it reads the new lease id from the `LeaseProposed` event and opens the lease. *Lease Detail* shows the status badge, both parties, the deposit, and a live countdown to whichever deadline applies (lease end, claim window or response window, already adjusted for pauses). Its action panel changes with the connected wallet and the lease state: the tenant funds a proposal; either party uploads a move-in or move-out report and the other confirms it; the landlord releases the deposit or files a claim with evidence; the tenant accepts or disputes; either party triggers a timeout once a window has passed. Every evidence file is shown with its Verified or Tampered badge, Touqeer's dispute card appears once a claim is disputed, and a timeline is rebuilt from the lease's on-chain events. A **demo checkbox** also shows actions the wallet is not allowed to take, so the presentation can show the contract rejecting them (for example a tenant pressing *File claim* gets `NotLandlord`).

**My leases and Balance (Noor).** *My leases* is the dashboard: every lease of the connected wallet as a tag showing its status and the countdown to its next deadline, a "Waiting on you" list of leases where this wallet has to act, and filters for landlord, tenant and settled leases. Its data comes from the indexer, and when the indexer is unavailable the page falls back to reading the contracts directly and says so. It only displays data: every action happens on Lease Detail, which reads the chain. *Balance* shows the wallet's credited amount read from `DepositVault` on-chain, which is exactly what `withdraw()` pays, and a one-click withdraw (pull payment). The history comes from the indexer or, if it is down, from the vault's events, and the page warns when the indexer disagrees with the chain.

**Arbiter panel.** It lists open disputes assigned to the connected arbiter using `ArbiterAssigned` logs plus `getDispute`, with a countdown to the arbitration deadline. The evidence viewer shows each file with its integrity badge and warns when evidence changed after the dispute opened. A split slider caps the landlord share at the claimed amount and always shows both shares, which add up to the deposit. The ruling needs an explicit confirmation.

**Admin panel.** It registers and removes arbiters, pauses and unpauses each contract, and lists open disputes. The Reassign button only works on stalled disputes. The panel tells the admin that they cannot choose an arbiter or rule, which matches the on-chain limits from scenario S8.

**Transaction feedback.** `runTx` reports pending, confirmed with an explorer link on Sepolia, or failed. Reverts are decoded against the ABIs of all three contracts, so users see `NotAssignedArbiter` or `ShareExceedsClaim` instead of raw hex. For the demo's representative security failure, an arbiter who is not assigned to a dispute gets a clear `NotAssignedArbiter` error, and a swapped file shows the red Tampered badge.

**Testing.** Unit tests cover hashing, CID validation, gateway fallback, the size cap, encryption and the slider maths. An integration test runs the same helpers against a local Hardhat node, and a browser run drove the arbiter and admin panels end to end through a real ruling.

### 8.1 Screenshots

![Screenshot 8.1: Connect screen before a wallet is connected.](screenshots/01-connect-screen.png)

*Screenshot 8.1: Connect screen before a wallet is connected.*

![Screenshot 8.2: My leases dashboard for the landlord (Hardhat account #1), live from the indexer.](screenshots/03-my-leases-landlord.png)

*Screenshot 8.2: My leases dashboard for the landlord (Hardhat account #1), live from the indexer.*

![Screenshot 8.3: Create Lease filled in by the landlord; the lease PDF is not attached because no IPFS node was running for this capture.](screenshots/04-create-lease-filled.png)

*Screenshot 8.3: Create Lease filled in by the landlord; the lease PDF is not attached because no IPFS node was running for this capture.*

![Screenshot 8.4: Lease Detail for an Active lease (#10): the landlord's move-in report is waiting for the tenant's confirmation.](screenshots/05-lease-detail-active-move-in.png)

*Screenshot 8.4: Lease Detail for an Active lease (#10): the landlord's move-in report is waiting for the tenant's confirmation.*

![Screenshot 8.5: Lease Detail for an Ended lease (#14), landlord view, with the damage-claim form and the claim-window countdown.](screenshots/06-lease-detail-ended-claim-form.png)

*Screenshot 8.5: Lease Detail for an Ended lease (#14), landlord view, with the damage-claim form and the claim-window countdown.*

![Screenshot 8.6: Lease Detail for a Claimed lease (#18), tenant view, with Accept and Dispute inside the response window.](screenshots/13-lease-detail-claimed-tenant.png)

*Screenshot 8.6: Lease Detail for a Claimed lease (#18), tenant view, with Accept and Dispute inside the response window.*

![Screenshot 8.7: Arbiter panel for dispute #5 with the split slider set to 60 / 40 (landlord 1.2 ETH, tenant 0.8 ETH).](screenshots/15-arbiter-panel-split-slider.png)

*Screenshot 8.7: Arbiter panel for dispute #5 with the split slider set to 60 / 40 (landlord 1.2 ETH, tenant 0.8 ETH).*

![Screenshot 8.8: Arbiter panel next to MetaMask, connected as the arbiter account on Hardhat Local.](screenshots/16-arbiter-panel-with-metamask.png)

*Screenshot 8.8: Arbiter panel next to MetaMask, connected as the arbiter account on Hardhat Local.*

![Screenshot 8.9: Admin panel: arbiter registry, per-contract emergency pause and open disputes.](screenshots/17-admin-panel.png)

*Screenshot 8.9: Admin panel: arbiter registry, per-contract emergency pause and open disputes.*


<div class="page-break"></div>

## 9. Testing, deployment and results

*Authors: each member for their own suites (see section 10). Compiled by Kumail.*

### 9.1 Automated tests

Every contract suite runs against **both** `contracts/baseline/` and `contracts/optimized/`, so the gas comparison in section 6 is between two versions proven to behave the same.

| Suite | What it covers | Tests | Owner |
|---|---|---:|---|
| `test/registry.test.ts` | Lease lifecycle: normal flows W1–W8, boundaries (claim = deposit, deadline second, 1 wei, `uint96` max), input and state validation, unauthorized callers, pause | 62 | Kumail |
| `test/registry.security.test.ts` | S2 inflated/late claim, S3 hostage and ghosting (incl. pause-extended deadlines), S5 registry side | 26 | Kumail |
| `test/gas.registry.test.ts` | Gas, LeaseRegistry baseline vs optimized | 2 | Kumail |
| `test/dispute.test.ts`, `test/dispute.security.test.ts` | Arbiter assignment, rulings, reassignment; S4, S5, S8 | 84 in total with the two rows below | Touqeer |
| `test/indexer.dispute.test.ts` | Dispute event handler, idempotent replay | (included above) | Touqeer |
| `test/gas.dispute.test.ts` | Gas, DisputeResolver baseline vs optimized | (included above) | Touqeer |
| `test/vault.test.ts` | Vault normal, boundary, failure, unauthorized, pause, caller freeze | 64 | Noor |
| `test/attacks.test.ts` | S1 re-entrancy (incl. `VulnerableVault` contrast), S6, S7, admin misuse, against the **real** three contracts | 25 | Noor |
| `test/indexer.test.ts` | Indexer listener, rebuild, API routes, RPC-down fallback | 16 | Noor |
| `test/gas.vault.test.ts` | Gas, DepositVault baseline vs optimized | 2 | Noor |
| **`npx hardhat test`** | | **281 passing, 0 failing** | |
| `cd frontend && npm test` | IPFS hashing, dispute helpers, dashboard and balance data layers | 43 passing, 4 skipped (need a live node) | Touqeer, Noor |

Test categories required by the brief:

- **Normal:** full happy paths for release, accepted claim, disputed claim with a ruling, timeout refund, auto-accepted claim, withdraw.
- **Boundary:** claim equal to the deposit (allowed) and one wei more (rejected); a claim or dispute at exactly the deadline second (allowed) and one second later (rejected); 1 wei deposit; largest `uint96` deposit; 0/100 and 100/0 rulings; second withdraw.
- **Failure:** wrong `msg.value`, wrong state, unauthorized callers, paused contract, arbiter conflict of interest, direct vault calls.
- **Attack:** the eight scenarios S1–S8 in section 7, including a deliberately vulnerable vault that the same attacker drains, to show the test detects the bug it targets.

Further evidence: `npx hardhat coverage` (both `DepositVault` versions at 100% lines), a mutation check on the vault's re-entrancy protection, and per-member logs in `docs/test-evidence/`.

### 9.2 Deployment and reproducibility

- **Local (demo network):** `npx hardhat node`, then `scripts/deploy.ts` deploys and wires all three contracts, grants `REGISTRY_CALLER_ROLE` to the registry and resolver, freezes the vault's caller list, registers the demo arbiters and writes addresses and ABIs to `frontend/src/contracts.json`. `scripts/seed-lease-demo.ts` and `scripts/seed-dashboard-demo.ts` create demo leases. The deploy and seed scripts were smoke-tested, and the bytecode at the deployed registry address was checked against the optimized build.
- **Sepolia:** the same script with production windows (7 / 5 / 10 days). It refuses to deploy test mocks to a public network and writes a public deployment record to `docs/deployments/`. Keys come only from a git-ignored `.env`; `.env.example` contains no secrets.
- **Off-chain services:** `docker compose up` starts the IPFS node and the indexer.
- **Rebuild instructions:** `README.md`, sections 1 to 5.

### 9.3 Demo run screenshots

![Screenshot 9.1: Pending toast while MetaMask waits for the landlord to confirm Finalize claim #4.](screenshots/07-tx-pending-toast.png)

*Screenshot 9.1: Pending toast while MetaMask waits for the landlord to confirm Finalize claim #4.*

![Screenshot 9.2: MetaMask transaction request for Finalize claim #4 on Hardhat Local.](screenshots/08-metamask-confirm-popup.png)

*Screenshot 9.2: MetaMask transaction request for Finalize claim #4 on Hardhat Local.*

![Screenshot 9.3: Lease #4 after the finalize transaction: Closed, with withdrawal from the Balance page.](screenshots/09-lease-closed-after-finalize.png)

*Screenshot 9.3: Lease #4 after the finalize transaction: Closed, with withdrawal from the Balance page.*

![Screenshot 9.4: Balance page before withdrawing: 0.5 ETH credited to the landlord by the vault.](screenshots/10-balance-before-withdraw.png)

*Screenshot 9.4: Balance page before withdrawing: 0.5 ETH credited to the landlord by the vault.*

![Screenshot 9.5: MetaMask transaction request for the withdraw from DepositVault.](screenshots/11-metamask-confirm-withdraw.png)

*Screenshot 9.5: MetaMask transaction request for the withdraw from DepositVault.*

![Screenshot 9.6: Balance page after the withdraw, with the confirmed-transaction toast.](screenshots/12-balance-after-withdraw-success-toast.png)

*Screenshot 9.6: Balance page after the withdraw, with the confirmed-transaction toast.*

![Screenshot 9.7: Failed transaction toast: the tenant ticks the Demo checkbox, presses a landlord-only action on Ended lease #17, and the contract rejects it with NotLandlord.](screenshots/14-failed-toast-notlandlord.png)

*Screenshot 9.7: Failed transaction toast: the tenant ticks the Demo checkbox, presses a landlord-only action on Ended lease #17, and the contract rejects it with NotLandlord.*

### 9.4 Limitations of the testing

- The frontend has unit tests for its data layers; the pages themselves were checked by hand in a browser (see `docs/test-evidence/`), not by automated end-to-end tests.
- The gas figures are averages over 10 runs on a local network; real-network costs also depend on gas price, which is not part of the comparison.

<div class="page-break"></div>

## 10. Work distribution and justification

*Every source file names its owner in its first line (`// OWNER: ...`).*

### 10.1 Principle

Each member owns **one smart contract** (both its baseline and optimized versions), **one off-chain or frontend layer**, **their own security scenarios and tests**, **their own report sections** and **their own demo segments**. Each person can therefore explain a complete vertical slice, from the contract through the tests to the screen. Security and integration work is deliberately split, as the brief requires: each member owns attack scenarios on their own contract, and each wires their own contract to the other two.

### 10.2 Contribution matrix

| Member | Owned work / packages | Evidence (files / tests / demo) | Effort and justification |
|---|---|---|---|
| **Kumail** | `RentGuardRoles` base contract (owner; first draft by Touqeer); `LeaseRegistry` lifecycle state machine, baseline and optimized; pause-adjusted deadlines; registry wiring in `deploy.ts`; Create Lease and Lease Detail / Claim screens; gas methodology, LeaseRegistry gas rows and the gas-sheet generator; scenarios S2, S3 and the registry side of S5 | `contracts/{baseline,optimized}/LeaseRegistry.sol`, `contracts/shared/RentGuardRoles.sol`; `test/registry.test.ts`, `test/registry.security.test.ts`, `test/gas.registry.test.ts` (90 tests); `frontend/src/pages/CreateLease.tsx`, `LeaseDetail.tsx`, `lib/leases.ts`; `scripts/gas-sheet.ts`, `scripts/seed-lease-demo.ts`; report sections 1–4, 6, 9; demo segments 2 and 6 | `LeaseRegistry` is the largest contract (most functions, states and deadlines) and the entry point for both parties. That is balanced by a lighter off-chain load: two pages, no server component. |
| **Noor** | `DepositVault` (escrow, credits, pull payments, frozen caller list), baseline and optimized; event indexer with SQLite and REST API; My leases dashboard, Balance page and the shared transaction-feedback component; deployment (local and Sepolia), Docker, README; threat model and security package; scenarios S1, S6, S7 | `contracts/{baseline,optimized}/DepositVault.sol`, `contracts/test-helpers/AttackerTenant.sol`, `VulnerableVault.sol`; `test/vault.test.ts`, `test/attacks.test.ts`, `test/indexer.test.ts`, `test/gas.vault.test.ts` (107 tests); `indexer/`; `frontend/src/pages/MyLeases.tsx`, `Balance.tsx`, `components/TxToast.tsx`; `scripts/deploy.ts`, `docker-compose.yml`, `README.md`; report section 7; demo segments 3 and 5 (live re-entrancy test) | The vault is small but holds every wei, so it carries the heaviest attack testing. The indexer and the deployment path are substantial engineering outside the contracts. |
| **Touqeer** | `DisputeResolver` (round-robin arbiter assignment, conflict checks, split rules, reassignment, evidence snapshot), baseline and optimized; shared interfaces and test mocks; IPFS upload, encryption and hash verification; wallet connection, role router, Arbiter and Admin panels; architecture diagrams and data map; scenarios S4, S5, S8 | `contracts/{baseline,optimized}/DisputeResolver.sol`, `contracts/shared/interfaces/`, `contracts/test-helpers/Mock*.sol`; `test/dispute.test.ts`, `test/dispute.security.test.ts`, `test/indexer.dispute.test.ts`, `test/gas.dispute.test.ts` (84 tests); `frontend/src/lib/ipfs.ts`, `wallet/`, `components/` (evidence, role router, dispute card), `pages/ArbiterPanel.tsx`, `AdminPanel.tsx`; `docs/architecture.md`; report sections 5 and 8; demo segments 1 and 4 | The dispute logic and the IPFS integrity layer span both sides of the hybrid design. Touqeer also wrote the shared interface files and test mocks that let all three slices be built and tested in parallel. |

Planned effort was about 72 hours per member (project plan, section 10). The split above follows that plan; the test counts (90 / 107 / 84) and the size of each slice are a rough check that it stayed balanced.

### 10.3 Contribution by deliverable area

| Area | Kumail | Noor | Touqeer |
|---|---|---|---|
| Design | Lifecycle and state machine, deadline and pause rules | Vault and payment flow, threat model | Dispute flow, interfaces, component diagram, data map |
| Implementation | `RentGuardRoles`, `LeaseRegistry` | `DepositVault`, indexer | `DisputeResolver`, IPFS layer |
| Tests | Registry lifecycle, S2, S3, S5 (registry side), registry gas | Vault, S1, S6, S7, indexer, vault gas | Dispute, S4, S5, S8, dispute gas |
| Integration | Registry ↔ vault and resolver wiring; lease pages ↔ contracts and IPFS | Indexer ↔ UI, full deployment, end-to-end attack fixture | Wallet, roles and IPFS ↔ UI; resolver ↔ registry callbacks |
| Report | Sections 1–4, 6, 9 | Section 7, README | Sections 5, 8, figures |
| Demo | Segments 2 and 6 | Segments 3 and 5 | Segments 1 and 4 |

### 10.4 Shared work and each member's distinct part

| Shared task | Kumail | Noor | Touqeer |
|---|---|---|---|
| `RentGuardRoles` (inherited by all three) | Owner; extends it in the registry (pause hooks that extend deadlines) | Extends it in the vault (`_grantRole` / `_revokeRole` overrides that freeze the caller list) | First draft and role names |
| `scripts/deploy.ts` | Registry constructor and wiring | Owner: vault, Sepolia path, deployment record | Resolver deployment and wiring (`scripts/lib/dispute.ts`) |
| Gas sheet | Methodology, generator script, registry rows | Vault rows and analysis | Resolver rows |
| Security package | S2, S3, S5 (registry side) | Threat model, controls, S1, S6, S7, compiled package | S4, S5, S8 |
| Frontend | Lease pages | Dashboard, Balance, toasts, theme | Wallet, routing, evidence components, Arbiter and Admin panels |

### 10.5 Third-party code

OpenZeppelin Contracts 5.6.1 (`AccessControl`, `Pausable`, `ReentrancyGuard`) are used under the MIT licence. Frontend and tooling libraries (React, ethers, Vite, Hardhat) are installed as dependencies and are not part of the submitted source. All files under `contracts/`, `test/`, `scripts/`, `indexer/` and `frontend/src/` are the team's own work.

<div class="page-break"></div>

## 11. Limitations and future work

*Compiled by Kumail from sections 5, 7 and 9.*

| Limitation | Why it remains | Future work |
|---|---|---|
| The arbiter is a trusted human | The contracts limit what an arbiter can do (never a party, landlord share ≤ claim, shares sum to the deposit, deadline and reassignment) but cannot judge whether a ruling is fair | Staked or DAO-selected arbiters, an appeal round |
| The admin chooses arbiters | A single admin key registers arbiters, so it is a centralization point, although it cannot rule or move funds | Arbiter registry controlled by a multisig or governance vote |
| A pause delays settlement | While the registry is paused, deadlines are extended and timeouts cannot fire, so escrowed deposits wait until unpause (credited balances can always be withdrawn) | Time-limited pauses that expire automatically |
| Deposits are in ETH | The deposit's value moves with the ETH price during the lease | Stablecoin (ERC-20) deposits |
| Contracts are not upgradeable | Fixing a bug means redeploying and migrating open leases; in return, nobody can change the rules of a running lease | A migration path, or an upgradeable proxy behind a timelock |
| Off-chain availability | If an evidence file is lost from IPFS, the on-chain hash still proves what it was, but someone must still hold a copy to show it | Pinning on several services, Filecoin storage deals |
| Lost decryption key | The lease PDF is encrypted in the browser; a party who loses the key can prove which file existed but cannot read it | Key escrow or threshold encryption between landlord, tenant and arbiter |
| Block timestamps | Deadlines are checked against `block.timestamp`, which on Ethereum advances in 12-second slots, so a deadline can effectively be off by up to one block. That is negligible for day-length windows | None needed at this scale |
| Testing | Contracts and data layers are covered by automated tests; the pages were checked by hand rather than by end-to-end tests | Browser end-to-end tests (e.g. Playwright with a local chain) |

<div class="page-break"></div>

## Appendix A. RentGuard architecture (Touqeer)

### A.1 Inheritance and calls

![Figure A.1: Inheritance and calls](figures/fig-a-1-inheritance-and-calls.png)

*Figure A.1: Inheritance and calls*

### A.2 Components and trust boundaries

![Figure A.2: Components and trust boundaries](figures/fig-a-2-components-and-trust-boundaries.png)

*Figure A.2: Components and trust boundaries*

### A.3 Dispute flow

![Figure A.3: Dispute flow](figures/fig-a-3-dispute-flow.png)

*Figure A.3: Dispute flow*

### A.4 On-chain / off-chain data map

| Data | Where | Why |
|---|---|---|
| Deposit ETH, lease state, deadlines, claim, ruling | On-chain | Must be enforced without trust |
| Landlord, tenant, arbiter addresses | On-chain | Authorization |
| keccak256 of lease PDF, move-in, move-out, claim evidence | On-chain (bytes32) | Integrity proof with a block timestamp |
| Evidence digest at dispute start | On-chain (DisputeResolver) | Detects swaps during arbitration (S5) |
| CID of each file | Event `EvidenceAnchored` only | Saves storage (O2); indexer and UI read it from logs |
| Lease PDF, photos, evidence | IPFS, lease PDF AES-256-GCM encrypted | Size and privacy |
| Names, CNIC, phone, address | Inside the encrypted lease PDF only | Never on-chain |
| Decryption key | Shared off-chain between landlord and tenant | Never on IPFS or chain |
| Dashboards, dispute lists, arbiter lists | Indexer (SQLite) | Convenience; rebuilt by replaying events |

# 7. Smart-contract security

*Author: Noor (threat model, vault controls, S1, S6, S7, this package). Scenario owners: S2, S3 Kumail; S4, S5, S8 Touqeer. Every scenario below has automated tests that run against both the baseline and the optimized contracts.*

## 7.1 Threat model

### Assets

| Asset | Where it lives | What losing it means |
|---|---|---|
| Escrowed deposits (ETH) | `DepositVault` balance, per lease in `escrowOf(leaseId)` | Direct financial loss for a tenant or landlord |
| Credited balances | `DepositVault.balanceOf(account)` after settlement | Money already decided but not yet withdrawn |
| Lease state and deadlines | `LeaseRegistry` | A wrong transition can release or keep a deposit unfairly |
| Evidence integrity | 32-byte hashes in `LeaseRegistry`; files on IPFS | A swapped photo or lease PDF changes the outcome of a dispute |
| Role privileges | `ADMIN_ROLE`, `ARBITER_ROLE`, `REGISTRY_CALLER_ROLE` (OpenZeppelin `AccessControl`) | Whoever holds them can pause, rule, or move money between the parties |
| Personal data | Inside the AES-encrypted lease PDF only, never on-chain | Privacy breach |

### Actors

| Actor | Trusted for | Can try to |
|---|---|---|
| Landlord | Nothing beyond their own lease | Claim more than the deposit, claim late, swap evidence, stall |
| Tenant (wallet or contract) | Nothing beyond their own lease | Re-enter the vault, refuse payment, stall, act as landlord |
| Arbiter | Judging one assigned dispute | Collude with a party, rule an invalid split, rule on a dispute they are not assigned |
| Admin (deployer key) | Pausing and managing arbiters | If the key is stolen: drain funds, add itself as a caller, freeze money forever |
| External attacker | Nothing | Call the vault or registry directly, front-run, call with crafted inputs |
| Indexer, IPFS node, frontend host | Convenience only | Serve wrong data, go offline |

### Trust boundaries

```mermaid
flowchart LR
  subgraph U[User side]
    W[MetaMask: keys never leave]
    F[React frontend]
  end
  subgraph C[On-chain: the only trusted layer]
    R[LeaseRegistry]
    D[DisputeResolver]
    V[DepositVault]
  end
  subgraph O[Off-chain: untrusted]
    I[Indexer + REST]
    P[IPFS]
  end
  W -- "B1: user signs every tx" --> F
  F -- "B2: contracts re-validate all input" --> R
  F --> D
  F --> V
  R -- "B3: only REGISTRY_CALLER_ROLE" --> V
  D -- "B3" --> V
  D -- "openDispute / markResolved (address-checked)" --- R
  I -. "B4: display only, checked against chain" .-> F
  P -. "B4: verified by keccak256 hash" .-> F
```

| Boundary | Rule |
|---|---|
| B1 wallet → frontend | Every state change is a transaction the user signs in MetaMask. The frontend never holds a key. |
| B2 frontend → contracts | Contracts trust nothing from the UI: every caller, state, amount, deadline and hash is checked again on-chain. |
| B3 registry / resolver → vault | Only the two contracts holding `REGISTRY_CALLER_ROLE` can lock or settle. The role list is frozen after deployment. |
| B4 indexer / IPFS → frontend | Indexer data is never used for permissions or money; the Balance page shows `vault.balanceOf()` from the chain and warns if the indexer disagrees. IPFS files are re-hashed in the browser and shown as Verified or Tampered. |

### Threats considered (summary)

| Threat | Example | Covered by |
|---|---|---|
| Theft of escrow | Re-entrancy, direct `settle()` call, admin key misuse | S1, S7, S8 |
| Paying twice | Double release, double settle, double withdraw | S6 |
| Unfair outcome | Inflated or late claim, colluding arbiter, swapped evidence | S2, S4, S5 |
| Denial of service | Silent party, admin pause, payee that rejects ETH | S3, S8, S1 (reject case) |
| Privacy | Personal data on a public chain | Only hashes on-chain; lease PDF encrypted in the browser (section 5) |

## 7.2 Controls applied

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

## 7.3 Attack and misuse scenarios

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

## 7.4 Negative tests for unauthorized actions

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

## 7.5 Test evidence

| Suite | Tests |
|---|---:|
| Contracts, indexer and gas (`npx hardhat test`) | 281 passing |
| of which attack and misuse scenarios (`registry.security`, `dispute.security`, `attacks`) | 75 |
| of which unauthorized-caller and other negative-access tests (`registry`, `dispute`, `vault`) | 46 |
| Frontend (`cd frontend && npm test`) | 43 passing (4 skipped: need a live node) |
| `DepositVault` coverage (`npx hardhat coverage`) | 100% lines, both versions |

Mutation check: removing `nonReentrant` from the optimized `withdraw()` and moving the balance reset after the transfer makes both optimized S1 tests fail, so the tests detect the bug they target. Details: `docs/test-evidence/noor-vault-tests.md`, `docs/test-evidence/kumail-registry-tests.md`.

## 7.6 Known limitations

- **The arbiter is a trusted human.** The contracts limit what an arbiter can do (no self-dealing, bounded split, deadline and reassignment) but cannot judge whether the ruling is fair. Future work: staked or DAO-selected arbiters, appeals.
- **The admin chooses arbiters.** That is a centralization point. The admin cannot rule or move funds, but could register colluding arbiters. Future work: arbiter registry governed by a multisig or DAO.
- **A pause can delay settlement.** While the registry is paused, deadlines are extended and timeouts cannot fire, so escrowed (not yet settled) deposits wait until unpause. Credited balances can always be withdrawn.
- **Block timestamps can drift by a few seconds.** Acceptable for day-scale windows; the 2-minute demo windows are for the presentation only.
- **ETH price risk.** The deposit is in ETH, so its value can change during the lease. Future work: an ERC-20 stablecoin deposit.
- **No upgradeability.** A bug fix needs a redeploy and migration. This is deliberate: there is no admin path that can swap contract code.
- **Off-chain availability.** If IPFS loses a file, the hash still proves what it was, but the content is gone unless a party re-uploads it (Pinata backup pin reduces this). The indexer can be down; the frontend then reads the chain directly.
- **Key management is the user's.** A stolen landlord or tenant key can act on that party's leases. A stolen admin key can pause the system and manage arbiters (see S8 for what it cannot do).
- **Not audited.** OpenZeppelin components are audited; the RentGuard contracts are tested but have not had an external audit.

## 7.7 Reused code

OpenZeppelin Contracts 5.x (`AccessControl`, `Pausable`, `ReentrancyGuard`), MIT licence, inherited through `contracts/shared/RentGuardRoles.sol`. All other contract, test and attack code is the team's own work.

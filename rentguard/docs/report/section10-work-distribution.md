# 10. Work distribution and justification

*Every source file names its owner in its first line (`// OWNER: ...`).*

## Principle

Each member owns **one smart contract** (both its baseline and optimized versions), **one off-chain or frontend layer**, **their own security scenarios and tests**, **their own report sections** and **their own demo segments**. Each person can therefore explain a complete vertical slice, from the contract through the tests to the screen. Security and integration work is deliberately split, as the brief requires: each member owns attack scenarios on their own contract, and each wires their own contract to the other two.

## Contribution matrix

| Member | Owned work / packages | Evidence (files / tests / demo) | Effort and justification |
|---|---|---|---|
| **Kumail** | `RentGuardRoles` base contract (owner; first draft by Touqeer); `LeaseRegistry` lifecycle state machine, baseline and optimized; pause-adjusted deadlines; registry wiring in `deploy.ts`; Create Lease and Lease Detail / Claim screens; gas methodology, LeaseRegistry gas rows and the gas-sheet generator; scenarios S2, S3 and the registry side of S5 | `contracts/{baseline,optimized}/LeaseRegistry.sol`, `contracts/shared/RentGuardRoles.sol`; `test/registry.test.ts`, `test/registry.security.test.ts`, `test/gas.registry.test.ts` (90 tests); `frontend/src/pages/CreateLease.tsx`, `LeaseDetail.tsx`, `lib/leases.ts`; `scripts/gas-sheet.ts`, `scripts/seed-lease-demo.ts`; report sections 1–4, 6, 9; demo segments 2 and 6 | `LeaseRegistry` is the largest contract (most functions, states and deadlines) and the entry point for both parties. That is balanced by a lighter off-chain load: two pages, no server component. |
| **Noor** | `DepositVault` (escrow, credits, pull payments, frozen caller list), baseline and optimized; event indexer with SQLite and REST API; My leases dashboard, Balance page and the shared transaction-feedback component; deployment (local and Sepolia), Docker, README; threat model and security package; scenarios S1, S6, S7 | `contracts/{baseline,optimized}/DepositVault.sol`, `contracts/test-helpers/AttackerTenant.sol`, `VulnerableVault.sol`; `test/vault.test.ts`, `test/attacks.test.ts`, `test/indexer.test.ts`, `test/gas.vault.test.ts` (107 tests); `indexer/`; `frontend/src/pages/MyLeases.tsx`, `Balance.tsx`, `components/TxToast.tsx`; `scripts/deploy.ts`, `docker-compose.yml`, `README.md`; report section 7; demo segments 3 and 5 (live re-entrancy test) | The vault is small but holds every wei, so it carries the heaviest attack testing. The indexer and the deployment path are substantial engineering outside the contracts. |
| **Touqeer** | `DisputeResolver` (round-robin arbiter assignment, conflict checks, split rules, reassignment, evidence snapshot), baseline and optimized; shared interfaces and test mocks; IPFS upload, encryption and hash verification; wallet connection, role router, Arbiter and Admin panels; architecture diagrams and data map; scenarios S4, S5, S8 | `contracts/{baseline,optimized}/DisputeResolver.sol`, `contracts/shared/interfaces/`, `contracts/test-helpers/Mock*.sol`; `test/dispute.test.ts`, `test/dispute.security.test.ts`, `test/indexer.dispute.test.ts`, `test/gas.dispute.test.ts` (84 tests); `frontend/src/lib/ipfs.ts`, `wallet/`, `components/` (evidence, role router, dispute card), `pages/ArbiterPanel.tsx`, `AdminPanel.tsx`; `docs/architecture.md`; report sections 5 and 8; demo segments 1 and 4 | The dispute logic and the IPFS integrity layer span both sides of the hybrid design. Touqeer also wrote the shared interface files and test mocks that let all three slices be built and tested in parallel. |

Planned effort was about 72 hours per member (project plan, section 10). The split above follows that plan; the test counts (90 / 107 / 84) and the size of each slice are a rough check that it stayed balanced.

## Contribution by deliverable area

| Area | Kumail | Noor | Touqeer |
|---|---|---|---|
| Design | Lifecycle and state machine, deadline and pause rules | Vault and payment flow, threat model | Dispute flow, interfaces, component diagram, data map |
| Implementation | `RentGuardRoles`, `LeaseRegistry` | `DepositVault`, indexer | `DisputeResolver`, IPFS layer |
| Tests | Registry lifecycle, S2, S3, S5 (registry side), registry gas | Vault, S1, S6, S7, indexer, vault gas | Dispute, S4, S5, S8, dispute gas |
| Integration | Registry ↔ vault and resolver wiring; lease pages ↔ contracts and IPFS | Indexer ↔ UI, full deployment, end-to-end attack fixture | Wallet, roles and IPFS ↔ UI; resolver ↔ registry callbacks |
| Report | Sections 1–4, 6, 9 | Section 7, README | Sections 5, 8, figures |
| Demo | Segments 2 and 6 | Segments 3 and 5 | Segments 1 and 4 |

## Shared work and each member's distinct part

| Shared task | Kumail | Noor | Touqeer |
|---|---|---|---|
| `RentGuardRoles` (inherited by all three) | Owner; extends it in the registry (pause hooks that extend deadlines) | Extends it in the vault (`_grantRole` / `_revokeRole` overrides that freeze the caller list) | First draft and role names |
| `scripts/deploy.ts` | Registry constructor and wiring | Owner: vault, Sepolia path, deployment record | Resolver deployment and wiring (`scripts/lib/dispute.ts`) |
| Gas sheet | Methodology, generator script, registry rows | Vault rows and analysis | Resolver rows |
| Security package | S2, S3, S5 (registry side) | Threat model, controls, S1, S6, S7, compiled package | S4, S5, S8 |
| Frontend | Lease pages | Dashboard, Balance, toasts, theme | Wallet, routing, evidence components, Arbiter and Admin panels |

## Third-party code

OpenZeppelin Contracts 5.6.1 (`AccessControl`, `Pausable`, `ReentrancyGuard`) are used under the MIT licence. Frontend and tooling libraries (React, ethers, Vite, Hardhat) are installed as dependencies and are not part of the submitted source. All files under `contracts/`, `test/`, `scripts/`, `indexer/` and `frontend/src/` are the team's own work.

# From Kumail, for Noor: what's in my slice and how to merge it

## Status

- **Contracts:** all contracts compile with `npx hardhat compile` (solc 0.8.24, OpenZeppelin 5.6.1, EVM `cancun`), no errors.
- **Tests:** `npx hardhat test` gives **174 passing, 0 failing** (26 Nov 2026): my 90 registry tests (lifecycle, boundaries, unauthorized, S2/S3/S5, gas) on both variants, plus Touqeer's dispute, dispute-security, indexer and gas tests. Details: `docs/test-evidence/kumail-registry-tests.md`.
- **Gas:** all rows in section 6 and `docs/gas/gas-sheet.md` are now measured on the Hardhat network (`cancun`). The registry rows still use `MockDepositVault`, so re-run the gas tests once your vault is merged.
- **Deploy smoke test:** `deploy.ts` and `seed-lease-demo.ts` ran on `npx hardhat node`. The real optimized `LeaseRegistry` was deployed (on-chain code matches the artifact, not the mock), with `MockDepositVault` until your vault lands, and leases #1 Proposed, #2 Active and #3 Ended were seeded. `frontend/src/contracts.json` was reset to `{ "chainId": 31337 }` afterwards; `deploy.ts` regenerates it.
- **Frontend:** the pages type-check (`npx tsc -b --noEmit`, no errors). **Still to do:** the two frontend pages have not been opened in a browser yet. Please do one local demo run before submitting.

## What I added

| Area | Files |
|---|---|
| Contracts | `contracts/optimized/LeaseRegistry.sol`, `contracts/baseline/LeaseRegistry.sol` (`RentGuardRoles` kept exactly as Touqeer drafted it) |
| Tests | `test/registry.test.ts` (normal, boundary, failure, unauthorized), `test/registry.security.test.ts` (S2, S3, pause extension, S5 registry side), `test/gas.registry.test.ts`, `test/helpers/registryFixture.ts` |
| Scripts | `scripts/deploy.ts` (registry wiring, see below), `scripts/seed-lease-demo.ts`, `scripts/gas-sheet.ts` |
| Frontend | `frontend/src/pages/CreateLease.tsx`, `frontend/src/pages/LeaseDetail.tsx`, `frontend/src/lib/leases.ts`, routes in `App.tsx` |
| Report | `docs/report/section1-problem.md`, `section2-roles-workflows.md`, `section3-lifecycle.md`, `section4-architecture.md`, `section6-gas.md` |

## Run it

```bash
npm install
npx hardhat compile
npx hardhat test                                   # all suites, both variants
npx hardhat test test/gas.registry.test.ts test/gas.dispute.test.ts
npx hardhat run scripts/gas-sheet.ts               # builds docs/gas/gas-sheet.md from the gas JSON files
```

Demo (three terminals):

```bash
npx hardhat node
npx hardhat run scripts/deploy.ts --network localhost && npx hardhat run scripts/seed-lease-demo.ts --network localhost
cd frontend && npm install && npm run dev
```

Seeded: lease #1 Proposed, #2 Active (move-in awaiting the tenant), #3 Ended. Landlord is Hardhat account #1, tenant #2, arbiters #3 and #4, admin #0. Demo windows on localhost are 2 min (claim), 2 min (response), 3 min (arbitration).

## What your DepositVault needs to do for my registry

- The registry calls `vault.lock{value: deposit}(leaseId, landlord, tenant)` from `acceptAndFund`, and `vault.settle(leaseId, toLandlord, toTenant)` from release, accept, timeout refund and finalize. **Both need `REGISTRY_CALLER_ROLE`**, granted to the registry (deploy.ts already does it via `allowVaultCaller`). `MockDepositVault.lock` has no access check; yours should.
- `settle` is also called by the resolver. Shares must add up to the escrow; zero the escrow before crediting.
- `withdraw()` must stay open while paused.

## deploy.ts changes (your file, small edits marked "Kumail")

- Contracts are looked up by **fully qualified name**. With both `baseline/LeaseRegistry.sol` and `optimized/LeaseRegistry.sol` in the project, the bare name `"LeaseRegistry"` is ambiguous (Hardhat error HH701) and the old `has()` check silently fell back to the mocks. If you also add a baseline `DepositVault`, it will work: deploy.ts tries `contracts/optimized/DepositVault.sol:DepositVault` first, then `contracts/DepositVault.sol:DepositVault`, then the bare name.
- The real registry is now used even while the vault is still the mock, so the lease screens run before your vault lands. `contracts.json` also gets a `windows` field.
- **Check the `DepositVault` constructor line** (`[admin.address]`): that's still your TODO.

## Events for the indexer

All registry events have `leaseId` as the **first indexed topic**, so one log filter on `topics[1]` gets a lease's full history (that's how `leaseTimeline()` in `lib/leases.ts` works).

```solidity
event LeaseProposed(uint256 indexed leaseId, address indexed landlord, address indexed tenant, uint256 deposit, uint256 start, uint256 end);
event LeaseFunded(uint256 indexed leaseId, address indexed tenant, uint256 amount);
event LeaseCancelled(uint256 indexed leaseId, address indexed by);
event EvidenceAnchored(uint256 indexed leaseId, uint8 indexed kind, bytes32 hash, string cid); // kind 0 lease doc, 1 move-in, 2 move-out, 3 claim
event InspectionSubmitted(uint256 indexed leaseId, uint8 indexed kind, address indexed by);
event InspectionConfirmed(uint256 indexed leaseId, uint8 indexed kind, address indexed by, bytes32 hash);
event DepositReleased(uint256 indexed leaseId);
event ClaimFiled(uint256 indexed leaseId, uint256 amount, uint256 responseDeadline);
event ClaimAccepted(uint256 indexed leaseId, bool byTimeout);
event ClaimDisputed(uint256 indexed leaseId);
event TimeoutRefund(uint256 indexed leaseId);
event LeaseClosed(uint256 indexed leaseId, uint256 toLandlord, uint256 toTenant);
```

For "my leases": `LeaseProposed` filtered by `landlord` or `tenant`. Status in the dashboard: **don't compute it from events alone**. "Ended" is never emitted (it's derived from the end date), and deadlines move if the registry is paused. Call `registry.getLease(id)`, which returns the status and the pause-adjusted deadlines, or `statusOf(id)`.

## Frontend

- `/leases/new` → `CreateLease`, `/leases/:id` → `LeaseDetail`. After proposing, the page navigates to the new lease.
- Your "My leases" dashboard can link rows to `/leases/:id`. If the indexer is down, `myLeaseIds(registry, account)` + `getLease()` from `lib/leases.ts` give the same list straight from the chain.
- LeaseDetail uses your `useTxNotify()` / `runTx` for every action and decodes errors from all three ABIs. Closed leases tell users to withdraw from `/balance`.
- The **"Demo: also show actions I am not allowed to take"** checkbox on Lease Detail is for demo segment 5: as the tenant, tick it on an Ended lease and press "File claim". The contract rejects it and the toast shows `NotLandlord`.

## Gas

`test/gas.registry.test.ts` writes `docs/gas/registry-gas.json`. If you write `docs/gas/vault-gas.json` in the same shape (`{ "contract": "DepositVault", "owner": "Noor", "withdraw": { "baseline": n, "optimized": n, "percentChange": n, "optimizations": ["O3","O5"] } }`), `scripts/gas-sheet.ts` adds your row automatically. Then paste `docs/gas/gas-sheet.md` into the Results table of section 6.

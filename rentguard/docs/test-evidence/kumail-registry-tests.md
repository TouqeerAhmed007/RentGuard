# Test evidence: LeaseRegistry (Kumail)

## Hardhat run (26 Nov)

**Result: 174 passing, 0 failing** with `npx hardhat test` (Hardhat 2.30.0, EVM `cancun`, solc 0.8.24 with optimizer 200 runs, OpenZeppelin 5.6.1). That is all suites in `test/`: the 90 registry tests listed below (both variants, plus gas) and Touqeer's dispute, dispute-security, indexer and gas tests. The gas tests (`test/gas.registry.test.ts`, `test/gas.dispute.test.ts`) were then re-run on their own to regenerate `docs/gas/*-gas.json` and the gas sheet.

**Deploy smoke test.** On a local `npx hardhat node`, `scripts/deploy.ts` and `scripts/seed-lease-demo.ts` both completed. The code at the registry address matches the optimized `LeaseRegistry` artifact (immutables masked), and does not match the baseline or `MockLeaseRegistry`. `contracts.json` recorded `LeaseRegistry` with `mocks: false`; the vault is still `MockDepositVault`. The seed created lease #1 Proposed, #2 Active and #3 Ended, and the vault held the 2 ETH escrow for the two funded leases.

## Earlier run: Ganache, in browser (26 Nov)

**Result: 90 passing, 0 failing** (26 Nov 2026), plus a harness self-check (below).

| File | Tests | Optimized | Baseline |
|---|---:|---|---|
| `test/registry.test.ts` | 31 × 2 variants | all pass | all pass |
| `test/registry.security.test.ts` | 13 × 2 variants | all pass | all pass |
| `test/gas.registry.test.ts` | 2 | pass (all 5 operations cheaper than baseline) | |

## How the Ganache run was done

The Hardhat toolchain could not be installed in the environment used, so the **unmodified** test files were run in a browser:

- **Compiler:** the official solc **0.8.24** build (`soljson-v0.8.24+commit.e11b9ed9.js` from binaries.soliditylang.org), optimizer on, 200 runs, OpenZeppelin Contracts **5.6.1** (the version locked in `package-lock.json`). `RentGuardRoles`, the three interfaces, both `LeaseRegistry` versions, the optimized `DisputeResolver` and `MockDepositVault` compile with **no errors and no warnings** for both the `cancun` (project setting) and `shanghai` targets. (Touqeer's baseline `DisputeResolver` and `MockLeaseRegistry` were not part of this compile; they are unchanged.)
- **Chain:** Ganache 7.9.2 in-browser (`shanghai` EVM, 1-second block increments like Hardhat). Ganache does not support `cancun`, so the tests ran on the `shanghai` build.
- **Tests:** the four TypeScript files in `test/` (fixture, lifecycle, security, gas), transpiled with TypeScript and run with Mocha + Chai. Hardhat's `ethers`, `loadFixture`, `time` helpers and the chai matchers used (`emit`/`withArgs`, `revertedWithCustomError`, `revertedWith`, `changeEtherBalance`, bigint comparisons) were provided by a small compatibility layer.
- **Source check:** every contract and test file used in the run was hashed (ignoring whitespace and comments) and matched the files in this repository.
- **Harness self-check:** a separate test confirmed that every matcher *fails* on a wrong expectation (wrong custom error, wrong revert string, success instead of revert, wrong event args, missing event, wrong balance change, unequal bigints), so the passing results are not vacuous.

**One environment quirk.** On the first run one baseline test failed because Ganache estimates gas for `unpause()` as if it ran in the same second as `pause()`. It then gives too little gas for the first write to `_pausedTotal`, and the transaction runs out of gas. With a normal gas buffer the same calls succeed (the contract was re-checked directly with explicit gas limits), and the full suite passes. Hardhat estimates against the real next block, so this does not occur under `npx hardhat test`.

**Not covered by this run:** Touqeer's dispute tests (unchanged files, his own run), the deploy and seed scripts, and the frontend pages. Run `npx hardhat test` once on a machine with the toolchain to confirm everything together.

## Passing tests (each ran against both optimized and baseline)

**Lifecycle (`test/registry.test.ts`)**

- normal flows W1 proposes a lease, stores the lease-doc hash and emits the CID
- normal flows W2 tenant funds the exact deposit; the vault holds it in escrow
- normal flows W3 move-in report: landlord submits, tenant confirms, then it is locked
- normal flows W3 tenant can answer with a counter-report, which the landlord must then confirm
- normal flows Ended is derived from the end date without any transaction
- normal flows W4 landlord releases the full deposit; tenant withdraws it
- normal flows W5 + W6 landlord files a claim and the tenant accepts it
- normal flows W6 + W7 tenant disputes, the arbiter rules 60/40, the registry closes via markResolved
- normal flows the dispute snapshot covers the registry's evidence hashes
- normal flows W1 either party may cancel an unfunded proposal
- normal flows lease ids are sequential and leases are independent
- boundaries a claim equal to the deposit is allowed; deposit + 1 wei is rejected
- boundaries a claim at exactly the deadline second is accepted; one second later is rejected
- boundaries dispute at exactly the response deadline is accepted; one second later is rejected
- boundaries works with a 1 wei deposit
- boundaries accepts the largest uint96 deposit and rejects one wei more
- boundaries funding is refused once the end date has passed
- input and state validation rejects bad proposals
- input and state validation rejects the wrong msg.value
- input and state validation rejects out-of-order calls (wrong state)
- input and state validation S6 double release: a closed lease cannot be settled again
- input and state validation rejects invalid inspection input
- input and state validation move-in reports are only accepted during the lease
- input and state validation markResolved only accepts the resolver and only for a disputed lease
- unauthorized actions only the named tenant can fund
- unauthorized actions outsiders cannot cancel, inspect or confirm
- unauthorized actions only the landlord can release or file a claim (a tenant claim fails)
- unauthorized actions only the tenant can accept or dispute a claim
- unauthorized actions outsiders cannot trigger timeouts
- unauthorized actions only the admin can pause or unpause
- unauthorized actions every state-changing user call reverts while paused

**Security scenarios (`test/registry.security.test.ts`)**

- S2 inflated or late claim: landlord cannot claim more than the escrowed deposit
- S2 inflated or late claim: landlord cannot claim before the lease ends (while the tenant still lives there)
- S2 inflated or late claim: landlord cannot claim after the claim window, once the tenant may already have been refunded
- S2 inflated or late claim: landlord cannot file a second claim or raise the amount after filing
- S2 inflated or late claim: a claim needs evidence (a non-empty hash)
- S3 hostage and ghosting: silent landlord: tenant gets a full refund once the claim window passes, not before
- S3 hostage and ghosting: silent tenant: the claim stands once the response window passes, not before
- S3 hostage and ghosting: pause during the response window extends it: the tenant can still dispute after unpause
- S3 hostage and ghosting: pause during the claim window extends it for the landlord too
- S3 hostage and ghosting: timeouts cannot fire while paused
- S5 evidence swap (registry side): a confirmed move-in report can never be replaced
- S5 evidence swap (registry side): confirmation is bound to the exact hash the confirmer saw (no last-second swap)
- S5 evidence swap (registry side): no evidence can be added or confirmed once the claim is disputed

**Gas (`test/gas.registry.test.ts`)**: see `docs/gas/registry-gas.json` and section 6 of the report.

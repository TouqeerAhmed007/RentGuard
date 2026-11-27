# 9. Testing, deployment and results

*Authors: each member for their own suites (see section 10). Compiled by Kumail.*

## Automated tests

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

## Deployment and reproducibility

- **Local (demo network):** `npx hardhat node`, then `scripts/deploy.ts` deploys and wires all three contracts, grants `REGISTRY_CALLER_ROLE` to the registry and resolver, freezes the vault's caller list, registers the demo arbiters and writes addresses and ABIs to `frontend/src/contracts.json`. `scripts/seed-lease-demo.ts` and `scripts/seed-dashboard-demo.ts` create demo leases. The deploy and seed scripts were smoke-tested, and the bytecode at the deployed registry address was checked against the optimized build.
- **Sepolia:** the same script with production windows (7 / 5 / 10 days). It refuses to deploy test mocks to a public network and writes a public deployment record to `docs/deployments/`. Keys come only from a git-ignored `.env`; `.env.example` contains no secrets.
- **Off-chain services:** `docker compose up` starts the IPFS node and the indexer.
- **Rebuild instructions:** `README.md`, sections 1 to 5.

## Limitations of the testing

- The frontend has unit tests for its data layers; the pages themselves were checked by hand in a browser (see `docs/test-evidence/`), not by automated end-to-end tests.
- The gas figures are averages over 10 runs on a local network; real-network costs also depend on gas price, which is not part of the comparison.

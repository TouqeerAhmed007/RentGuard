# Noor: test evidence (DepositVault, attacks, gas, indexer, dashboard, balance)

## Files

| File | What it is |
|---|---|
| `test/vault.test.ts` | Vault unit tests: normal, boundary, failure, unauthorized, pause, freeze |
| `test/attacks.test.ts` | S1, S6, S7 against the real registry + resolver + vault |
| `test/helpers/vaultFixture.ts` | `vaultOnly` (vault alone) and `fullSystem` (all three real contracts, wired like `deploy.ts`) |
| `contracts/test-helpers/AttackerTenant.sol` | Malicious tenant contract: re-enters `withdraw`, rejects ETH, or calls `settle` from `receive()` |
| `contracts/test-helpers/VulnerableVault.sol` | Deliberately broken vault (pays before zeroing, no guard). Test-only, never deployed |

Every test runs against both `contracts/baseline/` and `contracts/optimized/`.

## Results (27 Nov 2026)

| Suite | Tests | Result |
|---|---:|---|
| `vault.test.ts` | 64 (32 x 2 variants) | all passing |
| `attacks.test.ts` | 25 (12 x 2 variants + 1 contrast) | all passing |
| `gas.vault.test.ts` (N4) | 2 (one per variant) | passing; writes `docs/gas/vault-gas.json` |
| `indexer.test.ts` (N6) | 16 | all passing; listener, idempotent replay, rebuild, redeploy/restart detection, every API route, RPC-down fallback |
| Whole project `npx hardhat test` | 281 | all passing |
| `frontend/src/__tests__/indexer.test.ts` (N8, `cd frontend && npm test`) | 9 | all passing; indexer mapping, chain fallback (down / HTTP 500), deadline rules at the exact boundary second, countdown format |
| `frontend/src/__tests__/balance.test.ts` (N9) | 5 | all passing; chain balance is the source of truth, indexer/chain mismatch warning, history rebuilt from vault events when the indexer is down |
| Browser check (27 Nov 2026) | | Balance page: tenant withdrew 1.0 ETH credited by lease #3, toast pending → confirmed with tx hash, history updated; landlord pressing *Accept and pay* in demo mode got a red `NotTenant` toast |

Coverage (`npx hardhat coverage`): both `DepositVault.sol` files at **100% lines and statements**, 96.7% (baseline) and 97.5% (optimized) branches.

**Mutation check.** Removing `nonReentrant` from the optimized `withdraw()` and moving `balanceOf[msg.sender] = 0` after the ETH transfer makes both optimized S1 reentrancy tests fail. The tests detect the bug they are written for.

## Scenario to test mapping

| Scenario | Mitigation | Tests |
|---|---|---|
| S1 reentrancy drain | CEI (zero before `call`) + `nonReentrant` | `S1 reentrancy drain` (3 tests per variant) + `S1 contrast` (drain succeeds on `VulnerableVault`: 6 ETH taken for a 1 ETH credit) |
| S6 double release / withdraw | Registry state moves to Closed first; vault zeroes escrow before crediting; a lease id can be locked once | `S6 double release and double withdraw` (4 per variant) |
| S7 bypass | `REGISTRY_CALLER_ROLE` on `lock` / `settle`; `freezeCallers()` after deploy; credits only to the recorded parties | `S7 bypassing the registry` (5 per variant) |

## How to run it yourself

From the `rentguard` folder (PowerShell, cmd or bash):

```bash
npm install                                    # first time only
npx hardhat compile
npx hardhat test test/vault.test.ts            # N2
npx hardhat test test/attacks.test.ts          # N3
npx hardhat test                               # everything (281)
npx hardhat coverage                           # coverage table, also writes coverage/index.html
npx hardhat test test/gas.vault.test.ts        # N4: vault gas, writes docs/gas/vault-gas.json
npx hardhat run scripts/gas-sheet.ts           # rebuilds docs/gas/gas-sheet.md and .csv from all *-gas.json
npx hardhat test test/indexer.test.ts          # N6: indexer (running it live: see indexer/README.md)
cd frontend && npm install && npm test         # frontend unit tests (43 passing, 4 skipped need a live node)
```

Only one scenario, for example the demo segment 5 reentrancy run:

```bash
npx hardhat test test/attacks.test.ts --grep "S1"
```

If `compile` fails with `getaddrinfo ENOTFOUND binaries.soliditylang.org` (no internet), use the bundled compiler:

```bash
# bash
USE_SOLCJS=true npx hardhat test
# PowerShell
$env:USE_SOLCJS="true"; npx hardhat test
```

See the protection fail on purpose (do not commit this): in `contracts/optimized/DepositVault.sol`, remove `nonReentrant` from `withdraw()` and move `balanceOf[msg.sender] = 0;` below the `call`. Then run `npx hardhat test test/attacks.test.ts --grep "S1"`: the two optimized S1 tests fail. Undo the change afterwards.

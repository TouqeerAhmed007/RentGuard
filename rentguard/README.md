# RentGuard: rental security-deposit escrow DApp

Blockchain Empowerment Project, Fall 2026. Team: **Kumail, Noor, Touqeer**.

A tenant's security deposit is held by a smart contract instead of the landlord. At the end of the lease the landlord either releases it or files a damage claim with evidence; the tenant accepts or disputes; an independent arbiter rules on disputes; and timeouts stop either side from stalling. Evidence files live on IPFS with only their hash on-chain, and an event indexer powers the dashboards.

| Layer | What | Owner |
|---|---|---|
| `LeaseRegistry` | Lease lifecycle (7 states), deadlines, evidence hashes | Kumail |
| `DepositVault` | Holds all ETH, credits shares, pull-payment `withdraw()` | Noor |
| `DisputeResolver` | Arbiter assignment, conflict checks, rulings | Touqeer |
| `RentGuardRoles` | Abstract base: roles, pause, reentrancy guard (inherited by all three) | Kumail |
| IPFS + integrity checks | Upload, hash, Verified / Tampered badges | Touqeer |
| Event indexer + REST API | SQLite, `/leases`, `/deadlines`, `/balances`, `/disputes` | Noor |
| Frontend | Lease pages (Kumail), wallet, Arbiter and Admin panels (Touqeer), dashboard, balance, toasts (Noor) | All |

Architecture and data map: [`docs/architecture.md`](docs/architecture.md). Report sections: [`docs/report/`](docs/report/). Gas sheet: [`docs/gas/gas-sheet.md`](docs/gas/gas-sheet.md). Security package: [`docs/report/section7-security.md`](docs/report/section7-security.md).

## Repository map

```
contracts/
  shared/            RentGuardRoles.sol (base), interfaces/
  baseline/          straightforward versions (gas "before")
  optimized/         optimized versions (gas "after", deployed)
  test-helpers/      mocks, AttackerTenant.sol, VulnerableVault.sol (tests only)
test/                Hardhat tests: lifecycle, security scenarios, attacks, gas, indexer
scripts/             deploy.ts, seed-lease-demo.ts, seed-dispute-demo.ts, gas-sheet.ts
indexer/             event listener + SQLite + REST API (see indexer/README.md)
frontend/            React + Vite + ethers v6 DApp
docs/                architecture, report sections, gas sheet, test evidence, deployments
docker-compose.yml   IPFS node + indexer
```

## Requirements

- **Node.js 22.5 or newer** (the indexer uses the built-in `node:sqlite`) and npm
- **MetaMask** browser extension
- **Docker Desktop** (optional: for IPFS uploads and the containerised indexer)

## 1. Install, compile, test

```bash
npm install
npx hardhat compile
npx hardhat test                    # 281 passing: contracts (both versions), security, attacks, gas, indexer
npx hardhat coverage                # coverage table + coverage/index.html
cd frontend && npm install && npm test && cd ..   # 43 passing, 4 skipped (need a live node)
```

No internet for the compiler download (`ENOTFOUND binaries.soliditylang.org`)? Use the bundled compiler: `USE_SOLCJS=true npx hardhat test` (PowerShell: `$env:USE_SOLCJS="true"; npx hardhat test`).

## 2. Run the demo locally

Four terminals in this folder:

```bash
npx hardhat node                                                  # 1: local chain (keep running)
npx hardhat run scripts/deploy.ts --network localhost             # 2: deploy + wire, writes frontend/src/contracts.json
npx hardhat run scripts/seed-lease-demo.ts --network localhost    # 2: demo leases: #1 Proposed, #2 Active, #3 Ended
#   or: npx hardhat run scripts/seed-dashboard-demo.ts --network localhost   (one lease in every state, for the key board)
npm run indexer                                                   # 3: indexer API on http://127.0.0.1:4000
cd frontend && npm run dev                                        # 4: open http://localhost:5173
```

Optional: `docker compose up -d ipfs` for evidence uploads (Kubo on ports 5001 / 8080), and `cp frontend/.env.example frontend/.env` to change the IPFS or indexer URLs.

**MetaMask setup (once).** Add a network: name `Hardhat Local`, RPC `http://127.0.0.1:8545`, chain ID `31337`, symbol `ETH`. Then import these Hardhat test accounts (Account menu → Add account → Import account):

| Account | Role in the demo | Private key (public Hardhat test key) |
|---|---|---|
| #0 | Admin | `0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80` |
| #1 | Landlord | `0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d` |
| #2 | Tenant | `0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a` |
| #3 | Arbiter | `0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6` |
| #4 | Arbiter | `0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a` |

These keys are published by Hardhat for everyone. Use them only on the local network and never send real ETH to them.

Demo windows on localhost are short: 2 min claim, 2 min response, 3 min arbitration. Every restart of `hardhat node` starts an empty chain: run deploy and seed again, and in MetaMask use Settings → Advanced → *Clear activity tab data* if transactions fail with a nonce error.

**Demo script (about 12 minutes)**

| Seg. | Presenter | What to show |
|---|---|---|
| 1 | Touqeer | Architecture; connect Admin, Landlord, Tenant; admin registers an arbiter; menus differ per role |
| 2 | Kumail | Landlord proposes a lease with a PDF on IPFS; tenant funds; move-in photos with Verified badge |
| 3 | Noor | *My leases* dashboard from the indexer with countdowns; lease ends; landlord files a claim; tenant disputes |
| 4 | Touqeer | Arbiter reviews evidence and rules 60 / 40; a tampered file shows the red badge |
| 5 | Noor | Both parties withdraw on *Balance*; `npx hardhat test test/attacks.test.ts --grep "S1"` (re-entrancy fails on the real vault, drains `VulnerableVault`); tenant tries *File claim* → `NotLandlord` toast |
| 6 | Kumail | Gas sheet: baseline vs optimized |

## 3. Docker (IPFS + indexer)

```bash
npx hardhat node                                         # on the host
npx hardhat run scripts/deploy.ts --network localhost
docker compose up -d --build
docker compose logs -f indexer
```

The indexer container reads the chain at `host.docker.internal:8545` and `frontend/src/contracts.json` through a read-only mount, and waits for both. If it keeps logging `Waiting for the chain`, start the node with `npx hardhat node --hostname 0.0.0.0`. `docker compose down -v` also deletes the indexer database and IPFS data.

## 4. Deploy to Sepolia

1. Create a **new, test-only** MetaMask account and get Sepolia ETH from a faucet (about 0.05 ETH is plenty).
2. Get a Sepolia RPC URL (Alchemy or Infura, free tier).
3. `cp .env.example .env` and fill in `SEPOLIA_RPC_URL`, `DEPLOYER_KEY` (that test account's private key) and `ARBITERS` (public addresses of the arbiter wallets, comma separated). `.env` is git-ignored: **never commit it**.
4. Deploy:
   ```bash
   npx hardhat run scripts/deploy.ts --network sepolia
   ```
   This uses production windows (7 / 5 / 10 days), refuses to deploy mocks, freezes the vault's caller list, writes `frontend/src/contracts.json` and saves public evidence (addresses, transaction hashes, blocks) to `docs/deployments/sepolia.json`. It prints optional `npx hardhat verify` commands (needs `ETHERSCAN_API_KEY`).
5. Indexer against Sepolia: `RPC_URL=<your Sepolia RPC> npm run indexer` (waits 2 confirmations by default), or put `INDEXER_RPC_URL=...` in `.env` for Docker.
6. Frontend: `cd frontend && npm run dev`, switch MetaMask to Sepolia. Transactions get Etherscan links in the toasts.

`Error HH100: Network sepolia doesn't exist` means `SEPOLIA_RPC_URL` or `DEPLOYER_KEY` is missing from `.env`.

## 5. Gas evaluation

```bash
npx hardhat test test/gas.registry.test.ts test/gas.dispute.test.ts test/gas.vault.test.ts   # writes docs/gas/*-gas.json
npx hardhat run scripts/gas-sheet.ts                                                        # builds docs/gas/gas-sheet.md and .csv
```

Same compiler (solc 0.8.24, optimizer 200 runs), network and scripted inputs for both versions; `receipt.gasUsed` averaged over 10 runs. Method and discussion: [`docs/report/section6-gas.md`](docs/report/section6-gas.md).

## 6. Evidence

| What | Where |
|---|---|
| Problem, roles, lifecycle, architecture | `docs/report/section1` to `section4` |
| Hybrid on-chain / off-chain design | `docs/report/section5-hybrid-design.md`, `indexer/README.md` |
| Gas | `docs/report/section6-gas.md`, `docs/gas/gas-sheet.md` |
| Security package (threat model, S1 to S8, negative tests, limitations) | `docs/report/section7-security.md` |
| Frontend | `docs/report/section8-frontend.md` |
| Testing, deployment and results | `docs/report/section9-testing-deployment.md` |
| Work distribution and contribution matrix | `docs/report/section10-work-distribution.md` |
| Limitations and future work | `docs/report/section11-limitations.md` |
| Test evidence per member | `docs/test-evidence/` |
| Deployment records | `docs/deployments/` (created by deploy on public networks) |

## Troubleshooting

| Problem | Fix |
|---|---|
| MetaMask "Unable to connect to …" | It is on another network (e.g. an old Ganache one). Switch to *Hardhat Local* |
| Balance shows 0 ETH in MetaMask | Wrong network selected, or the account was not imported with the keys above |
| Transaction fails with a nonce error after restarting the node | MetaMask → Settings → Advanced → *Clear activity tab data* |
| Dashboard badge says *Chain (indexer unavailable)* | `npm run indexer` is not running; the page still works from the chain |
| Terminal 1 only shows `eth_blockNumber` lines | Normal: the indexer and the dashboard are polling. The accounts were printed when the node started |
| Compiler download fails | Prefix Hardhat commands with `USE_SOLCJS=true` |

## Reused code

- **OpenZeppelin Contracts 5.x** (`AccessControl`, `Pausable`, `ReentrancyGuard`), MIT licence, inherited through `RentGuardRoles`.
- Tooling: Hardhat, ethers v6, React, Vite, Vitest, IPFS Kubo, Node.js `node:sqlite`.

Everything else (contracts, tests, attack contracts, indexer, frontend, scripts) is the team's original work. Never commit private keys, seed phrases or `.env`.

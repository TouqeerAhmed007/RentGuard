# RentGuard event indexer (Noor)

Node.js service that listens to the LeaseRegistry, DepositVault and DisputeResolver events, stores them in SQLite (Node's built-in `node:sqlite`, so there is no extra install) and serves them over a read-only REST API. The React dashboard uses it for speed. It is **never** used for authorization or for any decision about money, and when it is down the frontend reads the contracts directly.

```
contracts ──events──▶ listener.ts ──▶ SQLite (db.ts) ──▶ api.ts :4000 ──▶ frontend (VITE_INDEXER_URL)
                         ▲
frontend/src/contracts.json (addresses, ABIs, deployBlock), written by scripts/deploy.ts
```

| File | Role |
|---|---|
| `handlers/lease.ts` | LeaseRegistry events → `leases`, `evidence` (CIDs, O2) |
| `handlers/vault.ts` | DepositVault events → `escrows`, `credits`, `withdrawals` |
| `handlers/dispute.ts` | DisputeResolver events → `disputes`, `arbiters` (Touqeer) |
| `db.ts` | Opens SQLite, creates tables, `meta` (sync pointer) and a cross-contract `timeline` |
| `listener.ts` | Catch-up sync from `deployBlock`, then polling |
| `api.ts` | REST routes |
| `index.ts` | Entry point (`npm run indexer`); waits for the chain and for a deployment instead of exiting |
| `Dockerfile` | Container image used by `docker-compose.yml` |

## Run it

```bash
npx hardhat node                                              # terminal 1
npx hardhat run scripts/deploy.ts --network localhost         # terminal 2
npx hardhat run scripts/seed-lease-demo.ts --network localhost  # optional demo data
npm run indexer                                               # terminal 3
```

Then open, in a browser or with curl (tenant = Hardhat account #2):

```
http://127.0.0.1:4000/health
http://127.0.0.1:4000/leases?account=0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC
http://127.0.0.1:4000/leases/1
http://127.0.0.1:4000/deadlines?account=0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC
http://127.0.0.1:4000/balances/0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC
http://127.0.0.1:4000/arbiters
```

Tests: `npx hardhat test test/indexer.test.ts` (16 tests, real contracts).

### With Docker (N7)

`docker-compose.yml` runs the indexer next to Touqeer's IPFS node. The chain stays on your machine; the container reaches it at `host.docker.internal:8545` and reads `frontend/src/contracts.json` through a read-only mount, so a redeploy is picked up without rebuilding.

```bash
npx hardhat node                                         # terminal 1 (on the host)
npx hardhat run scripts/deploy.ts --network localhost    # terminal 2
docker compose up -d --build                             # IPFS + indexer
docker compose logs -f indexer                           # watch it sync
docker compose down                                      # stop (add -v to also delete the indexer DB and IPFS data)
```

The indexer waits for the chain and for `contracts.json`, so the order does not matter. If the logs keep saying `Waiting for the chain`, start the node with `npx hardhat node --hostname 0.0.0.0` so the container can reach it. For Sepolia, create a `.env` file next to `docker-compose.yml` with `INDEXER_RPC_URL=https://...` (and optionally `INDEXER_CONFIRMATIONS=2`); never put a private key there, the indexer only reads.

### Dashboard (N8)

`frontend/src/pages/MyLeases.tsx` (route `/leases`) reads `/leases`, `/deadlines`, `/balances/:account` and `/health` through `frontend/src/lib/indexer.ts`. The indexer URL is `VITE_INDEXER_URL` in `frontend/.env` (default `http://127.0.0.1:4000`). If the indexer does not answer within 3 s or returns an error, the page reads the contracts directly and shows a yellow **Chain (indexer unavailable)** badge instead of the green **Indexer · block N** one.

Settings (environment variables, all optional): `RPC_URL` (default `http://127.0.0.1:8545`), `CONTRACTS_JSON` (default `frontend/src/contracts.json`), `INDEXER_DB` (default `indexer/data/rentguard.sqlite`), `HOST` / `PORT` (default `127.0.0.1` / `4000`; use `HOST=0.0.0.0` in Docker), `POLL_MS` (2000), `CONFIRMATIONS` (0 on Hardhat, 2 elsewhere), `CHUNK_SIZE` (2000 blocks per `getLogs`), `CORS_ORIGIN` (`*`).

## Routes (GET only; amounts are wei as decimal strings)

| Route | Returns |
|---|---|
| `/health` | `lastBlock`, chain `head`, `lag`, whether the RPC is reachable |
| `/leases?account=0x..` | Leases where the account is landlord or tenant, with `role`, live `status` and deadlines |
| `/leases/:id` | The lease, its timeline across all three contracts, evidence hashes + CIDs, escrow, dispute |
| `/deadlines?account=0x..` | Running deadlines (lease end, claim window, response window, arbitration), soonest first, with `secondsLeft` in chain time |
| `/balances/:account` | `credited`, `withdrawn`, `available`, history |
| `/disputes?arbiter=0x..&status=open\|resolved` | Dispute list |
| `/disputes/:leaseId` | One dispute |
| `/arbiters` | Registered arbiters and whether active |

## Trust and failure handling

| Question | Handling |
|---|---|
| Is the indexer trusted? | No. Read-only GET API, no keys, never used for permissions or money. Every row comes from on-chain logs. |
| Wrong status from events? | Lease status and deadlines come live from `getLease()` ("Ended" is never emitted; pauses move deadlines). If the RPC is unreachable, the last event's status is returned with `"live": false`. |
| Database lost or corrupted? | Delete `indexer/data/` and restart: it rebuilds from `deployBlock`. Replaying the same events changes nothing (inserts are keyed by tx hash + log index; updates only apply newer events). |
| Redeploy or `hardhat node` restart? | The DB stores chain id, contract addresses, `deployBlock` and the hash of the last synced block. If any of these no longer match, it resets and rebuilds. A redeploy while running is picked up from `contracts.json` automatically. |
| Reorg on Sepolia? | Only blocks with `CONFIRMATIONS` (default 2) confirmations are read; a reorg past that is caught by the block-hash check. |
| RPC log limits? | Logs are read in `CHUNK_SIZE`-block ranges, each applied in one SQLite transaction. |
| Wrong network? | Refuses to start if the RPC's chain id differs from `contracts.json`. |

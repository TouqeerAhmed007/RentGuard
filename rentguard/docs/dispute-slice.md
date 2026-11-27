# Touqeer's slice: how to run and verify

```bash
npm install                      # root (Hardhat)
npx hardhat test                 # 84 tests: dispute, S4/S5/S8, gas, indexer replay
npx hardhat coverage             # 100% lines on both DisputeResolver versions
cd frontend && npm install && npm test   # 24 tests: IPFS integrity, encryption, slider maths
```
On a network that blocks the Solidity compiler download, prefix Hardhat commands with `USE_SOLCJS=true`.

**Run the dispute flow in the browser (mocks until the real contracts merge)**
```bash
docker compose up -d ipfs
npx hardhat node
npx hardhat run scripts/deploy.ts --network localhost
npx hardhat run scripts/seed-dispute-demo.ts --network localhost
cd frontend && cp .env.example .env && npm run dev
```
Import Hardhat accounts #0 (admin) and #3/#4 (arbiters) into MetaMask. Then `RG_INTEGRATION=1 npx vitest run` in `frontend/` checks the helpers against that chain.

**Gas (resolve row of the sheet).** `docs/gas/dispute-gas.json` is written by `test/gas.dispute.test.ts`, averaged over 10 runs with solc 0.8.24, optimizer on at 200 runs. These numbers include the mock vault and registry calls. Re-run the test once the real contracts are wired and copy the new numbers into the sheet.

**Design decisions beyond the plan (defend these in the viva)**
* A dispute ID is the lease ID, since one dispute per lease means no counter and one less mapping.
* The landlord share is capped at the claimed amount, not just the deposit, so an arbiter can't award more than was asked.
* Reassignment is open to the admin and to either party, but only when the dispute is stalled: the window has passed, the arbiter was removed, or no arbiter exists. Nobody picks the arbiter. If none is eligible, the dispute waits unassigned instead of reverting, so the tenant can still dispute.
* `ARBITER_ROLE` and `REGISTRY_CALLER_ROLE` can only change through `registerArbiter`/`removeArbiter` and the one-shot `setRegistry`. Direct `grantRole` is blocked, admins can't be arbiters, and the arbiter list is capped at 32 so the assignment loop can't be made to run out of gas (S8).
* An evidence digest is snapshotted when a dispute opens (S5).

**Known limitations**
* Round robin is predictable. A tenant who watches the rotation pointer could time a dispute to land on a friendly arbiter. Commit-reveal or Chainlink VRF assignment is future work.
* A compromised admin can still remove every arbiter, which freezes open disputes (no funds move), or register colluding arbiters. Staked or DAO-chosen arbiters are future work.
* An arbiter who misses the deadline can still rule until someone reassigns. This is intentional for liveness.

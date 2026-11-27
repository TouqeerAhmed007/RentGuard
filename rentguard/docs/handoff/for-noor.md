# For Noor: what DepositVault, the indexer and deploy need from my side

**DepositVault** (`contracts/shared/interfaces/IDepositVault.sol`):
* `lock(leaseId, landlord, tenant)` records both parties, so `settle()` can only ever credit those two, whoever the caller is.
* `settle(leaseId, toLandlord, toTenant)` must require `REGISTRY_CALLER_ROLE` (granted to both the registry and the resolver) and `toLandlord + toTenant == escrowOf(leaseId)`. Zero the escrow before crediting. My resolver relies on that sum check as a second line of defence.
* `escrowOf(leaseId)` is a view. `MockDepositVault` in `contracts/test-helpers` shows the behaviour my tests assume.

**Indexer.** `indexer/handlers/dispute.ts` has the SQLite schema and an idempotent `handleDisputeEvent(db, event)` for all DisputeResolver events, tested by replaying real events twice (`test/indexer.dispute.test.ts`). Please route DisputeResolver logs to it. Suggested routes are `GET /disputes?arbiter=&status=open`, `GET /disputes/:leaseId` and `GET /arbiters`.

**Deploy.** `scripts/deploy.ts` is your file. I filled in the resolver deployment and wiring via `scripts/lib/dispute.ts`, plus a mock fallback so the frontend runs before the real contracts land. The order is: vault, then resolver(admin, vault, arbitrationWindow), then registry, then `resolver.setRegistry(registry)` (one-shot), then grant `REGISTRY_CALLER_ROLE` on the vault to both the resolver and the registry, then register demo arbiters. It writes `frontend/src/contracts.json` with `deployBlock`, which my panels use as the log query start. Please keep that field.

**Docker.** `docker-compose.yml` already has the Kubo service with CORS set for the Vite dev server. Add the indexer service under it.

**TxToast.** `frontend/src/components/TxToast.tsx` is a minimal version so my panels work now. Restyle it freely, but keep `useTxNotify()` and the `TxStatus` shape from `lib/tx.ts`, which also decodes custom errors against all three ABIs.

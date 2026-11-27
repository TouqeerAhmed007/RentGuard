// OWNER: Noor. Indexer entry point.
//
//   npx hardhat node                                       # terminal 1
//   npx hardhat run scripts/deploy.ts --network localhost  # terminal 2
//   npm run indexer                                        # terminal 3
//
// Environment (all optional):
//   RPC_URL        default http://127.0.0.1:8545
//   CONTRACTS_JSON default frontend/src/contracts.json (written by deploy.ts)
//   INDEXER_DB     default indexer/data/rentguard.sqlite (delete it to force a rebuild)
//   HOST / PORT    default 127.0.0.1 / 4000 (use HOST=0.0.0.0 inside Docker)
//   POLL_MS        default 2000
//   CONFIRMATIONS  default 0 on chain 31337, 2 otherwise
//   CHUNK_SIZE     default 2000 blocks per getLogs call
//   CORS_ORIGIN    default *
import * as fs from "fs";
import * as path from "path";
import { JsonRpcProvider } from "ethers";
import { openDb } from "./db";
import { Listener, fingerprint, type Deployment } from "./listener";
import { createApi } from "./api";

const root = path.join(__dirname, "..");
const env = process.env;
const RPC_URL = env.RPC_URL ?? "http://127.0.0.1:8545";
const CONTRACTS_JSON = path.resolve(root, env.CONTRACTS_JSON ?? "frontend/src/contracts.json");
const DB_FILE = path.resolve(root, env.INDEXER_DB ?? "indexer/data/rentguard.sqlite");
const HOST = env.HOST ?? "127.0.0.1";
const PORT = Number(env.PORT ?? 4000);
const POLL_MS = Number(env.POLL_MS ?? 2000);
const CHUNK_SIZE = Number(env.CHUNK_SIZE ?? 2000);

const log = (m: string) => console.log(`[indexer ${new Date().toISOString().slice(11, 19)}] ${m}`);

function readDeployment(): Deployment {
  const dep = JSON.parse(fs.readFileSync(CONTRACTS_JSON, "utf8"));
  if (!dep.LeaseRegistry?.address) throw new Error(`${CONTRACTS_JSON} has no addresses. Run: npx hardhat run scripts/deploy.ts --network localhost`);
  return dep;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Keep retrying `fn` (deploy not run yet, chain not started yet), logging the reason once per change. */
async function until<T>(what: string, fn: () => Promise<T> | T): Promise<T> {
  let last = "";
  for (;;) {
    try { return await fn(); } catch (e: any) {
      const msg = e?.shortMessage ?? e?.message ?? String(e);
      if (msg !== last) { log(`Waiting for ${what}: ${msg}`); last = msg; }
      await sleep(POLL_MS);
    }
  }
}

async function main() {
  const provider = new JsonRpcProvider(RPC_URL, undefined, { staticNetwork: true, polling: true });
  const db = openDb(DB_FILE);
  // In Docker the indexer may start before the chain or before deploy.ts has run: wait instead of exiting.
  let dep = await until("contracts.json with deployed addresses", readDeployment);
  const confirmations = () => Number(env.CONFIRMATIONS || (Number(dep.chainId) === 31337 ? 0 : 2));

  let listener = new Listener(db, provider, dep, { chunkSize: CHUNK_SIZE, confirmations: confirmations(), log });
  await until(`the chain at ${RPC_URL}`, () => listener.init());
  let server = createApi(db, dep, { provider, corsOrigin: env.CORS_ORIGIN });
  server.listen(PORT, HOST, () => log(`API on http://${HOST}:${PORT}  (chain ${dep.chainId}, RPC ${RPC_URL}, DB ${path.relative(root, DB_FILE)})`));
  listener.start(POLL_MS);

  // Redeploy while running: deploy.ts rewrites contracts.json, so restart the
  // listener and API on the new addresses (the DB rebuilds itself).
  fs.watchFile(CONTRACTS_JSON, { interval: 1000 }, async () => {
    try {
      const next = readDeployment();
      if (fingerprint(next) === fingerprint(dep)) return;
      log("contracts.json changed: switching to the new deployment.");
      listener.stop();
      dep = next;
      listener = new Listener(db, provider, dep, { chunkSize: CHUNK_SIZE, confirmations: confirmations(), log });
      await listener.init();
      server.close();
      server = createApi(db, dep, { provider, corsOrigin: env.CORS_ORIGIN });
      server.listen(PORT, HOST);
      listener.start(POLL_MS);
    } catch (e: any) { log(`Could not reload contracts.json: ${e.message}`); }
  });

  const shutdown = () => { log("Stopping."); listener.stop(); fs.unwatchFile(CONTRACTS_JSON); server.close(); db.close(); process.exit(0); };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((e) => { console.error(`[indexer] ${e.message ?? e}`); process.exit(1); });

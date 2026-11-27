// OWNER: Noor. Skeleton by Touqeer with the DisputeResolver wiring filled in;
// registry wiring by Kumail (marked). Deploys and wires all three contracts and
// writes addresses + ABIs to frontend/src/contracts.json.
//
// Local demo (2 / 2 / 3 minute windows, demo arbiters = Hardhat accounts #3, #4):
//   npx hardhat node
//   npx hardhat run scripts/deploy.ts --network localhost
//
// Sepolia (7 / 5 / 10 day windows; see README "Deploy to Sepolia"):
//   .env: SEPOLIA_RPC_URL, DEPLOYER_KEY (test-only key), ARBITERS=0x..,0x..
//   npx hardhat run scripts/deploy.ts --network sepolia
//
// On a public network the script refuses to fall back to the test mocks, checks
// the deployer has ETH for gas, and saves a deployment record (addresses,
// transaction hashes, block) to docs/deployments/<network>.json as evidence.
// No key or RPC URL is ever written to any file.
import hre, { ethers, network } from "hardhat";
import * as fs from "fs";
import * as path from "path";
import { deployDisputeResolver, wireDisputeResolver, registerArbiters } from "./lib/dispute";

// DEPLOY_MODE=production on localhost rehearses the Sepolia path locally.
const DEMO = (network.name === "localhost" || network.name === "hardhat") && process.env.DEPLOY_MODE !== "production";
const WINDOWS = DEMO
  ? { claim: 2 * 60, response: 2 * 60, arbitration: 3 * 60 }
  : { claim: 7 * 86400, response: 5 * 86400, arbitration: 10 * 86400 };

async function has(name: string) {
  try { await ethers.getContractFactory(name); return true; } catch { return false; }
}

// Kumail: baseline and optimized versions share a contract name, so a bare
// name is ambiguous (HH701) and has() would silently fall back to the mocks.
// Always look contracts up by fully qualified name, optimized first.
async function firstAvailable(...names: string[]) {
  for (const n of names) if (await has(n)) return n;
  return null;
}
const REGISTRY_FQN = "contracts/optimized/LeaseRegistry.sol:LeaseRegistry";
const VAULT_NAMES = ["contracts/optimized/DepositVault.sol:DepositVault", "contracts/DepositVault.sol:DepositVault", "DepositVault"];

/** Comma-separated ARBITERS from .env, validated. */
function arbitersFromEnv(): string[] {
  const list = (process.env.ARBITERS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  for (const a of list) if (!ethers.isAddress(a)) throw new Error(`ARBITERS contains an invalid address: ${a}`);
  return list;
}

async function main() {
  const signers = await ethers.getSigners();
  const admin = signers[0];
  if (!admin) throw new Error(`No deployer account for network "${network.name}". Set DEPLOYER_KEY in .env (see .env.example).`);
  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  const balance = await ethers.provider.getBalance(admin.address);
  console.log(`Network ${network.name} (chain ${chainId}), deployer ${admin.address}, balance ${ethers.formatEther(balance)} ETH, ${DEMO ? "demo" : "production"} windows`);
  if (balance === 0n) throw new Error("The deployer has no ETH for gas. On Sepolia, get test ETH from a faucet for the address above.");

  // Validate .env input before spending any gas.
  const envArbiters = DEMO ? [] : arbitersFromEnv();

  const startBlock = await ethers.provider.getBlockNumber();
  const vaultName = await firstAvailable(...VAULT_NAMES);
  const realVault = vaultName !== null;
  const realRegistry = await has(REGISTRY_FQN);
  if (!DEMO && (!realVault || !realRegistry)) {
    throw new Error("Refusing to deploy test mocks to a public network: DepositVault or LeaseRegistry is missing. Run npx hardhat compile.");
  }
  if (!realVault) console.warn("DepositVault not found: deploying MockDepositVault.");
  if (!realRegistry) console.warn("LeaseRegistry not found: deploying MockLeaseRegistry (dispute slice only).");

  const txs: Record<string, string> = {};
  const record = (name: string, c: any) => { const h = c.deploymentTransaction?.()?.hash; if (h) txs[name] = h; };

  // ---- Noor: DepositVault -------------------------------------------------
  const vault: any = realVault
    ? await ethers.deployContract(vaultName!, [admin.address]) // Noor: constructor is DepositVault(admin)
    : await ethers.deployContract("MockDepositVault");
  await vault.waitForDeployment();
  record("DepositVault", vault);
  const allowVaultCaller = async (addr: string) => realVault
    ? (await vault.grantRole(await vault.REGISTRY_CALLER_ROLE(), addr)).wait()
    : (await vault.setCaller(addr, true)).wait();

  // ---- Touqeer: DisputeResolver ------------------------------------------
  const resolver: any = await deployDisputeResolver(hre, admin.address, await vault.getAddress(), WINDOWS.arbitration);
  record("DisputeResolver", resolver);

  // ---- Kumail: LeaseRegistry ----------------------------------------------
  // Constructor confirmed by Kumail: (admin, vault, resolver, claimWindow, responseWindow).
  const registry: any = realRegistry
    ? await ethers.deployContract(REGISTRY_FQN, [admin.address, await vault.getAddress(), await resolver.getAddress(), WINDOWS.claim, WINDOWS.response])
    : await ethers.deployContract("MockLeaseRegistry");
  await registry.waitForDeployment();
  record("LeaseRegistry", registry);

  await wireDisputeResolver(
    resolver,
    await registry.getAddress(),
    allowVaultCaller,
    async (r) => realRegistry ? undefined /* resolver passed in constructor */ : (await registry.setResolver(r)).wait(),
  );
  // The registry calls vault.lock (funding) and vault.settle (release, claim, timeouts).
  if (realRegistry) await allowVaultCaller(await registry.getAddress());
  // Noor: lock the caller list so a stolen admin key can never whitelist
  // another address to call settle() (S8). Irreversible; do it last.
  if (realVault) await (await vault.freezeCallers()).wait();

  // Arbiters: Hardhat accounts #3 and #4 in the demo; ARBITERS from .env otherwise.
  const arbiters = DEMO ? [signers[3].address, signers[4].address] : envArbiters;
  if (arbiters.length) await registerArbiters(resolver, arbiters);
  else console.warn("No ARBITERS set: register arbiters later from the Admin panel, or disputes cannot be assigned.");

  const art = async (c: any, name: string) => ({ address: await c.getAddress(), abi: JSON.parse(c.interface.formatJson()), contract: name });
  const out = {
    chainId,
    deployBlock: startBlock,
    mocks: !realVault && !realRegistry, // seed-dispute-demo needs both mocks
    windows: WINDOWS,
    DisputeResolver: await art(resolver, "DisputeResolver"),
    LeaseRegistry: await art(registry, realRegistry ? "LeaseRegistry" : "MockLeaseRegistry"),
    DepositVault: await art(vault, realVault ? "DepositVault" : "MockDepositVault"),
  };
  const file = path.join(__dirname, "../frontend/src/contracts.json");
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  console.log(`Deployed on chain ${chainId}. Addresses and ABIs written to ${path.relative(process.cwd(), file)}`);
  console.table({ resolver: out.DisputeResolver.address, registry: out.LeaseRegistry.address, vault: out.DepositVault.address });

  // Evidence for the report: public data only (addresses, tx hashes, blocks).
  if (!DEMO || process.env.DEPLOY_RECORD === "true") {
    const rec = {
      network: network.name, chainId, deployedAt: new Date().toISOString(), deployer: admin.address,
      deployBlock: startBlock, endBlock: await ethers.provider.getBlockNumber(), windowsSeconds: WINDOWS,
      contracts: {
        DepositVault: { address: out.DepositVault.address, tx: txs.DepositVault, constructorArgs: [admin.address] },
        DisputeResolver: { address: out.DisputeResolver.address, tx: txs.DisputeResolver, constructorArgs: [admin.address, out.DepositVault.address, WINDOWS.arbitration] },
        LeaseRegistry: { address: out.LeaseRegistry.address, tx: txs.LeaseRegistry, constructorArgs: [admin.address, out.DepositVault.address, out.DisputeResolver.address, WINDOWS.claim, WINDOWS.response] },
      },
      arbiters,
      callersFrozen: realVault,
    };
    const dir = path.join(__dirname, "../docs/deployments");
    fs.mkdirSync(dir, { recursive: true });
    const recFile = path.join(dir, `${network.name}.json`);
    fs.writeFileSync(recFile, JSON.stringify(rec, null, 2));
    console.log(`Deployment record written to ${path.relative(process.cwd(), recFile)}`);
    if (network.name === "sepolia") {
      console.log("\nOptional, verify the source on Etherscan (needs ETHERSCAN_API_KEY in .env):");
      for (const [name, c] of Object.entries(rec.contracts)) {
        // --contract is needed because baseline/ and optimized/ share contract names.
        console.log(`  npx hardhat verify --network sepolia --contract contracts/optimized/${name}.sol:${name} ${c.address} ${c.constructorArgs.join(" ")}`);
      }
    }
  }
}

main().catch((e) => { console.error(e.message ?? e); process.exitCode = 1; });

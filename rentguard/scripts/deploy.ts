// OWNER: Noor. Skeleton by Touqeer with the DisputeResolver wiring filled in.
// Until LeaseRegistry and DepositVault are merged it deploys the test mocks so
// the frontend (Arbiter and Admin panels) can be run end to end.
//
//   npx hardhat node
//   npx hardhat run scripts/deploy.ts --network localhost
import hre, { ethers, network } from "hardhat";
import * as fs from "fs";
import * as path from "path";
import { deployDisputeResolver, wireDisputeResolver, registerArbiters } from "./lib/dispute";

const DEMO = network.name === "localhost" || network.name === "hardhat";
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

async function main() {
  const [admin, , , arb1, arb2] = await ethers.getSigners();
  const startBlock = await ethers.provider.getBlockNumber();
  const vaultName = await firstAvailable(...VAULT_NAMES);
  const realVault = vaultName !== null;
  const realRegistry = await has(REGISTRY_FQN);
  if (!realVault) console.warn("DepositVault not found: deploying MockDepositVault.");
  if (!realRegistry) console.warn("LeaseRegistry not found: deploying MockLeaseRegistry (dispute slice only).");

  // ---- Noor: DepositVault -------------------------------------------------
  const vault: any = realVault
    ? await ethers.deployContract(vaultName!, [admin.address]) // TODO(Noor): confirm constructor
    : await ethers.deployContract("MockDepositVault");
  await vault.waitForDeployment();
  const allowVaultCaller = async (addr: string) => realVault
    ? (await vault.grantRole(await vault.REGISTRY_CALLER_ROLE(), addr)).wait()
    : (await vault.setCaller(addr, true)).wait();

  // ---- Touqeer: DisputeResolver ------------------------------------------
  const resolver: any = await deployDisputeResolver(hre, admin.address, await vault.getAddress(), WINDOWS.arbitration);

  // ---- Kumail: LeaseRegistry ----------------------------------------------
  // Constructor confirmed by Kumail: (admin, vault, resolver, claimWindow, responseWindow).
  const registry: any = realRegistry
    ? await ethers.deployContract(REGISTRY_FQN, [admin.address, await vault.getAddress(), await resolver.getAddress(), WINDOWS.claim, WINDOWS.response])
    : await ethers.deployContract("MockLeaseRegistry");
  await registry.waitForDeployment();

  await wireDisputeResolver(
    resolver,
    await registry.getAddress(),
    allowVaultCaller,
    async (r) => realRegistry ? undefined /* resolver passed in constructor */ : (await registry.setResolver(r)).wait(),
  );
  // The registry calls vault.lock (funding) and vault.settle (release, claim, timeouts).
  if (realRegistry) await allowVaultCaller(await registry.getAddress());

  if (DEMO) await registerArbiters(resolver, [arb1.address, arb2.address]);

  const chainId = Number((await ethers.provider.getNetwork()).chainId);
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
}

main().catch((e) => { console.error(e); process.exitCode = 1; });

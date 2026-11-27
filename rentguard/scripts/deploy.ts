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

async function main() {
  const [admin, , , arb1, arb2] = await ethers.getSigners();
  const startBlock = await ethers.provider.getBlockNumber();
  const useReal = (await has("LeaseRegistry")) && (await has("DepositVault"));
  if (!useReal) console.warn("LeaseRegistry/DepositVault not found: deploying mocks (dispute slice only).");

  // ---- Noor: DepositVault -------------------------------------------------
  const vault: any = useReal
    ? await ethers.deployContract("DepositVault", [admin.address]) // TODO(Noor): confirm constructor
    : await ethers.deployContract("MockDepositVault");
  await vault.waitForDeployment();

  // ---- Touqeer: DisputeResolver ------------------------------------------
  const resolver: any = await deployDisputeResolver(hre, admin.address, await vault.getAddress(), WINDOWS.arbitration);

  // ---- Kumail: LeaseRegistry ----------------------------------------------
  const registry: any = useReal
    ? await ethers.deployContract("LeaseRegistry", [admin.address, await vault.getAddress(), await resolver.getAddress(), WINDOWS.claim, WINDOWS.response]) // TODO(Kumail): confirm constructor
    : await ethers.deployContract("MockLeaseRegistry");
  await registry.waitForDeployment();

  await wireDisputeResolver(
    resolver,
    await registry.getAddress(),
    async (r) => useReal
      ? (await vault.grantRole(await vault.REGISTRY_CALLER_ROLE(), r)).wait()
      : (await vault.setCaller(r, true)).wait(),
    async (r) => useReal ? undefined /* resolver passed in constructor */ : (await registry.setResolver(r)).wait(),
  );
  if (useReal) {
    // TODO(Noor): the registry also needs REGISTRY_CALLER_ROLE on the vault for lock/settle.
    await (await vault.grantRole(await vault.REGISTRY_CALLER_ROLE(), await registry.getAddress())).wait();
  }

  if (DEMO) await registerArbiters(resolver, [arb1.address, arb2.address]);

  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  const art = async (c: any, name: string) => ({ address: await c.getAddress(), abi: JSON.parse(c.interface.formatJson()), contract: name });
  const out = {
    chainId,
    deployBlock: startBlock,
    mocks: !useReal,
    DisputeResolver: await art(resolver, "DisputeResolver"),
    LeaseRegistry: await art(registry, useReal ? "LeaseRegistry" : "MockLeaseRegistry"),
    DepositVault: await art(vault, useReal ? "DepositVault" : "MockDepositVault"),
  };
  const file = path.join(__dirname, "../frontend/src/contracts.json");
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  console.log(`Deployed on chain ${chainId}. Addresses and ABIs written to ${path.relative(process.cwd(), file)}`);
  console.table({ resolver: out.DisputeResolver.address, registry: out.LeaseRegistry.address, vault: out.DepositVault.address });
}

main().catch((e) => { console.error(e); process.exitCode = 1; });

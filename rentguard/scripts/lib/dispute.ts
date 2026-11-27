// OWNER: Touqeer. Deployment and wiring for DisputeResolver, called from scripts/deploy.ts.
import type { HardhatRuntimeEnvironment } from "hardhat/types";

export const DISPUTE_FQN = "contracts/optimized/DisputeResolver.sol:DisputeResolver";

export async function deployDisputeResolver(hre: HardhatRuntimeEnvironment, admin: string, vault: string, arbitrationWindow: number) {
  const resolver = await hre.ethers.deployContract(DISPUTE_FQN, [admin, vault, arbitrationWindow]);
  await resolver.waitForDeployment();
  return resolver;
}

/**
 * Wiring the resolver needs from the other two contracts:
 *  1. resolver.setRegistry(registry)            -> registry may call openDispute (one-shot)
 *  2. vault grants REGISTRY_CALLER_ROLE to resolver -> resolver may call settle
 *  3. registry learns the resolver address      -> disputeClaim() calls openDispute, markResolved checks msg.sender
 * Steps 2 and 3 use functions Noor and Kumail own; pass them in so this file
 * does not guess their names.
 */
export async function wireDisputeResolver(
  resolver: any,
  registryAddress: string,
  grantVaultCaller: (resolverAddress: string) => Promise<unknown>,
  setRegistryResolver: (resolverAddress: string) => Promise<unknown>,
) {
  const addr = await resolver.getAddress();
  await (await resolver.setRegistry(registryAddress)).wait();
  await grantVaultCaller(addr);
  await setRegistryResolver(addr);
}

export async function registerArbiters(resolver: any, arbiters: string[]) {
  for (const a of arbiters) await (await resolver.registerArbiter(a)).wait();
}

// OWNER: Touqeer. Loads addresses and ABIs written by scripts/deploy.ts
// (frontend/src/contracts.json) and builds typed-enough contract handles.
import { Contract, type ContractRunner, type InterfaceAbi } from "ethers";
import deployment from "../contracts.json";

export interface Deployed { address: string; abi: InterfaceAbi }
export interface Deployment {
  chainId: number;
  deployBlock?: number;
  DisputeResolver?: Deployed;
  LeaseRegistry?: Deployed;
  DepositVault?: Deployed;
}

export const DEPLOYMENT = deployment as unknown as Deployment;

export const SUPPORTED_CHAINS: Record<number, { name: string; rpc?: string; explorer?: string }> = {
  31337: { name: "Hardhat local", rpc: "http://127.0.0.1:8545" },
  11155111: { name: "Sepolia", rpc: "https://rpc.sepolia.org", explorer: "https://sepolia.etherscan.io" },
};

export type ContractName = "DisputeResolver" | "LeaseRegistry" | "DepositVault";

export function getContract(name: ContractName, runner: ContractRunner): Contract | null {
  const d = DEPLOYMENT[name];
  if (!d?.address) return null;
  return new Contract(d.address, d.abi, runner);
}

export const EVIDENCE_KINDS = ["Lease document", "Move-in report", "Move-out report", "Claim evidence"] as const;

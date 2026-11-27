// Shared transaction helper used by Touqeer's panels. Noor owns the toast UI
// (components/TxToast.tsx); this only produces the status updates it shows.
import type { Contract, ContractTransactionResponse } from "ethers";
import { DEPLOYMENT, SUPPORTED_CHAINS } from "./contracts";

export type TxStatus =
  | { kind: "pending"; label: string; hash?: string }
  | { kind: "confirmed"; label: string; hash: string; explorer?: string }
  | { kind: "failed"; label: string; error: string };

/** Turns a revert into a readable message using every known contract ABI. */
export function decodeError(err: any, contracts: (Contract | null)[]): string {
  if (err?.code === "ACTION_REJECTED" || err?.info?.error?.code === 4001) return "Rejected in wallet";
  const data: string | undefined = err?.data ?? err?.info?.error?.data?.data ?? err?.info?.error?.data ?? err?.error?.data;
  if (typeof data === "string" && data.startsWith("0x") && data.length >= 10) {
    for (const c of contracts) {
      try {
        const parsed = c?.interface.parseError(data);
        if (parsed) return parsed.args.length ? `${parsed.name}(${parsed.args.join(", ")})` : parsed.name;
      } catch { /* not this ABI */ }
    }
  }
  if (err?.reason) return err.reason;
  if (err?.shortMessage) return err.shortMessage;
  return err?.message ?? "Transaction failed";
}

export async function runTx(
  label: string,
  send: () => Promise<ContractTransactionResponse>,
  notify: (s: TxStatus) => void,
  abis: (Contract | null)[] = [],
): Promise<boolean> {
  notify({ kind: "pending", label });
  try {
    const tx = await send();
    notify({ kind: "pending", label, hash: tx.hash });
    await tx.wait();
    const base = SUPPORTED_CHAINS[DEPLOYMENT.chainId]?.explorer;
    notify({ kind: "confirmed", label, hash: tx.hash, explorer: base ? `${base}/tx/${tx.hash}` : undefined });
    return true;
  } catch (e) {
    notify({ kind: "failed", label, error: decodeError(e, abis) });
    return false;
  }
}

// Runs only with RG_INTEGRATION=1 against `npx hardhat node` after
// scripts/deploy.ts and scripts/seed-dispute-demo.ts (mock deployment).
import { describe, it, expect } from "vitest";
import { JsonRpcProvider, parseEther } from "ethers";
import { getContract } from "../lib/contracts";
import { assignedDisputes, openDisputes, loadEvidence, getDispute, DisputeStatus } from "../lib/disputes";
import { runTx, decodeError, type TxStatus } from "../lib/tx";

const run = process.env.RG_INTEGRATION === "1" ? describe : describe.skip;

run("frontend helpers against a live local chain", () => {
  const provider = new JsonRpcProvider("http://127.0.0.1:8545");

  it("finds the disputes assigned to each arbiter and all open ones", async () => {
    const [arb1, arb2] = [(await provider.getSigner(3)).address, (await provider.getSigner(4)).address];
    const resolver = getContract("DisputeResolver", provider)!;
    expect((await assignedDisputes(resolver, arb1)).map((d) => d.leaseId)).toEqual([1n]);
    expect((await assignedDisputes(resolver, arb2)).map((d) => d.leaseId)).toEqual([2n]);
    expect((await openDisputes(resolver)).length).toBe(2);
  });

  it("loads the four evidence hashes for a lease", async () => {
    const registry = getContract("LeaseRegistry", provider)!;
    const ev = await loadEvidence(registry, 1n);
    expect(ev).toHaveLength(4);
    expect(ev.every((e) => e.hash !== "0x" + "0".repeat(64))).toBe(true);
  });

  it("decodes a custom error when the wrong arbiter rules, then the right one rules", async () => {
    const wrong = getContract("DisputeResolver", await provider.getSigner(4))!;
    const updates: TxStatus[] = [];
    const ok = await runTx("ruling", () => wrong.resolve(1n, 0n), (s) => updates.push(s), [wrong]);
    expect(ok).toBe(false);
    const last = updates[updates.length - 1];
    expect(last.kind === "failed" && last.error).toBe("NotAssignedArbiter");

    const right = getContract("DisputeResolver", await provider.getSigner(3))!;
    expect(await runTx("ruling", () => right.resolve(1n, parseEther("0.6")), () => {}, [right])).toBe(true);
    expect((await getDispute(right, 1n)).status).toBe(DisputeStatus.Resolved);
  });

  it("decodeError falls back to a message for non-revert errors", () => {
    expect(decodeError({ code: "ACTION_REJECTED" }, [])).toBe("Rejected in wallet");
    expect(decodeError({ shortMessage: "boom" }, [])).toBe("boom");
  });
});

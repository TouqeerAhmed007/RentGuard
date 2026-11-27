// OWNER: Touqeer. For Kumail's Lease Detail page: shows the dispute for a lease
// and lets the landlord or tenant request a new arbiter once it has stalled.
// Usage: <DisputeStatusCard leaseId={id} /> when the lease state is Disputed or Closed.
import { useCallback, useEffect, useMemo, useState } from "react";
import { formatEther } from "ethers";
import { useWallet } from "../wallet/WalletContext";
import { getContract } from "../lib/contracts";
import { getDispute, isStalled, DisputeStatus, type Dispute } from "../lib/disputes";
import { runTx } from "../lib/tx";
import { useTxNotify } from "./TxToast";
import { Badge, short } from "./RoleRouter";
import { Deadline } from "../pages/ArbiterPanel";

export function DisputeStatusCard({ leaseId }: { leaseId: bigint }) {
  const { signer, account } = useWallet();
  const notify = useTxNotify();
  const resolver = useMemo(() => (signer ? getContract("DisputeResolver", signer) : null), [signer]);
  const [d, setD] = useState<Dispute | null>(null);
  const [stalled, setStalled] = useState(false);
  const [unchanged, setUnchanged] = useState<boolean | null>(null);

  const load = useCallback(async () => {
    if (!resolver || !signer) return;
    const dispute = await getDispute(resolver, leaseId);
    setD(dispute);
    if (dispute.status === DisputeStatus.None) return;
    const arbiters: string[] = [...(await resolver.getArbiters())].map((a: string) => a.toLowerCase());
    const now = (await signer.provider.getBlock("latest"))?.timestamp ?? Math.floor(Date.now() / 1000);
    setStalled(isStalled(dispute, now, arbiters.includes(dispute.arbiter.toLowerCase())));
    setUnchanged(await resolver.evidenceUnchanged(leaseId).catch(() => null));
  }, [resolver, signer, leaseId]);

  useEffect(() => { load().catch(() => {}); }, [load]);

  if (!d || d.status === DisputeStatus.None) return null;
  const isParty = !!account && [d.landlord, d.tenant].some((p) => p.toLowerCase() === account.toLowerCase());

  return (
    <div style={{ border: "1px solid #ccd", padding: 12, borderRadius: 6 }}>
      <h4 style={{ margin: 0 }}>
        Dispute {d.status === DisputeStatus.Open ? <Badge text="Open" colour="#8a6d00" /> : <Badge text="Resolved" colour="#1d6b2f" />}
      </h4>
      <div>Claim {formatEther(d.claimAmount)} of {formatEther(d.deposit)} ETH</div>
      {d.status === DisputeStatus.Open && (
        <>
          <div>Arbiter: {d.deadline === 0n ? "waiting for an arbiter" : short(d.arbiter)}</div>
          <Deadline deadline={d.deadline} />
          {unchanged === false && <div style={{ color: "#b91c1c" }}>Evidence changed after the dispute opened.</div>}
          {isParty && stalled && resolver && (
            <button onClick={() => runTx(`Reassign lease #${leaseId}`, () => resolver.reassign(leaseId), notify, [resolver]).then((ok) => { if (ok) load(); })}>
              Request a new arbiter
            </button>
          )}
        </>
      )}
    </div>
  );
}

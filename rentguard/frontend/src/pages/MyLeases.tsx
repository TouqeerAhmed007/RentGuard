// OWNER: Noor. "My leases" dashboard, styled as a letting agent's key cabinet:
// every lease is a brass key tag on the board (enamel band = status, engraved
// countdown = next deadline). Selecting a tag opens its tenancy card below, and
// "Waiting on you" lists the leases where this wallet has to act.
// Data comes from the indexer, or straight from the contracts when the indexer
// is unavailable. Display only: every action lives on Lease Detail, which
// reads the chain.
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Link, useNavigate } from "react-router-dom";
import { formatEther } from "ethers";
import { useWallet } from "../wallet/WalletContext";
import { getContract } from "../lib/contracts";
import { LeaseStatus as S } from "../lib/leases";
import {
  loadDashboard, nextStep, nextActor, needsYou, journey, fmtCountdown, JOURNEY, INDEXER_URL,
  type Dashboard, type DashboardLease, type Actor,
} from "../lib/indexer";
import "./dashboard.css";

const POLL_MS = 5000;
const eth = (v: bigint) => Number(formatEther(v)).toLocaleString(undefined, { maximumFractionDigits: 6 });
const STATUS_TEXT = ["Unknown", "Proposed", "Active", "Ended", "Claimed", "Disputed", "Settled", "Cancelled"];
const STATUS_VAR = ["--st-cancelled", "--st-proposed", "--st-active", "--st-ended", "--st-claimed", "--st-disputed", "--st-closed", "--st-cancelled"];
const band = (status: number) => ({ "--band": `var(${STATUS_VAR[status] ?? "--st-cancelled"})` }) as CSSProperties;
const DEADLINE_NAME: Record<string, string> = { leaseEnd: "Lease ends in", claimWindow: "Claim window closes in", responseWindow: "Response window closes in", arbitration: "Ruling due in" };
const ACTOR_TEXT: Record<Actor, string> = { landlord: "the landlord", tenant: "the tenant", arbiter: "the arbiter", either: "either party", none: "nobody" };

type Filter = "all" | "mine" | "landlord" | "tenant" | "archive";
const FILTERS: [Filter, string][] = [["all", "All"], ["mine", "Waiting on me"], ["landlord", "As landlord"], ["tenant", "As tenant"], ["archive", "Settled and cancelled"]];
const archived = (l: DashboardLease) => l.status === S.Closed || l.status === S.Cancelled;

export default function MyLeases() {
  const { account, provider } = useWallet();
  const navigate = useNavigate();
  const sources = useMemo(() => provider && {
    provider,
    registry: getContract("LeaseRegistry", provider),
    vault: getContract("DepositVault", provider),
    resolver: getContract("DisputeResolver", provider),
  }, [provider]);

  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelected] = useState<string | null>(null);
  const fetchedAt = useRef(Date.now());
  const [, setTick] = useState(0);

  const load = useCallback(async () => {
    if (!account || !sources) return;
    try {
      const d = await loadDashboard(account, sources);
      fetchedAt.current = Date.now();
      setData(d);
      setError(null);
    } catch (e: any) {
      setError(e?.shortMessage ?? e?.message ?? "Could not load your leases");
    }
  }, [account, sources]);

  useEffect(() => {
    setData(null);
    setSelected(null);
    load();
    const poll = setInterval(load, POLL_MS);
    const tick = setInterval(() => setTick((t) => t + 1), 1000);
    return () => { clearInterval(poll); clearInterval(tick); };
  }, [load]);

  // "Now" as the contract will see it in the next block: the latest block time can
  // lag behind on an idle Hardhat node, and can run ahead after evm_increaseTime,
  // so take the later of block time and wall clock at fetch, then add elapsed time.
  const base = data ? Math.max(data.chainNow, Math.floor(fetchedAt.current / 1000)) : 0;
  const now = data ? base + Math.floor((Date.now() - fetchedAt.current) / 1000) : 0;

  // Hung in key-number order, like a real key cabinet.
  const leases = [...(data?.leases ?? [])].sort((a, b) => Number(a.id) - Number(b.id));
  const waiting = leases.filter((l) => needsYou(l, now));
  const shown = leases.filter((l) =>
    filter === "all" ? true : filter === "mine" ? needsYou(l, now) : filter === "archive" ? archived(l) : l.role === filter);

  // Default selection: the most urgent lease waiting on you, else the newest open one.
  const current = leases.find((l) => l.id === selected)
    ?? [...waiting].sort((a, b) => (nextStep(a, now).deadline ?? Infinity) - (nextStep(b, now).deadline ?? Infinity))[0]
    ?? leases.find((l) => !archived(l)) ?? leases[0];

  const headline = !data ? "Opening the key cabinet…"
    : leases.length === 0 ? "No keys on the board yet."
    : `${leases.length} ${leases.length === 1 ? "tenancy" : "tenancies"}. ${waiting.length === 0 ? "Nothing needs you right now." : waiting.length === 1 ? "One needs you now." : `${waiting.length} need you now.`}`;

  return (
    <main className="kb-page">
      <header className="kb-hero">
        <div>
          <h1>{headline}</h1>
          {data && (
            data.source === "indexer"
              ? <p><span className="kb-source" title={INDEXER_URL}>Live from the indexer, synced to block {data.lastBlock ?? "?"}{(data.lag ?? 0) > 0 ? `, ${data.lag} behind` : ""}</span></p>
              : <p><span className="kb-source offline" title={data.indexerError}>Indexer offline: reading straight from the contracts</span></p>
          )}
        </div>
        <div className="kb-hero-actions">
          {data?.available !== undefined && data.available > 0n && (
            <Link to="/balance" className="rg-btn-brass">Withdraw {eth(data.available)} ETH</Link>
          )}
          <Link to="/leases/new" className="rg-btn-primary">Propose a lease</Link>
        </div>
      </header>

      {error && <div className="kb-error" role="alert">{error}</div>}

      <section className="kb-board" aria-label="Your leases">
        {data && leases.length > 0 && (
          <div className="kb-board-top">
            <div className="kb-filters" role="group" aria-label="Show">
              {FILTERS.map(([f, label]) => (
                <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                  {label}{f === "mine" && waiting.length > 0 ? ` (${waiting.length})` : ""}
                </button>
              ))}
            </div>
            <span className="kb-count">{shown.length} of {leases.length} on the board</span>
          </div>
        )}

        {data && leases.length === 0 && (
          <div className="kb-empty">
            <div className="kb-empty-hooks" aria-hidden><span className="kb-hook" /><span className="kb-hook" /><span className="kb-hook" /></div>
            <h2>Your keys will hang here</h2>
            <p>Propose a lease as a landlord, or give your wallet address to your landlord so they can propose one to you.</p>
            <Link to="/leases/new" className="rg-btn-brass" style={{ textDecoration: "none", padding: "9px 16px", borderRadius: 4, border: "1px solid", fontWeight: 600 }}>Propose a lease</Link>
          </div>
        )}

        {data && leases.length > 0 && shown.length === 0 && (
          <p className="kb-empty" style={{ paddingTop: 8 }}>No leases match this filter.</p>
        )}

        <ul className="kb-rail">
          {shown.map((l, i) => {
            const step = nextStep(l, now);
            const left = step.deadline ? step.deadline - now : undefined;
            const mine = needsYou(l, now);
            return (
              <li key={l.id} className="kb-slot">
                <span className="kb-hook" aria-hidden />
                <div className="kb-swing" style={{ "--i": i } as CSSProperties}>
                  <button
                    className="kb-tag" style={band(l.status)} aria-pressed={current?.id === l.id}
                    onClick={() => setSelected(l.id)} onDoubleClick={() => navigate(`/leases/${l.id}`)}
                    aria-label={`Lease ${l.id}, ${STATUS_TEXT[l.status]}, you are the ${l.role}${mine ? ", waiting on you" : ""}`}
                  >
                    {mine && <span className="kb-seal" title="Waiting on you" />}
                    <span className="kb-num">{l.id}</span>
                    <span className={`kb-engrave${left !== undefined && left < 0 ? " late" : ""}`}>
                      {left !== undefined ? fmtCountdown(left) : l.role === "landlord" ? "Landlord" : "Tenant"}
                    </span>
                    <span className="kb-band">{STATUS_TEXT[l.status]}</span>
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      {data && current && (
        <div className="kb-lower">
          <TenancyCard l={current} now={now} available={data.available} onOpen={() => navigate(`/leases/${current.id}`)} />
          <aside className="kb-card kb-side">
            <h3>Waiting on you</h3>
            {waiting.length === 0
              ? <p className="kb-quiet" style={{ marginBottom: 22 }}>Nothing right now. Leases appear here when the next move is yours.</p>
              : <Queue items={waiting} now={now} onPick={setSelected} />}
            <h3>Waiting on others</h3>
            {(() => {
              const others = leases.filter((l) => !needsYou(l, now) && !archived(l));
              return others.length === 0
                ? <p className="kb-quiet">No open leases are waiting on anyone else.</p>
                : <Queue items={others} now={now} onPick={setSelected} who />;
            })()}
          </aside>
        </div>
      )}
    </main>
  );
}

function Queue({ items, now, onPick, who }: { items: DashboardLease[]; now: number; onPick: (id: string) => void; who?: boolean }) {
  return (
    <ul className="kb-queue">
      {items.map((l) => {
        const step = nextStep(l, now);
        const left = step.deadline ? step.deadline - now : undefined;
        const actor = nextActor(l, now);
        return (
          <li key={l.id}>
            <button onClick={() => onPick(l.id)}>
              <span className="n">#{l.id}</span>
              <span>{!who ? step.action : actor === "none" ? "Lease running" : `Waiting on ${ACTOR_TEXT[actor]}`}</span>
              <span className={`t${left !== undefined && left < 0 ? " late" : ""}`}>{left !== undefined ? fmtCountdown(left) : ""}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function TenancyCard({ l, now, available, onOpen }: { l: DashboardLease; now: number; available?: bigint; onOpen: () => void }) {
  const step = nextStep(l, now);
  const actor = nextActor(l, now);
  const mine = needsYou(l, now);
  const stages = journey(l);
  const left = step.deadline ? step.deadline - now : undefined;
  const endDate = new Date(l.end * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

  return (
    <article className="kb-card" style={band(l.status)} aria-live="polite">
      <div className="kb-card-head">
        <h2>Lease #{l.id}</h2>
        <span className="kb-who">You are the {l.role}</span>
        <span className="kb-pill">{STATUS_TEXT[l.status]}</span>
      </div>

      <ol className="kb-track" aria-label="Lease journey">
        {JOURNEY.map((name, i) => (
          <li key={name} className={stages[i]} aria-current={stages[i] === "current" ? "step" : undefined}>{name}</li>
        ))}
      </ol>

      <dl className="kb-facts">
        <div><dt>Deposit in escrow</dt><dd>{eth(l.deposit)} ETH</dd></div>
        {l.claimAmount > 0n && <div><dt>Landlord claimed</dt><dd>{eth(l.claimAmount)} ETH</dd></div>}
        <div><dt>{l.status <= S.Active ? "Lease ends" : "Lease ended"}</dt><dd>{endDate}</dd></div>
        {left !== undefined && (
          <div>
            <dt>{left < 0 ? "Deadline passed" : DEADLINE_NAME[step.kind] ?? "Next deadline"}</dt>
            <dd className={`big${left < 0 ? " late" : ""}`}>{fmtCountdown(left)}</dd>
          </div>
        )}
      </dl>

      <div className="kb-next">
        <p>
          <strong>{mine ? "Waiting on you" : actor === "none" ? (l.status === S.Active ? "Nothing to do until the lease ends" : "Nothing left to do") : `Waiting on ${ACTOR_TEXT[actor]}`}</strong>
          {mine ? step.action : explain(l, actor)}
        </p>
        {l.status === S.Closed && available !== undefined && available > 0n && <Link to="/balance">Withdraw {eth(available)} ETH</Link>}
        <button className={mine ? "rg-btn-primary" : undefined} onClick={onOpen}>Open lease #{l.id}</button>
      </div>
    </article>
  );
}

/** What is happening while the lease waits on someone else, in plain words. */
function explain(l: DashboardLease, actor: Actor): string {
  switch (l.status) {
    case S.Proposed: return "The tenant has to accept the lease and pay the deposit into escrow. You can cancel until then.";
    case S.Active: return "The deposit stays locked in the vault until the lease ends. Neither side can touch it.";
    case S.Ended: return actor === "landlord"
      ? "The landlord can release the deposit or file a damage claim before the window closes. If they do nothing, you can take a full refund."
      : "Your claim window is over. The tenant can now take a full refund.";
    case S.Claimed: return actor === "tenant"
      ? "The tenant can accept your claim or send it to an arbiter. If they stay silent, the claim stands."
      : "You did not respond in time, so the landlord can finalize the claim.";
    case S.Disputed: return "An independent arbiter reviews both sides' evidence and splits the deposit.";
    case S.Closed: return "The deposit has been split and credited. Withdraw your share from Balance.";
    case S.Cancelled: return "The proposal was cancelled before any deposit was paid.";
    default: return "";
  }
}

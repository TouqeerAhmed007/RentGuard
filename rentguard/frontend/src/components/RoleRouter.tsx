// OWNER: Touqeer. Connect bar, network guard, role-aware navigation and route guards.
// Visual theme (classes from theme.css) by Noor's dashboard redesign.
import type { ReactNode } from "react";
import { NavLink } from "react-router-dom";
import { useWallet } from "../wallet/WalletContext";
import { DEPLOYMENT, SUPPORTED_CHAINS } from "../lib/contracts";

export const short = (a?: string | null) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");

export function ConnectBar() {
  const { account, hasWallet, wrongNetwork, chainId, roles, error, connect, switchNetwork } = useWallet();
  const target = SUPPORTED_CHAINS[DEPLOYMENT.chainId]?.name ?? `chain ${DEPLOYMENT.chainId}`;
  return (
    <header className="rg-bar">
      <NavLink to="/" className="rg-mark" aria-label="RentGuard home"><KeyMark /> RentGuard</NavLink>
      <Nav />
      <div className="rg-bar-right">
        {error && <span style={{ color: "#f3b3a8" }}>{error}</span>}
        {!hasWallet && <a href="https://metamask.io/download/" target="_blank" rel="noreferrer" style={{ color: "#f4efe0" }}>Install MetaMask</a>}
        {hasWallet && !account && <button onClick={connect}>Connect wallet</button>}
        {account && wrongNetwork && (
          <button onClick={switchNetwork} className="rg-warn">Wrong network ({chainId}). Switch to {target}</button>
        )}
        {account && !wrongNetwork && (
          <>
            {roles.isAdmin && <span className="rg-role">Admin</span>}
            {roles.isArbiter && <span className="rg-role">Arbiter</span>}
            <span className="rg-plate" title={account}>{short(account)}</span>
          </>
        )}
      </div>
    </header>
  );
}

/** A house whose door is a keyhole: the RentGuard mark. */
function KeyMark() {
  return (
    <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
      <path d="M3 12.5 13 4l10 8.5V23H3z" />
      <circle cx="13" cy="14.2" r="2.4" fill="currentColor" stroke="none" />
      <path d="M12 15.5h2l.8 4.5h-3.6z" fill="currentColor" stroke="none" />
    </svg>
  );
}

export const Badge = ({ text, colour = "#334" }: { text: string; colour?: string }) => (
  <span style={{ fontSize: 12, padding: "2px 6px", borderRadius: 4, background: colour, color: "#fff" }}>{text}</span>
);

function Nav() {
  const { account, wrongNetwork, roles } = useWallet();
  if (!account || wrongNetwork) return null;
  const link = (to: string, label: string, end = false) => (
    <NavLink to={to} end={end} className={({ isActive }) => (isActive ? "active" : undefined)}>{label}</NavLink>
  );
  return (
    <nav className="rg-nav">
      {/* Landlord and tenant are per-lease roles: every connected wallet gets these. */}
      {link("/leases", "My leases", true)}
      {link("/leases/new", "Create lease")}
      {link("/balance", "Balance")}
      {roles.isArbiter && link("/arbiter", "Arbiter panel")}
      {roles.isAdmin && link("/admin", "Admin panel")}
    </nav>
  );
}

/** Blocks a page unless the wallet is connected, on the right chain and holds the role. */
export function RequireRole({ role, children }: { role?: "admin" | "arbiter"; children: ReactNode }) {
  const { account, wrongNetwork, roles, rolesLoading } = useWallet();
  if (!account) return <Notice>Connect your wallet to continue.</Notice>;
  if (wrongNetwork) return <Notice>Switch to the network shown in the top bar.</Notice>;
  if (role && rolesLoading) return <Notice>Checking your roles…</Notice>;
  if (role === "admin" && !roles.isAdmin) return <Notice>This page is for the platform admin only.</Notice>;
  if (role === "arbiter" && !roles.isArbiter) return <Notice>This page is for registered arbiters only.</Notice>;
  return <>{children}</>;
}

export const Notice = ({ children }: { children: ReactNode }) => (
  <div className="rg-notice">{children}</div>
);

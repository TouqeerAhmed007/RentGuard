// OWNER: Touqeer. Connect bar, network guard, role-aware navigation and route guards.
import type { ReactNode } from "react";
import { NavLink } from "react-router-dom";
import { useWallet } from "../wallet/WalletContext";
import { DEPLOYMENT, SUPPORTED_CHAINS } from "../lib/contracts";

export const short = (a?: string | null) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");

export function ConnectBar() {
  const { account, hasWallet, wrongNetwork, chainId, roles, error, connect, switchNetwork } = useWallet();
  const target = SUPPORTED_CHAINS[DEPLOYMENT.chainId]?.name ?? `chain ${DEPLOYMENT.chainId}`;
  return (
    <header style={{ display: "flex", gap: 16, alignItems: "center", padding: "12px 20px", borderBottom: "1px solid #ddd" }}>
      <strong>RentGuard</strong>
      <Nav />
      <span style={{ marginLeft: "auto" }} />
      {error && <span style={{ color: "#a11" }}>{error}</span>}
      {!hasWallet && <a href="https://metamask.io/download/" target="_blank" rel="noreferrer">Install MetaMask</a>}
      {hasWallet && !account && <button onClick={connect}>Connect wallet</button>}
      {account && wrongNetwork && (
        <button onClick={switchNetwork} style={{ background: "#fde68a" }}>Wrong network ({chainId}). Switch to {target}</button>
      )}
      {account && !wrongNetwork && (
        <span title={account}>
          {short(account)} {roles.isAdmin && <Badge text="Admin" />} {roles.isArbiter && <Badge text="Arbiter" />}
        </span>
      )}
    </header>
  );
}

export const Badge = ({ text, colour = "#334" }: { text: string; colour?: string }) => (
  <span style={{ fontSize: 12, padding: "2px 6px", borderRadius: 4, background: colour, color: "#fff" }}>{text}</span>
);

function Nav() {
  const { account, wrongNetwork, roles } = useWallet();
  if (!account || wrongNetwork) return null;
  const link = (to: string, label: string) => (
    <NavLink to={to} style={({ isActive }) => ({ fontWeight: isActive ? 700 : 400 })}>{label}</NavLink>
  );
  return (
    <nav style={{ display: "flex", gap: 12 }}>
      {/* Landlord and tenant are per-lease roles: every connected wallet gets these. */}
      {link("/leases", "My leases")}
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
  <div style={{ padding: 24, color: "#555" }}>{children}</div>
);

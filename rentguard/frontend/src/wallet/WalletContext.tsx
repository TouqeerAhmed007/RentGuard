// OWNER: Touqeer. MetaMask connection, network check and role detection.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { BrowserProvider, JsonRpcSigner, type Eip1193Provider } from "ethers";
import { DEPLOYMENT, SUPPORTED_CHAINS, getContract } from "../lib/contracts";

declare global {
  interface Window { ethereum?: Eip1193Provider & { on?: (e: string, f: (...a: any[]) => void) => void; removeListener?: (e: string, f: (...a: any[]) => void) => void } }
}

export interface Roles { isAdmin: boolean; isArbiter: boolean }

interface WalletState {
  account: string | null;
  chainId: number | null;
  provider: BrowserProvider | null;
  signer: JsonRpcSigner | null;
  roles: Roles;
  rolesLoading: boolean;
  wrongNetwork: boolean;
  hasWallet: boolean;
  error: string | null;
  connect: () => Promise<void>;
  switchNetwork: () => Promise<void>;
  refreshRoles: () => Promise<void>;
}

const NO_ROLES: Roles = { isAdmin: false, isArbiter: false };
const Ctx = createContext<WalletState | null>(null);

export function useWallet() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useWallet must be used inside WalletProvider");
  return v;
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const [account, setAccount] = useState<string | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [provider, setProvider] = useState<BrowserProvider | null>(null);
  const [signer, setSigner] = useState<JsonRpcSigner | null>(null);
  const [roles, setRoles] = useState<Roles>(NO_ROLES);
  // Key of the account+chain whose roles are loaded; avoids redirecting before the role check finishes.
  const [rolesFor, setRolesFor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hasWallet = typeof window !== "undefined" && !!window.ethereum;
  const wrongNetwork = chainId !== null && chainId !== DEPLOYMENT.chainId;

  const sync = useCallback(async (requestAccess: boolean) => {
    if (!window.ethereum) return;
    const p = new BrowserProvider(window.ethereum, "any");
    const accounts: string[] = await p.send(requestAccess ? "eth_requestAccounts" : "eth_accounts", []);
    const net = await p.getNetwork();
    setProvider(p);
    setChainId(Number(net.chainId));
    if (accounts.length) {
      setAccount(accounts[0]);
      setSigner(await p.getSigner(accounts[0]));
    } else {
      setAccount(null);
      setSigner(null);
    }
  }, []);

  const connect = useCallback(async () => {
    setError(null);
    if (!window.ethereum) { setError("MetaMask not found. Install it to continue."); return; }
    try { await sync(true); } catch (e: any) { setError(e?.code === 4001 ? "Connection rejected" : e?.message ?? "Connection failed"); }
  }, [sync]);

  const switchNetwork = useCallback(async () => {
    if (!window.ethereum) return;
    const target = DEPLOYMENT.chainId;
    const hex = "0x" + target.toString(16);
    try {
      await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] });
    } catch (e: any) {
      if (e?.code === 4902 && SUPPORTED_CHAINS[target]?.rpc) {
        await window.ethereum.request({
          method: "wallet_addEthereumChain",
          params: [{ chainId: hex, chainName: SUPPORTED_CHAINS[target].name, rpcUrls: [SUPPORTED_CHAINS[target].rpc], nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 } }],
        });
      } else setError(e?.message ?? "Could not switch network");
    }
  }, []);

  const key = `${account}:${chainId}`;
  const refreshRoles = useCallback(async () => {
    const done = (r: Roles) => { setRoles(r); setRolesFor(key); };
    if (!provider || !account || wrongNetwork) return done(NO_ROLES);
    const resolver = getContract("DisputeResolver", provider);
    if (!resolver) return done(NO_ROLES);
    try {
      const [adminRole, arbiterRole] = await Promise.all([resolver.ADMIN_ROLE(), resolver.ARBITER_ROLE()]);
      const [isAdmin, isArbiter] = await Promise.all([resolver.hasRole(adminRole, account), resolver.hasRole(arbiterRole, account)]);
      done({ isAdmin, isArbiter });
    } catch {
      done(NO_ROLES); // contract not deployed on this chain
    }
  }, [provider, account, wrongNetwork, key]);
  const rolesLoading = !!account && rolesFor !== key;

  useEffect(() => { sync(false).catch(() => {}); }, [sync]);
  useEffect(() => { refreshRoles(); }, [refreshRoles]);

  useEffect(() => {
    const eth = window.ethereum;
    if (!eth?.on) return;
    const onAccounts = () => sync(false).catch(() => {});
    const onChain = () => sync(false).catch(() => {});
    eth.on("accountsChanged", onAccounts);
    eth.on("chainChanged", onChain);
    return () => { eth.removeListener?.("accountsChanged", onAccounts); eth.removeListener?.("chainChanged", onChain); };
  }, [sync]);

  const value = useMemo(
    () => ({ account, chainId, provider, signer, roles, rolesLoading, wrongNetwork, hasWallet, error, connect, switchNetwork, refreshRoles }),
    [account, chainId, provider, signer, roles, rolesLoading, wrongNetwork, hasWallet, error, connect, switchNetwork, refreshRoles],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

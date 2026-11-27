// OWNER: Touqeer (role router). Every route points to its real page.
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { WalletProvider, useWallet } from "./wallet/WalletContext";
import { TxToastProvider } from "./components/TxToast";
import { ConnectBar, RequireRole, Notice } from "./components/RoleRouter";
import ArbiterPanel from "./pages/ArbiterPanel";
import AdminPanel from "./pages/AdminPanel";
import CreateLease from "./pages/CreateLease";
import LeaseDetail from "./pages/LeaseDetail";
import MyLeases from "./pages/MyLeases";
import Balance from "./pages/Balance";

function Home() {
  const { account, roles, rolesLoading } = useWallet();
  if (!account) return <Notice>Connect MetaMask to manage leases, disputes or the platform.</Notice>;
  if (rolesLoading) return <Notice>Checking your roles…</Notice>;
  if (roles.isAdmin) return <Navigate to="/admin" replace />;
  if (roles.isArbiter) return <Navigate to="/arbiter" replace />;
  return <Navigate to="/leases" replace />;
}

export default function App() {
  return (
    <WalletProvider>
      <TxToastProvider>
        <BrowserRouter>
          <ConnectBar />
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/leases" element={<RequireRole><MyLeases /></RequireRole>} />
            <Route path="/leases/new" element={<RequireRole><CreateLease /></RequireRole>} />
            <Route path="/leases/:id" element={<RequireRole><LeaseDetail /></RequireRole>} />
            <Route path="/balance" element={<RequireRole><Balance /></RequireRole>} />
            <Route path="/arbiter" element={<RequireRole role="arbiter"><ArbiterPanel /></RequireRole>} />
            <Route path="/admin" element={<RequireRole role="admin"><AdminPanel /></RequireRole>} />
            <Route path="*" element={<Notice>Page not found.</Notice>} />
          </Routes>
        </BrowserRouter>
      </TxToastProvider>
    </WalletProvider>
  );
}

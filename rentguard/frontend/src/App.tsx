// OWNER: Touqeer (role router). Kumail and Noor: swap your Placeholder routes
// for your pages; keep RequireRole wrappers as they are.
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { WalletProvider, useWallet } from "./wallet/WalletContext";
import { TxToastProvider } from "./components/TxToast";
import { ConnectBar, RequireRole, Notice } from "./components/RoleRouter";
import ArbiterPanel from "./pages/ArbiterPanel";
import AdminPanel from "./pages/AdminPanel";
import Placeholder from "./pages/Placeholder";
import CreateLease from "./pages/CreateLease";
import LeaseDetail from "./pages/LeaseDetail";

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
            <Route path="/leases" element={<RequireRole><Placeholder title="My leases" owner="Noor" /></RequireRole>} />
            <Route path="/leases/new" element={<RequireRole><CreateLease /></RequireRole>} />
            <Route path="/leases/:id" element={<RequireRole><LeaseDetail /></RequireRole>} />
            <Route path="/balance" element={<RequireRole><Placeholder title="Balance and withdraw" owner="Noor" /></RequireRole>} />
            <Route path="/arbiter" element={<RequireRole role="arbiter"><ArbiterPanel /></RequireRole>} />
            <Route path="/admin" element={<RequireRole role="admin"><AdminPanel /></RequireRole>} />
            <Route path="*" element={<Notice>Page not found.</Notice>} />
          </Routes>
        </BrowserRouter>
      </TxToastProvider>
    </WalletProvider>
  );
}

// OWNER: Noor (shared transaction-feedback component).
// Minimal version written by Touqeer so the Arbiter and Admin panels work now.
// Noor: restyle or replace, but keep the useTxNotify() hook signature.
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import type { TxStatus } from "../lib/tx";

const Ctx = createContext<(s: TxStatus) => void>(() => {});
export const useTxNotify = () => useContext(Ctx);

export function TxToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<(TxStatus & { id: number })[]>([]);
  const notify = useCallback((s: TxStatus) => {
    setItems((prev) => {
      const rest = prev.filter((p) => p.label !== s.label);
      return [...rest, { ...s, id: Date.now() }].slice(-4);
    });
    if (s.kind !== "pending") setTimeout(() => setItems((prev) => prev.filter((p) => p.label !== s.label)), 8000);
  }, []);
  const colour = { pending: "#8a6d00", confirmed: "#1d6b2f", failed: "#a11" };
  return (
    <Ctx.Provider value={notify}>
      {children}
      <div style={{ position: "fixed", right: 16, bottom: 16, display: "grid", gap: 8, zIndex: 10 }}>
        {items.map((t) => (
          <div key={t.id} role="status" style={{ background: "#fff", borderLeft: `4px solid ${colour[t.kind]}`, padding: "8px 12px", boxShadow: "0 2px 8px #0002", maxWidth: 360 }}>
            <strong>{t.label}</strong>: {t.kind}
            {t.kind === "failed" && <div style={{ color: colour.failed }}>{t.error}</div>}
            {t.kind === "confirmed" && t.explorer && <div><a href={t.explorer} target="_blank" rel="noreferrer">View on explorer</a></div>}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

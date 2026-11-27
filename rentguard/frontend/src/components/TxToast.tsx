// OWNER: Noor (shared transaction-feedback component).
// First version by Touqeer; restyled by Noor. The API is unchanged:
// useTxNotify() returns a function that takes a TxStatus from lib/tx.ts, and
// runTx() calls it with pending -> (pending + hash) -> confirmed | failed.
// A new status with the same label replaces the old toast, so one transaction
// is always one toast.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { TxStatus } from "../lib/tx";

const Ctx = createContext<(s: TxStatus) => void>(() => {});
export const useTxNotify = () => useContext(Ctx);

type Toast = TxStatus & { id: number };

const LOOK = {
  pending: { colour: "#b45309", bg: "#fffbeb", title: "Waiting for confirmation" },
  confirmed: { colour: "#1d6b2f", bg: "#f0fdf4", title: "Confirmed" },
  failed: { colour: "#b91c1c", bg: "#fef2f2", title: "Failed" },
} as const;

/** Auto-dismiss after this long; failures stay longer so the error can be read. Pending never auto-dismisses. */
const DISMISS_MS = { confirmed: 6000, failed: 15000 } as const;

const shortHash = (h: string) => `${h.slice(0, 10)}…${h.slice(-6)}`;

export function TxToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const dismiss = useCallback((label: string) => {
    setItems((prev) => prev.filter((p) => p.label !== label));
    clearTimeout(timers.current.get(label));
    timers.current.delete(label);
  }, []);

  const notify = useCallback((s: TxStatus) => {
    setItems((prev) => {
      const old = prev.find((p) => p.label === s.label);
      // Keep the hash when a later status (failed) arrives without one.
      const hash = (s as any).hash ?? (old as any)?.hash;
      const rest = prev.filter((p) => p.label !== s.label);
      return [...rest, { ...s, ...(hash ? { hash } : {}), id: old?.id ?? Date.now() + Math.random() } as Toast].slice(-4);
    });
    clearTimeout(timers.current.get(s.label));
    if (s.kind !== "pending") timers.current.set(s.label, setTimeout(() => dismiss(s.label), DISMISS_MS[s.kind]));
  }, [dismiss]);

  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  return (
    <Ctx.Provider value={notify}>
      {children}
      <style>{`@keyframes rg-spin { to { transform: rotate(360deg) } } @keyframes rg-in { from { opacity: 0; transform: translateY(8px) } }`}</style>
      <div aria-live="polite" style={{ position: "fixed", right: 16, bottom: 16, display: "grid", gap: 10, zIndex: 1000, width: 360, maxWidth: "calc(100vw - 32px)" }}>
        {items.map((t) => <ToastCard key={t.id} t={t} onClose={() => dismiss(t.label)} />)}
      </div>
    </Ctx.Provider>
  );
}

function ToastCard({ t, onClose }: { t: Toast; onClose: () => void }) {
  const look = LOOK[t.kind];
  const hash = (t as any).hash as string | undefined;
  return (
    <div role={t.kind === "failed" ? "alert" : "status"}
      style={{ background: look.bg, borderLeft: `4px solid ${look.colour}`, borderRadius: 6, padding: "10px 12px", boxShadow: "0 4px 14px #0002", animation: "rg-in .15s ease-out", fontSize: 14 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        {t.kind === "pending" ? <Spinner colour={look.colour} /> : <span style={{ color: look.colour, fontWeight: 700 }}>{t.kind === "confirmed" ? "✓" : "✕"}</span>}
        <strong style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={t.label}>{t.label}</strong>
        <button onClick={onClose} aria-label="Dismiss" style={{ border: "none", background: "transparent", cursor: "pointer", fontSize: 16, lineHeight: 1, color: "#555" }}>×</button>
      </div>
      <div style={{ color: look.colour, marginTop: 4 }}>
        {t.kind === "pending" && (hash ? "Sent. Waiting for the block…" : "Confirm in your wallet…")}
        {t.kind === "confirmed" && look.title}
        {t.kind === "failed" && <span style={{ wordBreak: "break-word" }}>{t.error}</span>}
      </div>
      {hash && (
        <div style={{ marginTop: 4, fontSize: 12, color: "#555", display: "flex", gap: 8, alignItems: "center" }}>
          <code title={hash}>{shortHash(hash)}</code>
          <button onClick={() => navigator.clipboard?.writeText(hash)} style={{ fontSize: 11, padding: "0 6px", cursor: "pointer" }}>Copy</button>
          {t.kind === "confirmed" && t.explorer && <a href={t.explorer} target="_blank" rel="noreferrer">View on explorer</a>}
        </div>
      )}
    </div>
  );
}

const Spinner = ({ colour }: { colour: string }) => (
  <span aria-hidden style={{ width: 14, height: 14, borderRadius: "50%", border: `2px solid ${colour}33`, borderTopColor: colour, display: "inline-block", animation: "rg-spin .8s linear infinite" }} />
);

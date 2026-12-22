/** Small shared UI pieces: icons, page header, toasts, two-step confirm button. */
import { useEffect, useState } from "react";

const ICONS = {
  search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></>,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  chevron: <path d="m6 9 6 6 6-6" />,
  external: <path d="M7 17 17 7M8 7h9v9" />,
  back: <path d="M19 12H5m6-6-6 6 6 6" />,
  up: <path d="m6 15 6-6 6 6" />,
};

export function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
         strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {ICONS[name]}
    </svg>
  );
}

export function useTitle(title?: string | null) {
  useEffect(() => {
    document.title = title ? `${title} · Summarizer` : "Summarizer";
  }, [title]);
}

export function PageHeader({ title, sub, children }: { title: string; sub?: React.ReactNode; children?: React.ReactNode }) {
  useTitle(title);
  return (
    <div className="page-header">
      <div>
        <h1>{title}</h1>
        {sub && <p className="muted">{sub}</p>}
      </div>
      {children && <div className="row">{children}</div>}
    </div>
  );
}

/** Placeholder rows shown until the first response arrives. */
export function Skeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => <div key={i} className="card skeleton" />)}
    </div>
  );
}

// ── Toasts ──
type Toast = { id: number; text: string; tone: "good" | "bad" };
let push: (t: Toast) => void = () => {};
let nextId = 0;

export const toast = (text: string) => push({ id: ++nextId, text, tone: "good" });
export const toastError = (e: unknown) => push({ id: ++nextId, text: (e as Error).message, tone: "bad" });

/** Mounted once in App. Successes fade after 5s; errors stay until dismissed. */
export function Toaster() {
  const [items, setItems] = useState<Toast[]>([]);
  const drop = (id: number) => setItems((l) => l.filter((t) => t.id !== id));
  useEffect(() => {
    push = (t) => {
      setItems((l) => [...l.slice(-2), t]);
      if (t.tone === "good") setTimeout(() => drop(t.id), 5000);
    };
    return () => { push = () => {}; };
  }, []);
  return (
    <div className="toasts" role="status">
      {items.map((t) => (
        <div key={t.id} className="toast">
          <span className={`dot ${t.tone}`} />
          <span>{t.text}</span>
          <button className="ghost icon-btn" aria-label="Dismiss message" onClick={() => drop(t.id)}><Icon name="close" /></button>
        </div>
      ))}
    </div>
  );
}

/** Destructive action: the first click asks, the second one runs. Moving focus away cancels. */
export function ConfirmButton({ children, confirm, onConfirm }: {
  children: React.ReactNode; confirm: string; onConfirm: () => void;
}) {
  const [armed, setArmed] = useState(false);
  return (
    <button
      type="button"
      className={armed ? "danger" : ""}
      onBlur={() => setArmed(false)}
      onKeyDown={(e) => { if (e.key === "Escape") setArmed(false); }}
      onClick={(e) => {
        e.currentTarget.focus(); // Safari doesn't focus buttons on click, and blur is what cancels
        if (armed) onConfirm();
        setArmed(!armed);
      }}
    >
      {armed ? confirm : children}
    </button>
  );
}

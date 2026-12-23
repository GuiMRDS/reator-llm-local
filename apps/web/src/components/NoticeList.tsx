import { useEffect } from "react";
import { tr, type Notice } from "@reator-llm-local/shared";
import { Icon } from "./Icon.tsx";

export interface NoticeListProps {
  notices: Notice[];
  onDismiss: (id: string) => void;
}

const AUTO_DISMISS_MS = 7000;

/** Toasts in the bottom-right corner; each one leaves on its own after a few seconds. */
export function NoticeList({ notices, onDismiss }: NoticeListProps) {
  const visible = notices.slice(0, 4);
  return (
    <div className="toasts" aria-label={tr("Avisos", "Notices")} aria-live="polite">
      {visible.map((n) => (
        <Toast key={n.id} notice={n} onDismiss={onDismiss} />
      ))}
    </div>
  );
}

function Toast({ notice: n, onDismiss }: { notice: Notice; onDismiss: (id: string) => void }) {
  useEffect(() => {
    const t = setTimeout(() => onDismiss(n.id), AUTO_DISMISS_MS);
    return () => clearTimeout(t);
  }, [n.id, onDismiss]);
  return (
    <div className="toast" data-l={n.level}>
      <Icon name={n.level === "info" ? "check" : "alert"} size={18} />
      <span>{n.message}</span>
      <button aria-label={tr("Dispensar", "Dismiss")} onClick={() => onDismiss(n.id)}>
        <Icon name="x" size={16} />
      </button>
    </div>
  );
}

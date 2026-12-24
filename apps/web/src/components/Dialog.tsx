import { useEffect, useId, useRef, type ReactNode } from "react";
import { Icon } from "./Icon.tsx";
import { tr } from "@reator-llm-local/shared";

export interface DialogProps {
  title: string;
  /** Small line above the title. */
  label?: string;
  onClose: () => void;
  children: ReactNode;
  /** Extra class for sizing (e.g. "wide"). */
  className?: string;
}

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * A modal dialog (WAI-ARIA dialog pattern): focus moves in and stays inside, Esc and the
 * backdrop close it, and focus goes back to what opened it.
 */
export function Dialog({ title, label, onClose, children, className }: DialogProps) {
  const titleId = useId();
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    // The first field or button of the content, not the close button.
    const first =
      box.current?.querySelector(".dlg-body")?.querySelector<HTMLElement>(FOCUSABLE) ??
      box.current?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? box.current)?.focus();
    return () => opener?.focus?.();
  }, []);

  return (
    <div className="dlg-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={box}
        className={`dlg ${className ?? ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            close.current();
            return;
          }
          if (e.key !== "Tab") return;
          const items = [...(box.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
          if (items.length === 0) return;
          const firstItem = items[0]!;
          const lastItem = items[items.length - 1]!;
          if (e.shiftKey && document.activeElement === firstItem) {
            e.preventDefault();
            lastItem.focus();
          } else if (!e.shiftKey && document.activeElement === lastItem) {
            e.preventDefault();
            firstItem.focus();
          }
        }}
      >
        <header className="dlg-head">
          <div>
            {label && <span className="label">{label}</span>}
            <h2 id={titleId}>{title}</h2>
          </div>
          <button className="btn sm" aria-label={tr("Fechar", "Close")} onClick={onClose}>
            <Icon name="x" size={14} />
          </button>
        </header>
        <div className="dlg-body">{children}</div>
      </div>
    </div>
  );
}

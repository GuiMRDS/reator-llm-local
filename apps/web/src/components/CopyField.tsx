import { useEffect, useState } from "react";
import { tr } from "@reator-llm-local/shared";

/** One address with a copy button ("Copiado" for a moment after clicking). */
export function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <div className="srv-endpoint">
      <span className="label">{label}</span>
      <code>{value}</code>
      <button
        className="srv-copy"
        onClick={() => {
          void navigator.clipboard?.writeText(value).then(() => setCopied(true));
        }}
        aria-label={tr(`Copiar ${label}: ${value}`, `Copy ${label}: ${value}`)}
      >
        {copied ? tr("Copiado", "Copied") : tr("Copiar", "Copy")}
      </button>
    </div>
  );
}

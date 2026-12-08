import type { Action, RemovedModel, Snapshot } from "@reator-llm-local/shared";
import { recoverOption } from "../logic/storage.ts";

/**
 * "Recuperar" a removed model (ADR-0016): from the Recycle Bin, a download from Hugging Face or
 * the Runtime's own download; the same button in Removidos and in the Histórico.
 */
export function RecoverButton({
  entry,
  snapshot,
  onAction,
}: {
  entry: RemovedModel;
  snapshot: Snapshot | null;
  onAction: (action: Action) => void;
}) {
  const o = recoverOption(entry, snapshot);
  return (
    <span className="recover">
      {o.label && o.action && (
        <button
          className="btn sm primary"
          disabled={!o.ok}
          title={o.hint ?? undefined}
          aria-label={`${o.label}: ${entry.modelId}`}
          onClick={() => onAction(o.action!)}
        >
          {o.label}
        </button>
      )}
      {o.hint && <span className="sto-dim">{o.hint}</span>}
    </span>
  );
}

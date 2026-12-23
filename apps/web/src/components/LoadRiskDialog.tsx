import { useState } from "react";
import { tr, type LoadCheck, type LoadCheckRuntime } from "@reator-llm-local/shared";
import { limitButton, limitHint, loadRiskText } from "../logic/context.ts";
import { Dialog } from "./Dialog.tsx";

export interface LoadRiskDialogProps {
  runtimeId: LoadCheckRuntime;
  modelId: string;
  check: LoadCheck;
  onLoadAnyway: () => void;
  /** Saves the limit and loads (restarting Ollama); resolves with the problem, or null. */
  onLimit: (limit: number) => Promise<string | null>;
  onClose: () => void;
}

/** A load at full context that won't fit the free memory (ADR-0017): the user decides. */
export function LoadRiskDialog({
  runtimeId,
  modelId,
  check,
  onLoadAnyway,
  onLimit,
  onClose,
}: LoadRiskDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const limit = check.suggestedLimit;
  return (
    <Dialog
      title={tr("Memória insuficiente", "Not enough memory")}
      label={modelId}
      onClose={onClose}
    >
      <div className="cfg">
        <p>{loadRiskText(check, modelId)}</p>
        {limit !== null && <p className="cfg-hint">{limitHint(runtimeId, limit)}</p>}
        {error && (
          <p className="cfg-error" role="alert">
            {error}
          </p>
        )}
        <div className="cfg-foot">
          <button type="button" className="btn sm" onClick={onClose}>
            {tr("Cancelar", "Cancel")}
          </button>
          <button
            type="button"
            className="btn sm"
            disabled={busy}
            onClick={() => {
              onLoadAnyway();
              onClose();
            }}
          >
            {tr("Carregar assim mesmo", "Load anyway")}
          </button>
          {limit !== null && (
            <button
              type="button"
              className="btn sm primary"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void onLimit(limit).then((err) => {
                  setBusy(false);
                  setError(err);
                  if (!err) onClose();
                });
              }}
            >
              {limitButton(runtimeId, limit)}
            </button>
          )}
        </div>
      </div>
    </Dialog>
  );
}

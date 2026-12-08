import { useState } from "react";
import type { OllamaLoadCheck } from "@reator-llm-local/shared";
import { loadRiskText } from "../logic/context.ts";
import { fmtNum } from "../logic/present.ts";
import { Dialog } from "./Dialog.tsx";

export interface LoadRiskDialogProps {
  modelId: string;
  check: OllamaLoadCheck;
  onLoadAnyway: () => void;
  /** Saves the limit, restarts Ollama and loads; resolves with the problem, or null. */
  onLimit: (limit: number) => Promise<string | null>;
  onClose: () => void;
}

/** An Ollama load at full context that won't fit the free memory (ADR-0017): the user decides. */
export function LoadRiskDialog({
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
    <Dialog title="Memória insuficiente" label={modelId} onClose={onClose}>
      <div className="cfg">
        <p>{loadRiskText(check, modelId)}</p>
        {limit !== null && (
          <p className="cfg-hint">
            Com {fmtNum(limit)} tokens ele cabe. Reiniciar desliga o Ollama e tira da memória os
            modelos dele que estiverem carregados; o limite fica em Configurar.
          </p>
        )}
        {error && (
          <p className="cfg-error" role="alert">
            {error}
          </p>
        )}
        <div className="cfg-foot">
          <button type="button" className="btn sm" onClick={onClose}>
            Cancelar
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
            Carregar assim mesmo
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
              Limitar a {fmtNum(limit)} tokens e reiniciar o Ollama
            </button>
          )}
        </div>
      </div>
    </Dialog>
  );
}

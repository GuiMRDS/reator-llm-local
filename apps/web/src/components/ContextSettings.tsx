import { useId, useState } from "react";
import type { RuntimeView } from "@reator-llm-local/shared";
import { LIMIT_CHOICES, limitNote } from "../logic/context.ts";
import { Dialog } from "./Dialog.tsx";

export interface ContextSettingsProps {
  runtime: RuntimeView;
  /** null = no limit (each model its own maximum). */
  limit: number | null;
  /** Resolves with the problem in the user's words, or null when saved. */
  onSave: (limit: number | null) => Promise<string | null>;
  onClose: () => void;
}

/** The context limit of Ollama or LM Studio (ADR-0017): none by default. */
export function ContextSettings({ runtime, limit, onSave, onClose }: ContextSettingsProps) {
  const [value, setValue] = useState(limit);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const note = useId();

  return (
    <Dialog
      title={`Configurar ${runtime.displayName}`}
      label="Contexto dos modelos"
      onClose={onClose}
    >
      <form
        className="cfg"
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          void onSave(value).then((err) => {
            setBusy(false);
            setError(err);
            if (!err) onClose();
          });
        }}
      >
        <label className="cfg-field">
          <span className="label">Contexto do {runtime.displayName}</span>
          <select
            value={value ?? ""}
            aria-describedby={note}
            onChange={(e) => {
              setValue(e.target.value === "" ? null : Number(e.target.value));
              setError(null);
            }}
          >
            {LIMIT_CHOICES.map((c) => (
              <option key={c.value ?? "max"} value={c.value ?? ""}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        <p className="cfg-hint" id={note}>
          {limitNote(runtime)}
        </p>
        {error && (
          <p className="cfg-error" role="alert">
            {error}
          </p>
        )}
        <div className="cfg-foot">
          <button type="button" className="btn sm" onClick={onClose}>
            Cancelar
          </button>
          <button className="btn sm primary" disabled={busy}>
            Salvar
          </button>
        </div>
      </form>
    </Dialog>
  );
}

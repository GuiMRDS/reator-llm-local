import { useId, useState } from "react";
import { tr, type RuntimeView } from "@reator-llm-local/shared";
import { limitChoices, limitNote } from "../logic/context.ts";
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
      title={tr(`Configurar ${runtime.displayName}`, `Configure ${runtime.displayName}`)}
      label={tr("Contexto dos modelos", "Model context")}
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
          <span className="label">
            {tr("Contexto do", "Context of")} {runtime.displayName}
          </span>
          <select
            value={value ?? ""}
            aria-describedby={note}
            onChange={(e) => {
              setValue(e.target.value === "" ? null : Number(e.target.value));
              setError(null);
            }}
          >
            {limitChoices().map((c) => (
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
            {tr("Cancelar", "Cancel")}
          </button>
          <button className="btn sm primary" disabled={busy}>
            {tr("Salvar", "Save")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

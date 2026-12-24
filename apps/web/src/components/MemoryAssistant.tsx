import { useEffect, useId, useState } from "react";
import {
  tr,
  type AssistantQuery,
  type AssistantView,
  type ExecutionProfile,
  type KvCacheType,
} from "@reator-llm-local/shared";
import {
  budgetLine,
  confirmText,
  contextChoices,
  estimateLine,
  fitLine,
  initialChoice,
  machineLine,
  measuredLine,
  memoryLine,
  modelLine,
  SPEED_LABEL,
} from "../logic/assistant.ts";
import { fmtNum, formatBytes } from "../logic/present.ts";
import { CopyField } from "./CopyField.tsx";
import { Dialog } from "./Dialog.tsx";

export interface MemoryAssistantProps {
  modelId: string;
  /** Where the model is now, from the live snapshot. */
  status: "idle" | "loading" | "loaded";
  /** Busy with something else (another Ação or a test): loading waits. */
  busy: boolean;
  fetchView: (q: AssistantQuery) => Promise<AssistantView>;
  /** Resolves with the problem in the user's words, or null when loaded. */
  onLoad: (profile: ExecutionProfile) => Promise<string | null>;
  onCancelLoad: () => void;
  /** Closes the Assistente and opens the Teste de modelo of this model. */
  onTest: () => void;
  onClose: () => void;
}

/**
 * Assistente de memória (ADR-0015): profiles for this machine, fastest first, with their
 * memory, speed, warnings and the exact llama-server command.
 */
export function MemoryAssistant({
  modelId,
  status,
  busy,
  fetchView,
  onLoad,
  onCancelLoad,
  onTest,
  onClose,
}: MemoryAssistantProps) {
  /** null: the model's own maximum (ADR-0017). */
  const [contextSize, setContextSize] = useState<number | null>(null);
  const [kvCache, setKvCache] = useState<KvCacheType>("f16");
  const [view, setView] = useState<AssistantView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [choice, setChoice] = useState(0);
  const [confirmed, setConfirmed] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [adopted, setAdopted] = useState(false);
  const name = useId();

  useEffect(() => {
    let live = true;
    fetchView({ modelId, kvCache, ...(contextSize !== null && { contextSize }) }).then(
      (v) => {
        if (!live) return;
        // The first time, open on the user's own last choice (its context and cache).
        if (!adopted && v.lastChosen) {
          setAdopted(true);
          if (v.lastChosen.contextSize !== v.contextSize || v.lastChosen.kvCache !== v.kvCache) {
            setContextSize(v.lastChosen.contextSize);
            setKvCache(v.lastChosen.kvCache);
            return;
          }
        }
        setAdopted(true);
        setError(null);
        setView(v);
        setChoice(initialChoice(v));
        setConfirmed(false);
      },
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
    // `adopted` only matters for the first answer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchView, modelId, contextSize, kvCache]);

  const chosen = view?.profiles[choice] ?? null;
  const needsConfirm = chosen?.needsConfirm ?? false;
  const canLoad = chosen !== null && status === "idle" && !busy && (!needsConfirm || confirmed);
  const fit = view ? fitLine(view) : null;
  const largestFit = view?.largestFit ?? null;

  return (
    <Dialog
      title={tr("Assistente de memória", "Memory assistant")}
      label={modelId}
      onClose={onClose}
      className="wide"
    >
      <div className="asst">
        {view && (
          <div className="asst-facts">
            <p>{modelLine(view)}</p>
            <p>{machineLine(view)}</p>
            <p className="asst-dim">{budgetLine(view)}</p>
          </div>
        )}

        <div className="asst-opts">
          <label className="cfg-field">
            <span className="label">{tr("Contexto", "Context")}</span>
            <select
              value={contextSize ?? view?.contextSize ?? ""}
              onChange={(e) => setContextSize(Number(e.target.value))}
            >
              {contextChoices(view?.model.contextLength ?? null, largestFit).map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <label className="asst-check">
            <input
              type="checkbox"
              checked={kvCache === "q8_0"}
              onChange={(e) => setKvCache(e.target.checked ? "q8_0" : "f16")}
            />
            {tr(
              "Cache KV menor (q8_0): quase metade da memória do contexto",
              "Smaller KV cache (q8_0): almost half the context's memory",
            )}
          </label>
          {view && (
            <span className="asst-dim">
              {tr("Cache para este contexto:", "Cache for this context:")}{" "}
              {formatBytes(view.model.kvBytes)}
            </span>
          )}
        </div>

        {error && (
          <p className="cfg-error" role="alert">
            {error}
          </p>
        )}
        {!view && !error && (
          <p className="asst-dim">
            {tr("Lendo o modelo e a memória livre…", "Reading the model and the free memory…")}
          </p>
        )}
        {fit && largestFit !== null && (
          <div className="asst-fit" role="status">
            <p>{fit}</p>
            <button type="button" className="btn sm" onClick={() => setContextSize(largestFit)}>
              {tr("Usar", "Use")} {fmtNum(largestFit)} tokens
            </button>
          </div>
        )}
        {/* The largest context that fits already says what to do. */}
        {view?.verdict && !fit && (
          <p className="asst-verdict" role="status">
            {view.verdict}
          </p>
        )}

        {view && view.profiles.length > 0 && (
          <fieldset className="asst-profiles">
            <legend className="label">
              {tr(
                "Perfis de execução, do mais rápido ao mais econômico",
                "Execution profiles, from the fastest to the most frugal",
              )}
            </legend>
            {view.profiles.map((p, i) => {
              const measured = measuredLine(p);
              return (
                <label
                  key={p.kind}
                  className="asst-profile"
                  data-checked={i === choice || undefined}
                >
                  <input
                    type="radio"
                    name={name}
                    checked={i === choice}
                    onChange={() => {
                      setChoice(i);
                      setConfirmed(false);
                      setLoadError(null);
                    }}
                  />
                  <span className="asst-profile-body">
                    <span className="asst-profile-head">
                      <b>{p.title}</b>
                      <span className={`asst-speed ${p.speed}`}>{SPEED_LABEL[p.speed]}</span>
                    </span>
                    <span>{p.placement}</span>
                    <span className="asst-dim">
                      {memoryLine(p, view.machine.unified)} · {estimateLine(p)}
                    </span>
                    {measured && (
                      <span className={p.measured?.outcome === "failed" ? "asst-bad" : "asst-good"}>
                        {measured}
                      </span>
                    )}
                    {p.warnings.map((w) => (
                      <span key={w} className="asst-warn">
                        {w}
                      </span>
                    ))}
                  </span>
                </label>
              );
            })}
          </fieldset>
        )}

        {chosen && (
          <>
            <CopyField
              label={tr("Comando do llama-server", "llama-server command")}
              value={chosen.command}
            />
            {needsConfirm && status === "idle" && view && (
              <label className="asst-check asst-confirm">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                {confirmText(chosen, view)}
              </label>
            )}
          </>
        )}

        {loadError && (
          <p className="cfg-error" role="alert">
            {loadError}
          </p>
        )}

        <div className="cfg-foot">
          {status === "loaded" ? (
            <>
              <span className="asst-dim">
                {tr("O modelo está na memória.", "The model is in memory.")}
              </span>
              <button type="button" className="btn sm primary" onClick={onTest}>
                {tr("Testar agora", "Test now")}
              </button>
            </>
          ) : status === "loading" ? (
            <>
              <span className="asst-dim" role="status">
                {tr("Carregando…", "Loading…")}
              </span>
              <button type="button" className="btn sm danger" onClick={onCancelLoad}>
                {tr("Cancelar", "Cancel")}
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn sm" onClick={onClose}>
                {tr("Fechar", "Close")}
              </button>
              <button
                type="button"
                className="btn sm primary"
                disabled={!canLoad}
                onClick={() => {
                  if (!chosen) return;
                  setLoadError(null);
                  void onLoad(chosen.profile).then(setLoadError);
                }}
              >
                {tr("Carregar com este perfil", "Load with this profile")}
              </button>
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}

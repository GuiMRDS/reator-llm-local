import { useEffect, useRef } from "react";
import type { Action, Model, RuntimeView } from "@reator-llm-local/shared";
import type { TestState } from "../logic/model-test.ts";
import { formatBytes, kindLabel, modelControls, modelDetails, rowView } from "../logic/present.ts";
import { Icon } from "./Icon.tsx";
import { ModelTestCard } from "./ModelTestCard.tsx";

/** Lane color per Runtime (left stripe of each row). */
const TINT: Record<string, string> = {
  ollama: "var(--yellow)",
  lmstudio: "var(--coolant)",
  llamacpp: "#a78bfa",
};

export interface ModelRowProps {
  runtime: RuntimeView;
  model: Model;
  index: number;
  onAction: (action: Action) => void;
  /** The Teste de modelo card of this row, when it is the open one. */
  test?: TestState | null;
  onToggleTest?: () => void;
  onRunTest?: (prompt: string) => void;
  onCancelTest?: () => void;
  onCloseTest?: () => void;
  /** Agents using this model through the Gateway now (ADR-0013): a test measures less. */
  agentTraffic?: string[];
  /** llama.cpp models (ADR-0015): opens the Assistente de memória. */
  onAssistant?: () => void;
  /** Replaces the plain load (llama.cpp: last profile that worked, else the Assistente). */
  onLoad?: () => void;
}

const noop = () => {};

export function ModelRow({
  runtime,
  model: m,
  index,
  onAction,
  test = null,
  onToggleTest = noop,
  onRunTest = noop,
  onCancelTest = noop,
  onCloseTest = noop,
  agentTraffic = [],
  onAssistant,
  onLoad,
}: ModelRowProps) {
  const c = modelControls(runtime, m);
  const testButton = useRef<HTMLButtonElement>(null);
  const cardId = `mtest-${runtime.id}-${m.id}`.replace(/[^\w-]/g, "-");
  const open = test !== null;
  // Closing the card gives focus back to "Testar" (if focus was lost with the card).
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open && document.activeElement === document.body) {
      testButton.current?.focus();
    }
    wasOpen.current = open;
  }, [open]);
  const target = { runtimeId: runtime.id, modelId: m.id };
  const v = rowView(runtime, m, c);
  // An open Teste de modelo keeps its "Testar" toggle, whatever happens to the model.
  const showTest = v.actions.includes("test") || open;
  return (
    <>
      <div
        className="row enter"
        data-loaded={c.loaded || undefined}
        style={{
          ["--tint" as string]: TINT[runtime.id] ?? "var(--dim)",
          animationDelay: `${500 + index * 70}ms`,
        }}
        aria-label={m.id}
      >
        <div className="m-name">
          <div className="m-id">
            <span
              className="kind"
              role="img"
              aria-label={kindLabel[m.kind]}
              title={kindLabel[m.kind]}
            >
              <Icon name={m.kind === "embedding" ? "vector" : "chat"} size={14} />
            </span>
            <span className="m-id-text" title={m.id}>
              {m.id}
            </span>
          </div>
          <div className="m-rt">{modelDetails(runtime, m)}</div>
        </div>
        <span className="cell">{formatBytes(m.sizeBytes)}</span>
        {v.memory ? (
          <div className="mem">
            <div className={`mem-bar ${v.memory.busy ? "busy" : ""}`}>
              <span style={{ width: `${v.memory.share * 100}%` }} />
            </div>
            <span className="mem-text">{v.memory.text}</span>
          </div>
        ) : (
          <span className="mem-none" title="Fora da memória">
            —<span className="sr-only">Fora da memória</span>
          </span>
        )}
        <div className="row-actions">
          {v.hint && !open && <span className="row-hint">{v.hint}</span>}
          {onAssistant && v.actions.includes("load") && (
            <button
              className="btn sm asst-open"
              aria-label={`Assistente de memória: ${m.id}`}
              title="Assistente de memória: como colocar este modelo na memória"
              aria-haspopup="dialog"
              onClick={onAssistant}
            >
              <Icon name="layers" size={14} />
            </button>
          )}
          {showTest && (
            <button
              ref={testButton}
              className="btn sm"
              aria-disabled={!c.canTest && !open ? true : undefined}
              aria-expanded={open}
              aria-controls={open ? cardId : undefined}
              title={!open && c.testHint ? c.testHint : undefined}
              aria-label={`Testar ${m.id}`}
              onClick={() => {
                if (c.canTest || open) onToggleTest();
              }}
            >
              <Icon name="pulse" size={14} />
              Testar
            </button>
          )}
          {v.actions.includes("cancel") && (
            <button
              className="btn sm danger"
              onClick={() => onAction({ kind: "cancel", runtimeId: runtime.id })}
              title="Interrompe o carregamento e libera a memória. O arquivo do modelo não é afetado."
            >
              <Icon name="x" size={14} />
              Cancelar
            </button>
          )}
          {v.actions.includes("unload") && (
            <button
              className="btn sm"
              disabled={!c.canUnload}
              onClick={() => onAction({ kind: "unload", ...target })}
            >
              <Icon name="unload" size={14} />
              Descarregar
            </button>
          )}
          {v.actions.includes("load") && (
            <button
              className="btn sm primary"
              disabled={!c.canLoad}
              onClick={() => (onLoad ? onLoad() : onAction({ kind: "load", ...target }))}
            >
              <Icon name="load" size={14} />
              Carregar
            </button>
          )}
        </div>
      </div>
      {test && (
        <ModelTestCard
          id={cardId}
          modelId={m.id}
          where={runtime.displayName}
          embedding={m.kind === "embedding"}
          mayLoad={false}
          agentTraffic={agentTraffic}
          state={test}
          onRun={onRunTest}
          onCancel={onCancelTest}
          onClose={onCloseTest}
        />
      )}
    </>
  );
}

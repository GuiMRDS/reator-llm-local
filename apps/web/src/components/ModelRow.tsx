import { useEffect, useRef } from "react";
import type { Action, Model, RuntimeView } from "@reator-llm-local/shared";
import type { TestState } from "../logic/model-test.ts";
import { formatBytes, kindLabel, memoryLabel, modelControls } from "../logic/present.ts";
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
  // Share of the GPU budget used by this model (8 GB card on the reference machine).
  const pct = m.loaded?.totalBytes ? Math.max(6, (m.loaded.totalBytes / 8.6e9) * 100) : 0;
  const memText =
    c.pending === "loading"
      ? "carregando…"
      : c.pending === "unloading"
        ? "descarregando…"
        : c.pending === "testing"
          ? "testando…"
          : c.loaded
            ? memoryLabel(m)
            : "fora da memória";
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
        <div>
          <div className="m-id">{m.id}</div>
          <div className="m-rt">{runtime.displayName}</div>
        </div>
        <span className="kind">
          <Icon name={m.kind === "embedding" ? "vector" : "chat"} size={14} />
          {kindLabel[m.kind]}
        </span>
        <span className="cell">{m.family ?? "—"}</span>
        <span className="cell">{m.parameterSize ?? "—"}</span>
        <span className="cell">{m.quantization ?? "—"}</span>
        <span className="cell">{formatBytes(m.sizeBytes)}</span>
        <div className="mem">
          <div className={`mem-bar ${c.pending && c.pending !== "testing" ? "busy" : ""}`}>
            <span style={{ width: `${pct}%` }} />
          </div>
          <span className="mem-text">{memText}</span>
        </div>
        <div className="row-actions">
          {onAssistant && (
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
          {c.pending === "loading" ? (
            <button
              className="btn sm danger"
              onClick={() => onAction({ kind: "cancel", runtimeId: runtime.id })}
              title="Interrompe o carregamento e libera a memória. O arquivo do modelo não é afetado."
            >
              <Icon name="x" size={14} />
              Cancelar
            </button>
          ) : c.loaded ? (
            <button
              className="btn sm"
              disabled={!c.canUnload}
              onClick={() => onAction({ kind: "unload", ...target })}
            >
              <Icon name="unload" size={14} />
              Descarregar
            </button>
          ) : (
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

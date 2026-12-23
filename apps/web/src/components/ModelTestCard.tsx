import { agentTrafficText } from "../logic/agents.ts";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  tr,
  modelTestDefaultPrompt,
  MODEL_TEST_EMBED_TEXT,
  MODEL_TEST_PROMPT_MAX,
} from "@reator-llm-local/shared";
import {
  mayLoadText,
  reasoningOnly,
  resultHeadline,
  resultMetrics,
  type TestState,
} from "../logic/model-test.ts";
import { fmtNum } from "../logic/present.ts";
import { Icon } from "./Icon.tsx";

export interface ModelTestCardProps {
  id: string;
  modelId: string;
  /** Where the model is: "Ollama", "192.168.0.50:8080". */
  where: string;
  embedding: boolean;
  /** The server can't say what's in memory (warn before sending). */
  mayLoad: boolean;
  state: TestState;
  onRun: (prompt: string) => void;
  onCancel: () => void;
  onClose: () => void;
  /** Agents using the model through the Gateway now (ADR-0013): the numbers come out lower. */
  agentTraffic?: string[];
  /** Extra controls above the question (the model picker in Servidores). */
  children?: ReactNode;
}

/**
 * Teste de modelo (ADR-0010): one bounded question, the answer streaming as plain text,
 * then ✅/❌ with its numbers. Escape cancels a running test, or closes the card.
 */
export function ModelTestCard({
  id,
  modelId,
  where,
  embedding,
  mayLoad,
  agentTraffic = [],
  state,
  onRun,
  onCancel,
  onClose,
  children,
}: ModelTestCardProps) {
  const [prompt, setPrompt] = useState(modelTestDefaultPrompt);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const runRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const uid = useId();
  const running = state.phase === "running";
  const r = state.result;
  const empty = !prompt.trim();

  // Focus lands on the question (or the button, for embeddings) when the card opens.
  useEffect(() => {
    (fieldRef.current ?? runRef.current)?.focus();
  }, []);
  // The whole card stays in view inside its list, when it opens and when the result shows.
  useEffect(() => {
    cardRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [state.phase]);

  const showMayLoad = r?.mayLoad ?? mayLoad;
  const answerText =
    state.answer ||
    (r?.reasoningOnly
      ? reasoningOnly()
      : running
        ? state.reasoning
          ? tr("raciocinando…", "reasoning…")
          : tr("aguardando o primeiro token…", "waiting for the first token…")
        : "");

  return (
    <section
      ref={cardRef}
      id={id}
      className="mtest"
      aria-label={tr(`Teste de modelo: ${modelId}`, `Model test: ${modelId}`)}
      data-outcome={r?.outcome}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        if (running) onCancel();
        else onClose();
      }}
    >
      {/* Two compact columns (it lives inside a list that may be short): the question on
          the left, the answer and its numbers on the right. */}
      <div className="mtest-in">
        <header className="mtest-head">
          <span className="label">{tr("Teste de modelo", "Model test")}</span>
          <span className="m-id">{modelId}</span>
          <span className="m-rt">{where}</span>
        </header>
        {children}
        <form
          className="mtest-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (running) onCancel();
            else if (embedding || !empty) onRun(embedding ? MODEL_TEST_EMBED_TEXT : prompt.trim());
          }}
        >
          {embedding ? (
            <p className="mtest-embed">
              {tr(
                "Gera o embedding desta frase fixa:",
                "Generates the embedding of this fixed sentence:",
              )}{" "}
              <q>{MODEL_TEST_EMBED_TEXT}</q>
            </p>
          ) : (
            <>
              {/* The header already says "Teste de modelo": the label stays for screen readers
                  and keeps the card short enough for a 768 px tall screen. */}
              <label htmlFor={`${uid}-q`} className="sr-only">
                {tr("Pergunta de teste", "Test question")}
              </label>
              <textarea
                id={`${uid}-q`}
                ref={fieldRef}
                value={prompt}
                maxLength={MODEL_TEST_PROMPT_MAX}
                rows={2}
                readOnly={running}
                aria-describedby={`${uid}-count`}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  // Enter sends; Shift+Enter breaks the line.
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    e.currentTarget.form?.requestSubmit();
                  }
                }}
              />
            </>
          )}
          <div className="mtest-send">
            {!embedding && (
              <span className="mtest-count" id={`${uid}-count`}>
                {fmtNum(prompt.length)}/{fmtNum(MODEL_TEST_PROMPT_MAX)}{" "}
                {tr("caracteres", "characters")}
              </span>
            )}
            {/* One button: Enviar turns into Cancelar, so keyboard focus stays on it. */}
            <button
              ref={runRef}
              className={`btn sm ${running ? "danger" : "primary"}`}
              disabled={!running && !embedding && empty}
            >
              <Icon name={running ? "x" : embedding ? "vector" : "chat"} size={14} />
              {running
                ? tr("Cancelar", "Cancel")
                : embedding
                  ? tr("Testar embedding", "Test embedding")
                  : tr("Enviar", "Send")}
            </button>
          </div>
        </form>
      </div>

      <div className="mtest-out">
        {showMayLoad && <p className="mtest-warn">{mayLoadText()}</p>}
        {agentTraffic.length > 0 && <p className="mtest-warn">{agentTrafficText(agentTraffic)}</p>}
        {!embedding && (
          <div
            className="mtest-answer"
            role="log"
            aria-label={tr("Resposta do modelo", "The model's answer")}
            data-placeholder={!state.answer || undefined}
            tabIndex={0}
          >
            {answerText || tr("A resposta aparece aqui.", "The answer shows up here.")}
          </div>
        )}
        <div className="mtest-result" role="status" aria-live="polite">
          {r && (
            <>
              <div className="mtest-verdict">
                <span aria-hidden="true">
                  {r.outcome === "ok" ? "✅" : r.outcome === "failed" ? "❌" : "⏹"}
                </span>
                {resultHeadline(r)}
              </div>
              {r.outcome !== "cancelled" && (
                <dl className="mtest-metrics">
                  {resultMetrics(r).map((m) => (
                    <div key={m.label}>
                      <dt className="label">{m.label}</dt>
                      <dd>{m.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </>
          )}
          {running && <span className="mtest-running">{tr("Testando…", "Testing…")}</span>}
          {!r && !running && embedding && (
            <span className="mtest-idle">
              {tr("O resultado aparece aqui.", "The result shows up here.")}
            </span>
          )}
        </div>
      </div>

      <button
        className="btn sm mtest-close"
        onClick={onClose}
        aria-label={tr("Fechar teste", "Close test")}
      >
        <Icon name="x" size={14} />
      </button>
    </section>
  );
}

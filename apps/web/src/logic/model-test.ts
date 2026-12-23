import {
  tr,
  MODEL_TEST_MAX_TOKENS,
  type ModelTestEvent,
  type ModelTestResult,
} from "@reator-llm-local/shared";
import { fmtNum } from "./present.ts";

/** Pure rules for the Teste de modelo card (ADR-0010). */

/** What is being tested: a Runtime's loaded model, or a model on a listed server. */
export type TestTarget =
  | { kind: "runtime"; runtimeId: string; modelId: string; embedding: boolean }
  | { kind: "server"; url: string; serverName: string; modelId: string; mayLoad: boolean };

export interface TestState {
  phase: "idle" | "running" | "done";
  /** The answer so far (plain text; reasoning is never shown). */
  answer: string;
  /** Reasoning tokens arrived (the model is "thinking"). */
  reasoning: boolean;
  result: ModelTestResult | null;
}

export const idleTest: TestState = { phase: "idle", answer: "", reasoning: false, result: null };
export const runningTest: TestState = { ...idleTest, phase: "running" };

/** One stream line applied to the card's state. */
export function applyTestEvent(s: TestState, e: ModelTestEvent): TestState {
  switch (e.type) {
    case "token":
      return { ...s, answer: s.answer + e.text };
    case "reasoning":
      return s.reasoning ? s : { ...s, reasoning: true };
    case "result":
      return { ...s, phase: "done", result: e.result };
  }
}

/** A result made on this side (the Daemon refused, the connection dropped, Cancelar). */
export function localResult(
  outcome: ModelTestResult["outcome"],
  reason: string,
  embedding = false,
): ModelTestResult {
  return {
    testKind: embedding ? "embedding" : "chat",
    outcome,
    reason,
    firstTokenMs: null,
    tokensPerSecond: null,
    tokens: null,
    totalMs: 0,
    estimated: false,
    dimensions: null,
    reasoningOnly: false,
    mayLoad: false,
  };
}

/** "310 ms", "1,8 s", "12 s". */
export function fmtMs(ms: number): string {
  if (ms < 1000) return `${fmtNum(Math.round(ms))} ms`;
  const s = ms / 1000;
  return `${fmtNum(s, s < 10 ? 1 : 0)} s`;
}

/** "42,5 tokens/s", or "≈ 42,5 tokens/s" when the server didn't report its own timing. */
export function fmtSpeed(tokensPerSecond: number, estimated: boolean): string {
  return `${estimated ? "≈ " : ""}${fmtNum(tokensPerSecond, 1)} tokens/s`;
}

export interface Metric {
  label: string;
  value: string;
}

/** The numbers under ✅/❌, in the order the card shows them. */
export function resultMetrics(r: ModelTestResult): Metric[] {
  const out: Metric[] = [];
  if (r.testKind === "embedding") {
    if (r.dimensions !== null)
      out.push({ label: tr("Dimensões", "Dimensions"), value: fmtNum(r.dimensions) });
  } else {
    if (r.firstTokenMs !== null)
      out.push({ label: tr("1º token", "1st token"), value: fmtMs(r.firstTokenMs) });
    if (r.tokensPerSecond !== null) {
      out.push({
        label: tr("Velocidade", "Speed"),
        value: fmtSpeed(r.tokensPerSecond, r.estimated),
      });
    }
    if (r.tokens !== null)
      out.push({ label: tr("Tokens gerados", "Tokens generated"), value: fmtNum(r.tokens) });
  }
  if (r.totalMs > 0) out.push({ label: tr("Tempo total", "Total time"), value: fmtMs(r.totalMs) });
  return out;
}

/** The one line the screen reader announces when the test ends. */
export function resultHeadline(r: ModelTestResult): string {
  if (r.outcome === "cancelled") return tr("Teste cancelado.", "Test cancelled.");
  if (r.outcome === "failed") return r.reason ?? tr("O teste falhou.", "The test failed.");
  if (r.testKind === "embedding")
    return tr("O modelo gerou o embedding.", "The model generated the embedding.");
  return r.reasoningOnly
    ? tr("O modelo respondeu só com raciocínio.", "The model answered with reasoning only.")
    : tr("O modelo respondeu.", "The model answered.");
}

/** Shown in place of an answer when every token went to reasoning. */
export const reasoningOnly = () =>
  tr(
    `O modelo só gerou raciocínio dentro do limite de ${MODEL_TEST_MAX_TOKENS} tokens.`,
    `The model only generated reasoning within the limit of ${MODEL_TEST_MAX_TOKENS} tokens.`,
  );

/** Warning for servers that can't say which models are in memory. */
export const mayLoadText = () =>
  tr(
    "Este servidor não informa o que está na memória; ele pode carregar o modelo para responder.",
    "This server doesn't say what is in memory; it may load the model to answer.",
  );

export const testTargetKey = (t: TestTarget) =>
  t.kind === "runtime" ? `rt:${t.runtimeId}/${t.modelId}` : `srv:${t.url}/${t.modelId}`;

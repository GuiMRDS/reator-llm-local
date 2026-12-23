import {
  modelTestDefaultPrompt,
  type Action,
  type ModelTestEvent,
  type ModelTestResult,
  tr,
} from "@reator-llm-local/shared";
import type { McpActionOutput, McpTestOutput } from "@reator-llm-local/shared/mcp";
import type { ReatorReadView } from "./tools.ts";

/**
 * What the MCP may change, at the "control" level only (ADR-0012): the Supervisor's own
 * Ações and Teste de modelo, with their locks. Nothing else.
 */
export interface ReatorControl {
  perform(action: Action): Promise<void>;
  test(
    request: { runtimeId: string; modelId: string; prompt: string },
    signal?: AbortSignal,
  ): AsyncIterable<ModelTestEvent>;
}

/** A refusal or failure the agent should read (the tool answers with isError). */
export class McpToolError extends Error {}

/**
 * The Ações an agent may ask for (ADR-0012). Deleting and downloading models are the user's
 * alone (ADR-0016): no MCP tool can name them.
 */
export type McpAllowedAction = Extract<
  Action,
  { kind: "start" | "stop" | "load" | "unload" | "cancel" }
>;

/** Supervisor errors carry a code and a message for the user; the agent gets both. */
function toToolError(err: unknown): McpToolError {
  const code = (err as { code?: unknown }).code;
  const message = err instanceof Error ? err.message : String(err);
  return new McpToolError(typeof code === "string" ? `${code}: ${message}` : message);
}

/** "carregar qwen3:8b": what an agent asked for, in the user's words (Aviso, Histórico). */
export function describeAction(
  view: ReatorReadView,
  action: McpAllowedAction | { kind: "test"; runtimeId: string; modelId: string },
): string {
  const name =
    view.snapshot().runtimes.find((r) => r.id === action.runtimeId)?.displayName ??
    action.runtimeId;
  switch (action.kind) {
    case "start":
      return tr(`ligar ${name}`, `start ${name}`);
    case "stop":
      return tr(`desligar ${name}`, `stop ${name}`);
    case "load":
      return tr(`carregar ${action.modelId}`, `load ${action.modelId}`);
    case "unload":
      return tr(`descarregar ${action.modelId}`, `unload ${action.modelId}`);
    case "cancel":
      return tr(
        `cancelar o que está em andamento em ${name}`,
        `cancel what is in progress on ${name}`,
      );
    case "test":
      return tr(`testar ${action.modelId}`, `test ${action.modelId}`);
  }
}

const runtimeAfter = (view: ReatorReadView, runtimeId: string): McpActionOutput["runtime"] => {
  const r = view.snapshot().runtimes.find((x) => x.id === runtimeId);
  return r
    ? { id: r.id, state: r.state, loadedModels: r.models.filter((m) => m.loaded).map((m) => m.id) }
    : null;
};

const DONE: Record<McpAllowedAction["kind"], string> = {
  start: "Runtime started.",
  stop: "Runtime stopped.",
  load: "Model loaded.",
  unload: "Model unloaded.",
  cancel: "Cancelled; what had begun was undone.",
};

export interface RunOptions {
  /** Past this, answer "still in progress" without cancelling (clients time out). */
  waitMs?: number;
  /** How often to report progress while waiting. */
  progressEveryMs?: number;
  onProgress?: (elapsedMs: number) => void;
}

/**
 * Runs an Ação through the Supervisor. Resolves when it is done or, past `waitMs`, with
 * `done: false` while the Ação keeps running. Refusals and failures throw McpToolError.
 */
export async function runAction(
  view: ReatorReadView,
  control: ReatorControl,
  action: McpAllowedAction,
  opts: RunOptions = {},
): Promise<McpActionOutput> {
  const runtime = view.snapshot().runtimes.find((r) => r.id === action.runtimeId);
  if (action.kind === "load" && runtime?.processPerModel) {
    // Placing a llama.cpp model in memory takes a Perfil de execução and, for large ones, the
    // user's confirmation of the RAM it takes (ADR-0014): a person does it in the Reator.
    throw new McpToolError(
      `not_allowed: ${runtime.displayName} models are loaded by a person in the Reator, with an execution profile (Assistente de memória). Agents may unload them and test loaded ones.`,
    );
  }
  const waitMs = opts.waitMs ?? 50_000;
  const every = opts.progressEveryMs ?? 5_000;
  const started = Date.now();
  const running = control.perform(action);
  // The Ação may outlive this call: its failure is the Supervisor's to report (Aviso).
  running.catch(() => {});
  const ticker = setInterval(() => opts.onProgress?.(Date.now() - started), every);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const finished = await Promise.race([
      running.then(() => true),
      new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), waitMs))),
    ]);
    return {
      done: finished,
      message: finished
        ? DONE[action.kind]
        : `Still in progress after ${Math.round(waitMs / 1000)} s; it keeps running. Follow it with get_status (pendingAction), or stop it with cancel.`,
      runtime: runtimeAfter(view, action.runtimeId),
    };
  } catch (err) {
    throw toToolError(err);
  } finally {
    clearInterval(ticker);
    if (timer) clearTimeout(timer);
  }
}

/** Teste de modelo with the default question: only the numbers come back, never the text. */
export async function runTest(
  control: ReatorControl,
  request: { runtimeId: string; modelId: string },
  signal?: AbortSignal,
): Promise<McpTestOutput> {
  let result: ModelTestResult | null = null;
  try {
    for await (const e of control.test({ ...request, prompt: modelTestDefaultPrompt() }, signal)) {
      if (e.type === "result") result = e.result;
    }
  } catch (err) {
    throw toToolError(err);
  }
  if (!result) throw new McpToolError("The test ended without a result.");
  return {
    outcome: result.outcome,
    reason: result.reason,
    testKind: result.testKind,
    firstTokenMs: result.firstTokenMs,
    tokensPerSecond: result.tokensPerSecond,
    tokens: result.tokens,
    totalMs: result.totalMs,
    estimated: result.estimated,
    dimensions: result.dimensions,
  };
}

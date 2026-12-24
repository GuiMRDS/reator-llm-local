import {
  MODEL_TEST_TIMEOUT_MS,
  type ModelTestEvent,
  type ModelTestKind,
  type ModelTestResult,
  tr,
} from "@reator-llm-local/shared";
import { ActionCancelledError } from "./errors.ts";

/**
 * Teste de modelo (ADR-0010): one bounded question, or one embedding, sent over HTTP.
 * Shared by the Providers (Ollama, LM Studio) and by ServerDirectory. Every function:
 * - yields tokens as they arrive and ends with exactly one `result` (or returns it);
 * - turns failures (HTTP errors, timeout, a broken stream) into an `outcome: "failed"` result
 *   with a plain-language reason;
 * - throws ActionCancelledError when the caller's signal aborts ("Cancelar").
 */

export interface ChatTestOptions {
  prompt: string;
  maxTokens: number;
  signal?: AbortSignal;
}

export interface EmbedTestOptions {
  text: string;
  signal?: AbortSignal;
}

/** Injectable for tests: the time limit and the clock. */
export interface TestClock {
  timeoutMs?: number;
  now?: () => number;
}

/** Ollama reports a load this long (or longer) when the model wasn't in memory. */
const LOADED_DURING_TEST_NS = 1e9;

/** keep_alive -1 puts the expiry centuries away; anything past this year means "never". */
const NEVER_YEAR = 2200;

type Stream = AsyncGenerator<ModelTestEvent, void, void>;

const blank = (testKind: ModelTestKind): ModelTestResult => ({
  testKind,
  outcome: "failed",
  reason: null,
  firstTokenMs: null,
  tokensPerSecond: null,
  tokens: null,
  totalMs: 0,
  estimated: false,
  dimensions: null,
  reasoningOnly: false,
  mayLoad: false,
});

/** A test that ended before asking anything (model not in memory, Runtime down…). */
export function failedResult(testKind: ModelTestKind, reason: string): ModelTestResult {
  return { ...blank(testKind), reason };
}

/** The plain reason for an HTTP error, from the server's own message. */
export function friendlyReason(status: number | null, message: string): string {
  const m = message.toLowerCase();
  if (m.includes("does not support chat") || m.includes("does not support generate")) {
    return tr(
      "Este modelo não responde a perguntas (é de embedding?).",
      "This model doesn't answer questions (is it an embedding one?).",
    );
  }
  if (m.includes("does not support embed"))
    return tr("Este modelo não gera embeddings.", "This model doesn't generate embeddings.");
  if (status === 404 || m.includes("not found")) {
    return tr("O servidor não encontrou este modelo.", "The server didn't find this model.");
  }
  if (status === null) return tr("O servidor não respondeu.", "The server didn't answer.");
  return tr(
    `O servidor recusou o pedido (${status}): ${message || "sem detalhes"}`,
    `The server refused the request (${status}): ${message || "no details"}`,
  );
}

async function errorMessage(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  try {
    const j = JSON.parse(text) as { error?: string | { message?: unknown } } | null;
    const e = j?.error;
    if (typeof e === "string") return e;
    if (typeof e?.message === "string") return e.message;
  } catch {
    // not JSON
  }
  return text || res.statusText;
}

/** Lines of a streamed body (NDJSON or SSE), decoded as UTF-8. */
async function* lines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buf += decoder.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) yield line;
    }
  }
  buf += decoder.decode();
  if (buf.trim()) yield buf.trim();
}

/**
 * Runs one HTTP request under the test's limits: the caller's signal plus the 60 s timeout.
 * `run` receives the combined signal. Cancelling throws ActionCancelledError; the timeout and
 * network errors become a failed result.
 */
async function* guarded(
  testKind: ModelTestKind,
  clock: TestClock,
  signal: AbortSignal | undefined,
  run: (signal: AbortSignal, result: ModelTestResult, started: number) => Stream | Promise<void>,
): Stream {
  const now = clock.now ?? (() => performance.now());
  const timeoutMs = clock.timeoutMs ?? MODEL_TEST_TIMEOUT_MS;
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([timeout, signal]) : timeout;
  const result = blank(testKind);
  const started = now();
  try {
    const work = run(combined, result, started);
    if (work instanceof Promise) await work;
    else yield* work;
  } catch (err) {
    if (signal?.aborted) throw new ActionCancelledError();
    result.outcome = "failed";
    result.reason = timeout.aborted
      ? tr(
          `O modelo não respondeu em ${Math.round(timeoutMs / 1000)} s.`,
          `The model didn't answer in ${Math.round(timeoutMs / 1000)} s.`,
        )
      : err instanceof Error && err.message
        ? friendlyReason(null, err.message)
        : tr("O servidor não respondeu.", "The server didn't answer.");
  }
  if (signal?.aborted) throw new ActionCancelledError();
  result.totalMs = Math.round(now() - started);
  yield { type: "result", result };
}

async function post(url: string, body: unknown, signal: AbortSignal): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
}

/** Tokens per second, rounded to one decimal; null when it can't be known. */
const rate = (tokens: number | null, ms: number | null) =>
  tokens && ms && ms > 0 ? Math.round((tokens / (ms / 1000)) * 10) / 10 : null;

/**
 * The keep_alive to send so a test leaves the model's timer as it was (a request without it
 * resets Ollama's timer to 5 minutes): -1 when it never expires, else the seconds left.
 * null when the model isn't in memory.
 */
export async function ollamaKeepAlive(
  baseUrl: string,
  modelId: string,
  nowMs = Date.now(),
): Promise<number | null> {
  const res = await fetch(`${baseUrl}/api/ps`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(await errorMessage(res));
  const ps = (await res.json()) as { models?: { name?: string; expires_at?: string }[] };
  const m = ps.models?.find((x) => x.name === modelId);
  if (!m) return null;
  const expires = m.expires_at ? Date.parse(m.expires_at) : NaN;
  if (!Number.isFinite(expires) || new Date(expires).getUTCFullYear() > NEVER_YEAR) return -1;
  return Math.max(1, Math.ceil((expires - nowMs) / 1000));
}

interface OllamaChunk {
  error?: string;
  message?: { content?: string; thinking?: string };
  done?: boolean;
  eval_count?: number;
  eval_duration?: number;
  load_duration?: number;
}

/** Ollama's native chat API: POST /api/chat with stream, think off, the model's keep_alive. */
export function ollamaChatTest(
  baseUrl: string,
  modelId: string,
  opts: ChatTestOptions & { keepAlive: number },
  clock: TestClock = {},
): Stream {
  const now = clock.now ?? (() => performance.now());
  return guarded("chat", clock, opts.signal, async function* (signal, result, started) {
    const body = (think: boolean) => ({
      model: modelId,
      messages: [{ role: "user", content: opts.prompt }],
      stream: true,
      ...(think ? { think: false } : {}),
      keep_alive: opts.keepAlive,
      options: { num_predict: opts.maxTokens, temperature: 0 },
    });
    let res = await post(`${baseUrl}/api/chat`, body(true), signal);
    if (!res.ok) {
      const message = await errorMessage(res);
      // Older Ollama, or a model without the thinking switch: ask again without it.
      if (!message.toLowerCase().includes("think")) {
        result.reason = friendlyReason(res.status, message);
        return;
      }
      res = await post(`${baseUrl}/api/chat`, body(false), signal);
      if (!res.ok) {
        result.reason = friendlyReason(res.status, await errorMessage(res));
        return;
      }
    }
    let content = 0;
    let reasoning = 0;
    for await (const line of lines(res.body!)) {
      let j: OllamaChunk;
      try {
        j = JSON.parse(line) as OllamaChunk;
      } catch {
        continue;
      }
      if (j.error) {
        result.reason = friendlyReason(200, j.error);
        return;
      }
      const text = j.message?.content ?? "";
      const thinking = j.message?.thinking ?? "";
      if ((text || thinking) && result.firstTokenMs === null) {
        result.firstTokenMs = Math.round(now() - started);
      }
      if (text) {
        content++;
        yield { type: "token", text };
      }
      if (thinking) {
        reasoning++;
        yield { type: "reasoning" };
      }
      if (j.done) {
        result.tokens = j.eval_count ?? content + reasoning;
        result.estimated = j.eval_count === undefined;
        result.tokensPerSecond =
          j.eval_count && j.eval_duration
            ? Math.round((j.eval_count / (j.eval_duration / 1e9)) * 10) / 10
            : null;
        if ((j.load_duration ?? 0) >= LOADED_DURING_TEST_NS) {
          result.reason = tr(
            "O modelo não estava na memória: o Ollama o carregou para responder.",
            "The model wasn't in memory: Ollama loaded it to answer.",
          );
          return;
        }
      }
    }
    finishChat(result, content, reasoning);
  });
}

interface OpenAiChunk {
  error?: { message?: string } | string;
  choices?: {
    delta?: { content?: string | null; reasoning?: string; reasoning_content?: string };
  }[];
  usage?: { completion_tokens?: number } | null;
}

/** OpenAI-compatible chat (LM Studio, llama.cpp, vLLM, Ollama's /v1…): SSE stream. */
export function openAiChatTest(
  baseUrl: string,
  modelId: string,
  opts: ChatTestOptions & { mayLoad?: boolean },
  clock: TestClock = {},
): Stream {
  const now = clock.now ?? (() => performance.now());
  return guarded("chat", clock, opts.signal, async function* (signal, result, started) {
    result.mayLoad = opts.mayLoad ?? false;
    const body = (usage: boolean) => ({
      model: modelId,
      messages: [{ role: "user", content: opts.prompt }],
      stream: true,
      max_tokens: opts.maxTokens,
      temperature: 0,
      ...(usage ? { stream_options: { include_usage: true } } : {}),
    });
    let res = await post(`${baseUrl}/v1/chat/completions`, body(true), signal);
    if (!res.ok) {
      const message = await errorMessage(res);
      // Servers that don't know stream_options: ask again without it (tokens get estimated).
      if (!message.includes("stream_options")) {
        result.reason = friendlyReason(res.status, message);
        return;
      }
      res = await post(`${baseUrl}/v1/chat/completions`, body(false), signal);
      if (!res.ok) {
        result.reason = friendlyReason(res.status, await errorMessage(res));
        return;
      }
    }
    let content = 0;
    let reasoning = 0;
    let usageTokens: number | null = null;
    for await (const line of lines(res.body!)) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") break;
      let j: OpenAiChunk;
      try {
        j = JSON.parse(data) as OpenAiChunk;
      } catch {
        continue;
      }
      if (j.error) {
        const m = typeof j.error === "string" ? j.error : (j.error.message ?? "");
        result.reason = friendlyReason(200, m);
        return;
      }
      const delta = j.choices?.[0]?.delta;
      const text = delta?.content ?? "";
      const thinking = delta?.reasoning ?? delta?.reasoning_content ?? "";
      if ((text || thinking) && result.firstTokenMs === null) {
        result.firstTokenMs = Math.round(now() - started);
      }
      if (text) {
        content++;
        yield { type: "token", text };
      }
      if (thinking) {
        reasoning++;
        yield { type: "reasoning" };
      }
      if (typeof j.usage?.completion_tokens === "number") usageTokens = j.usage.completion_tokens;
    }
    const total = now() - started;
    result.tokens = usageTokens ?? content + reasoning;
    result.estimated = usageTokens === null;
    result.tokensPerSecond =
      result.firstTokenMs === null ? null : rate(result.tokens, total - result.firstTokenMs);
    finishChat(result, content, reasoning);
  });
}

/** ✅ when anything was generated (reasoning included), ❌ when the answer came back empty. */
function finishChat(result: ModelTestResult, content: number, reasoning: number) {
  if (content + reasoning === 0) {
    result.reason ??= tr("O modelo não gerou nenhum token.", "The model generated no tokens.");
    return;
  }
  result.outcome = "ok";
  result.reasoningOnly = content === 0;
}

/** Runs an embedding test to the end and returns its result. */
async function collect(stream: Stream): Promise<ModelTestResult> {
  for await (const e of stream) if (e.type === "result") return e.result;
  throw new Error("test ended without a result");
}

/** Ollama's /api/embed: one sentence, the vector's dimensions, the model's keep_alive kept. */
export function ollamaEmbedTest(
  baseUrl: string,
  modelId: string,
  opts: EmbedTestOptions & { keepAlive: number },
  clock: TestClock = {},
): Promise<ModelTestResult> {
  return collect(
    guarded("embedding", clock, opts.signal, async (signal, result) => {
      const res = await post(
        `${baseUrl}/api/embed`,
        { model: modelId, input: opts.text, keep_alive: opts.keepAlive },
        signal,
      );
      if (!res.ok) {
        result.reason = friendlyReason(res.status, await errorMessage(res));
        return;
      }
      const j = (await res.json()) as { embeddings?: number[][]; load_duration?: number };
      if ((j.load_duration ?? 0) >= LOADED_DURING_TEST_NS) {
        result.reason = tr(
          "O modelo não estava na memória: o Ollama o carregou para responder.",
          "The model wasn't in memory: Ollama loaded it to answer.",
        );
        return;
      }
      embedded(result, j.embeddings?.[0]);
    }),
  );
}

/** OpenAI-compatible /v1/embeddings. */
export function openAiEmbedTest(
  baseUrl: string,
  modelId: string,
  opts: EmbedTestOptions & { mayLoad?: boolean },
  clock: TestClock = {},
): Promise<ModelTestResult> {
  return collect(
    guarded("embedding", clock, opts.signal, async (signal, result) => {
      result.mayLoad = opts.mayLoad ?? false;
      const res = await post(
        `${baseUrl}/v1/embeddings`,
        { model: modelId, input: opts.text },
        signal,
      );
      if (!res.ok) {
        result.reason = friendlyReason(res.status, await errorMessage(res));
        return;
      }
      const j = (await res.json()) as { data?: { embedding?: number[] }[] };
      embedded(result, j.data?.[0]?.embedding);
    }),
  );
}

function embedded(result: ModelTestResult, vector: number[] | undefined) {
  if (!vector?.length) {
    result.reason = tr(
      "O servidor respondeu sem o vetor.",
      "The server answered without the vector.",
    );
    return;
  }
  result.outcome = "ok";
  result.dimensions = vector.length;
}

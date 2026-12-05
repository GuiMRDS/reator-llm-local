import type { GatewayApi } from "@reator-llm-local/shared";

/**
 * Reads a Runtime's answer as it streams to the agent and takes out the numbers (ADR-0013):
 * tokens in and out, the first token, the Runtime's own generation time. It never keeps text:
 * each chunk is looked at, counted and let go.
 */
export interface Meter {
  /** A piece of the answer; returns what to send to the agent (all of it, but a dropped chunk). */
  push(text: string): string;
  /** The answer ended: returns what was still held back. */
  end(): string;
  result(): MeterResult;
}

export interface MeterResult {
  inputTokens: number | null;
  outputTokens: number | null;
  /** Output counted from chunks with content: the Runtime didn't say. */
  estimated: boolean;
  /** Ollama's eval_duration, in ms. */
  generationMs: number | null;
}

export interface MeterOptions {
  api: GatewayApi;
  /** The answer's Content-Type decides how to read it (SSE, NDJSON or one JSON). */
  contentType: string;
  kind: "chat" | "embedding";
  /** The Gateway asked for usage on the agent's behalf: drop the extra usage-only chunk. */
  dropUsageChunk: boolean;
  onFirstToken(): void;
  onProgress(outputTokens: number): void;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const nonEmpty = (v: unknown) => typeof v === "string" && v.length > 0;
const parse = (text: string): Json | null => {
  try {
    return obj(JSON.parse(text));
  } catch {
    return null;
  }
};

export function createMeter(opts: MeterOptions): Meter {
  const mode = /event-stream/i.test(opts.contentType)
    ? "sse"
    : /ndjson/i.test(opts.contentType)
      ? "lines"
      : "json";
  let buffer = "";
  let chunks = 0;
  let inputTokens: number | null = null;
  let outputTokens: number | null = null;
  let generationMs: number | null = null;

  const content = () => {
    // A whole answer has no "first token": only streamed chunks count.
    if (mode === "json") return;
    chunks += 1;
    if (chunks === 1) opts.onFirstToken();
    opts.onProgress(chunks);
  };

  /** Ollama's own API: one object per line while streaming, or the whole answer. */
  const readOllama = (o: Json) => {
    const message = obj(o.message);
    if (
      nonEmpty(message?.content) ||
      nonEmpty(message?.thinking) ||
      nonEmpty(o.response) ||
      nonEmpty(o.thinking) ||
      (Array.isArray(message?.tool_calls) && message.tool_calls.length > 0)
    ) {
      content();
    }
    inputTokens = num(o.prompt_eval_count) ?? inputTokens;
    outputTokens = num(o.eval_count) ?? outputTokens;
    const ns = num(o.eval_duration);
    if (ns !== null) generationMs = ns / 1e6;
  };

  /** OpenAI-compatible: a chunk (delta) or the whole answer (message). */
  const readOpenAi = (o: Json) => {
    const choice = obj(Array.isArray(o.choices) ? o.choices[0] : null);
    const delta = obj(choice?.delta);
    if (
      nonEmpty(delta?.content) ||
      nonEmpty(delta?.reasoning_content) ||
      nonEmpty(delta?.reasoning) ||
      (Array.isArray(delta?.tool_calls) && delta.tool_calls.length > 0) ||
      (mode === "sse" && nonEmpty(choice?.text))
    ) {
      content();
    }
    const usage = obj(o.usage);
    if (usage) {
      inputTokens = num(usage.prompt_tokens) ?? inputTokens;
      outputTokens = num(usage.completion_tokens) ?? outputTokens;
    }
  };

  /** Anthropic Messages: typed events, or the whole message. */
  const readAnthropic = (o: Json) => {
    if (o.type === "content_block_delta") content();
    const usage = obj(o.usage) ?? obj(obj(o.message)?.usage);
    if (usage) {
      inputTokens = num(usage.input_tokens) ?? inputTokens;
      outputTokens = num(usage.output_tokens) ?? outputTokens;
    }
  };

  const read = (o: Json) =>
    opts.api === "ollama"
      ? readOllama(o)
      : opts.api === "openai"
        ? readOpenAi(o)
        : readAnthropic(o);

  /** One SSE event (with its blank line); returns it, or "" to drop it. */
  const sseEvent = (raw: string): string => {
    const data = raw
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trimStart())
      .join("\n");
    if (!data || data === "[DONE]") return raw;
    const o = parse(data);
    if (!o) return raw;
    read(o);
    const usageOnly =
      opts.api === "openai" &&
      Array.isArray(o.choices) &&
      o.choices.length === 0 &&
      obj(o.usage) !== null;
    return opts.dropUsageChunk && usageOnly ? "" : raw;
  };

  const drain = (final: boolean): string => {
    let out = "";
    if (mode === "sse") {
      for (;;) {
        const m = /\r?\n\r?\n/.exec(buffer);
        if (!m) break;
        const end = m.index + m[0].length;
        out += sseEvent(buffer.slice(0, end));
        buffer = buffer.slice(end);
      }
      if (final && buffer) {
        out += sseEvent(buffer);
        buffer = "";
      }
      return out;
    }
    // Lines: look at each complete one; the text already went out.
    for (;;) {
      const i = buffer.indexOf("\n");
      if (i < 0) break;
      const line = buffer.slice(0, i).trim();
      buffer = buffer.slice(i + 1);
      const o = line ? parse(line) : null;
      if (o) read(o);
    }
    if (final && buffer.trim()) {
      const o = parse(buffer.trim());
      if (o) read(o);
      buffer = "";
    }
    return "";
  };

  let whole = "";

  return {
    push(text) {
      if (mode === "json") {
        whole += text;
        return text;
      }
      buffer += text;
      const out = drain(false);
      return mode === "sse" ? out : text;
    },
    end() {
      if (mode === "json") {
        const o = parse(whole);
        whole = "";
        if (o) read(o);
        return "";
      }
      return drain(true);
    },
    result() {
      const told = outputTokens;
      const counted = opts.kind === "chat" && told === null && chunks > 0;
      return {
        inputTokens,
        outputTokens: opts.kind === "embedding" ? null : (told ?? (counted ? chunks : null)),
        estimated: counted,
        generationMs,
      };
    },
  };
}

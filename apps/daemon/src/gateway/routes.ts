import type { GatewayApi } from "@reator-llm-local/shared";
import { sanitizeClientName } from "@reator-llm-local/core";

/** Path of the Gateway on the Daemon (ADR-0013): /gateway/<runtimeId>/<route>. */
export const GATEWAY_PATH = "/gateway";

export interface GatewayRoute {
  method: "GET" | "POST";
  path: string;
  api: GatewayApi;
  /** Generates or embeds: measured, and may make the Runtime load the model. */
  measured: false | "chat" | "embedding";
}

/**
 * The closed list: the three APIs a Runtime may speak, inference and listing only.
 * Pulling, deleting, creating or copying models never passes.
 */
export const GATEWAY_ROUTES: readonly GatewayRoute[] = [
  { method: "POST", path: "api/chat", api: "ollama", measured: "chat" },
  { method: "POST", path: "api/generate", api: "ollama", measured: "chat" },
  { method: "POST", path: "api/embed", api: "ollama", measured: "embedding" },
  { method: "POST", path: "api/embeddings", api: "ollama", measured: "embedding" },
  { method: "POST", path: "api/show", api: "ollama", measured: false },
  { method: "GET", path: "api/tags", api: "ollama", measured: false },
  { method: "GET", path: "api/ps", api: "ollama", measured: false },
  { method: "GET", path: "api/version", api: "ollama", measured: false },
  { method: "POST", path: "v1/chat/completions", api: "openai", measured: "chat" },
  { method: "POST", path: "v1/completions", api: "openai", measured: "chat" },
  { method: "POST", path: "v1/embeddings", api: "openai", measured: "embedding" },
  { method: "GET", path: "v1/models", api: "openai", measured: false },
  { method: "POST", path: "v1/messages", api: "anthropic", measured: "chat" },
];

export function findRoute(method: string, path: string): GatewayRoute | null {
  const clean = path.replace(/^\/+|\/+$/g, "");
  return GATEWAY_ROUTES.find((r) => r.method === method && r.path === clean) ?? null;
}

/** Which API a path that isn't on the list looks like, to answer in its error shape. */
export const apiOfPath = (path: string): GatewayApi =>
  path.replace(/^\/+/, "").startsWith("api/")
    ? "ollama"
    : /^v1\/messages/.test(path.replace(/^\/+/, ""))
      ? "anthropic"
      : "openai";

/** An error in the shape the agent's SDK understands. */
export function errorBody(api: GatewayApi, status: number, message: string): unknown {
  if (api === "ollama") return { error: message };
  if (api === "anthropic") {
    return {
      type: "error",
      error: {
        type:
          status === 404
            ? "not_found_error"
            : status >= 500
              ? "overloaded_error"
              : "invalid_request_error",
        message,
      },
    };
  }
  return {
    error: {
      message,
      type: status >= 500 ? "server_error" : "invalid_request_error",
      code: status === 404 ? "not_found" : status === 409 ? "model_not_loaded" : null,
    },
  };
}

export const UNKNOWN_AGENT = "Agente desconhecido";

/**
 * The agent's name (ADR-0013): the "API key" it sends (Bearer or x-api-key), else the
 * product of its User-Agent. A label, never a secret: not required, not checked.
 */
export function agentName(headers: Record<string, string | string[] | undefined>): string {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
  const auth = one(headers.authorization);
  const key = /^bearer\s+(.+)$/i.exec(auth)?.[1]?.trim() || one(headers["x-api-key"]);
  if (key) return sanitizeClientName(key);
  const ua = one(headers["user-agent"]);
  // "opencode/1.0.3 ai-sdk/…" → "opencode"; "Mozilla/5.0 …" is a browser: still a name.
  const product = ua.split(/[\s/]/)[0];
  return product ? sanitizeClientName(product) : UNKNOWN_AGENT;
}

/** Ollama accepts "llama3" for "llama3:latest"; match both ways. */
export function sameModel(runtimeId: string, asked: string, listed: string): boolean {
  if (asked === listed) return true;
  if (runtimeId !== "ollama") return false;
  const full = (m: string) => (m.includes(":") ? m : `${m}:latest`);
  return full(asked) === full(listed);
}

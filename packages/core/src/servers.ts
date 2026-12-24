import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  MODEL_TEST_MAX_TOKENS,
  type LocalServer,
  type ModelTestEvent,
  type ServerApi,
  tr,
} from "@reator-llm-local/shared";
import { ActionCancelledError, conflict, notAllowed, notFound } from "./errors.ts";
import {
  failedResult,
  ollamaChatTest,
  ollamaKeepAlive,
  openAiChatTest,
  type TestClock,
} from "./model-test.ts";

/**
 * Local AI servers: who answers on the well-known ports of this machine, plus addresses the
 * user added (they may be on other machines). Read-only: only GET requests, short timeouts,
 * nothing is ever started or stopped here. The one exception is the Teste de modelo the user
 * starts (ADR-0010): one bounded question to a model the server exposes.
 */

export interface KnownServer {
  name: string;
  port: number;
  /** Set when this Daemon also controls it (Controle tab). */
  runtimeId?: string;
}

export const KNOWN_SERVERS: KnownServer[] = [
  { name: "Ollama", port: 11434, runtimeId: "ollama" },
  { name: "LM Studio", port: 1234, runtimeId: "lmstudio" },
  { name: "llama.cpp / LocalAI", port: 8080 },
  { name: "vLLM", port: 8000 },
  { name: "text-generation-webui", port: 5000 },
  { name: "KoboldCpp", port: 5001 },
  { name: "Jan", port: 1337 },
  { name: "GPT4All", port: 4891 },
];

const PROBE_MS = 1500;

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(PROBE_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as unknown;
}

const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : {};

/** What answers at `baseUrl`? null when nothing (or nothing that looks like an AI API). */
export async function probeServer(
  baseUrl: string,
): Promise<{ apis: ServerApi[]; version: string | null; models: string[] } | null> {
  const apis: ServerApi[] = [];
  const models = new Set<string>();
  let version: string | null = null;

  // Ollama's native API.
  try {
    const v = asRecord(await getJson(`${baseUrl}/api/version`));
    if (typeof v.version === "string") {
      version = v.version;
      apis.push("ollama");
      const tags = asRecord(await getJson(`${baseUrl}/api/tags`).catch(() => ({})));
      for (const m of Array.isArray(tags.models) ? tags.models : []) {
        const name = asRecord(m).name;
        if (typeof name === "string") models.add(name);
      }
    }
  } catch {
    // not Ollama
  }

  // OpenAI-compatible API (LM Studio, llama.cpp, vLLM, LocalAI, Jan, KoboldCpp, Ollama too).
  try {
    const list = asRecord(await getJson(`${baseUrl}/v1/models`));
    if (Array.isArray(list.data)) {
      apis.push("openai");
      for (const m of list.data) {
        const id = asRecord(m).id;
        if (typeof id === "string") models.add(id);
      }
    }
  } catch {
    // no OpenAI-compatible API here
  }

  return apis.length ? { apis, version, models: [...models].sort() } : null;
}

/** Accepts http(s) addresses only, without credentials; returns the normalized base URL. */
export function normalizeServerUrl(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim().includes("://") ? input.trim() : `http://${input.trim()}`);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password || !url.hostname) return null;
  // The API base: scheme://host:port, without paths like /v1.
  return `${url.protocol}//${url.host}`;
}

/** Where the user's added addresses survive restarts (servers.json in the data folder). */
export interface ServerStore {
  load(): Promise<string[]>;
  save(urls: string[]): Promise<void>;
}

export function createFileServerStore(file: string): ServerStore {
  return {
    async load() {
      try {
        const text = await readFile(file, "utf8");
        const data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as {
          manual?: unknown;
        } | null;
        const list = Array.isArray(data?.manual) ? data.manual : [];
        return list.flatMap((u) => {
          const n = typeof u === "string" ? normalizeServerUrl(u) : null;
          return n ? [n] : [];
        });
      } catch {
        return [];
      }
    },
    async save(urls) {
      await mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      await writeFile(tmp, JSON.stringify({ manual: urls }, null, 1));
      await rename(tmp, file);
    },
  };
}

export interface ServerDirectory {
  start(): Promise<void>;
  stop(): void;
  list(): LocalServer[];
  /** Checks every address now (the UI calls it when the tab opens). */
  refresh(): Promise<void>;
  add(input: string): Promise<LocalServer>;
  remove(url: string): Promise<void>;
  subscribe(listener: (servers: LocalServer[]) => void): () => void;
  /**
   * Teste de modelo on a listed server that isn't a Runtime (those go through the Supervisor).
   * Throws SupervisorError before streaming: not_found (address or model not listed),
   * not_allowed (offline), conflict (a test already running on it). One test per address.
   */
  test(request: ServerTestInput, signal?: AbortSignal): AsyncIterable<ModelTestEvent>;
}

export interface ServerTestInput {
  url: string;
  modelId: string;
  prompt: string;
}

/**
 * Is `modelId` in memory on an OpenAI-compatible server? LM Studio says so in /api/v0/models;
 * other servers can't tell (null), so the test warns that they may load it to answer.
 */
async function openAiLoaded(baseUrl: string, modelId: string): Promise<boolean | null> {
  try {
    const v0 = asRecord(await getJson(`${baseUrl}/api/v0/models`));
    if (!Array.isArray(v0.data)) return null;
    const m = v0.data.map(asRecord).find((x) => x.id === modelId);
    return m ? m.state === "loaded" : null;
  } catch {
    return null;
  }
}

async function* testServer(
  server: LocalServer,
  input: ServerTestInput,
  signal: AbortSignal | undefined,
  clock: TestClock | undefined,
): AsyncGenerator<ModelTestEvent> {
  const opts = { prompt: input.prompt, maxTokens: MODEL_TEST_MAX_TOKENS, signal };
  const notInMemory = tr(
    "O modelo não está na memória deste servidor.",
    "The model isn't in this server's memory.",
  );
  if (server.apis.includes("ollama")) {
    let keepAlive: number | null;
    try {
      keepAlive = await ollamaKeepAlive(server.url, input.modelId);
    } catch {
      yield {
        type: "result",
        result: failedResult("chat", tr("O servidor não respondeu.", "The server didn't answer.")),
      };
      return;
    }
    if (keepAlive === null) {
      yield { type: "result", result: failedResult("chat", notInMemory) };
      return;
    }
    yield* ollamaChatTest(server.url, input.modelId, { ...opts, keepAlive }, clock);
    return;
  }
  const loaded = await openAiLoaded(server.url, input.modelId);
  if (loaded === false) {
    yield { type: "result", result: failedResult("chat", notInMemory) };
    return;
  }
  yield* openAiChatTest(server.url, input.modelId, { ...opts, mayLoad: loaded === null }, clock);
}

export interface ServerDirectoryOptions {
  store?: ServerStore;
  known?: KnownServer[];
  /** Host used for the well-known ports. */
  host?: string;
  intervalMs?: number;
  probe?: typeof probeServer;
  now?: () => Date;
  /** Teste de modelo: time limit and clock (tests shorten them). */
  testClock?: TestClock;
}

export class InvalidServerUrlError extends Error {}

export function createServerDirectory(opts: ServerDirectoryOptions = {}): ServerDirectory {
  const known = opts.known ?? KNOWN_SERVERS;
  const host = opts.host ?? "127.0.0.1";
  const intervalMs = opts.intervalMs ?? 15_000;
  const probe = opts.probe ?? probeServer;
  const now = opts.now ?? (() => new Date());
  const listeners = new Set<(s: LocalServer[]) => void>();
  let manual: string[] = [];
  let servers: LocalServer[] = [];
  let timer: ReturnType<typeof setInterval> | null = null;
  let scanning: Promise<void> | null = null;
  let lastSignature = "";
  /** Addresses with a test running (one at a time per server). */
  const testing = new Set<string>();

  const knownAt = (url: string) => known.find((k) => `http://${host}:${k.port}` === url);

  async function check(url: string, source: LocalServer["source"]): Promise<LocalServer> {
    const k = knownAt(url);
    const found = await probe(url).catch(() => null);
    return {
      url,
      name: k?.name ?? new URL(url).host,
      source,
      runtimeId: k?.runtimeId ?? null,
      online: found !== null,
      apis: found?.apis ?? [],
      version: found?.version ?? null,
      models: found?.models ?? [],
      checkedAt: now().toISOString(),
    };
  }

  function publish() {
    const signature = JSON.stringify(servers.map(({ checkedAt: _, ...s }) => s));
    if (signature === lastSignature) return;
    lastSignature = signature;
    for (const l of listeners) {
      try {
        l(servers);
      } catch {
        /* a broken listener must not stop discovery */
      }
    }
  }

  async function scan() {
    const knownUrls = known.map((k) => `http://${host}:${k.port}`);
    const urls = [...new Set([...knownUrls, ...manual])];
    const results = await Promise.all(
      urls.map((u) => check(u, manual.includes(u) ? "manual" : "known")),
    );
    // Known ports show up only while something answers; added addresses always show.
    servers = results.filter((s) => s.online || s.source === "manual");
    publish();
  }

  const refresh = () => {
    scanning ??= scan().finally(() => {
      scanning = null;
    });
    return scanning;
  };

  return {
    async start() {
      manual = (await opts.store?.load()) ?? [];
      await refresh();
      timer = setInterval(() => void refresh(), intervalMs);
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
      listeners.clear();
    },
    list: () => servers,
    refresh,
    async add(input) {
      const url = normalizeServerUrl(input);
      if (!url)
        throw new InvalidServerUrlError(
          tr(
            "Endereço inválido. Use algo como http://192.168.0.50:11434",
            "Invalid address. Use something like http://192.168.0.50:11434",
          ),
        );
      if (!manual.includes(url)) {
        manual = [...manual, url];
        await opts.store?.save(manual);
      }
      await scan();
      return servers.find((s) => s.url === url) ?? (await check(url, "manual"));
    },
    async remove(url) {
      manual = manual.filter((u) => u !== url);
      await opts.store?.save(manual);
      await scan();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    test(input, signal) {
      const url = normalizeServerUrl(input.url) ?? input.url;
      const server = servers.find((s) => s.url === url);
      if (!server)
        throw notFound(
          tr(
            "Este endereço não está na lista de servidores.",
            "This address isn't in the list of servers.",
          ),
        );
      if (!server.online)
        throw notAllowed(tr("O servidor não está respondendo.", "The server isn't answering."));
      if (!server.models.includes(input.modelId)) {
        throw notFound(
          tr(
            `Modelo desconhecido neste servidor: ${input.modelId}`,
            `Unknown model on this server: ${input.modelId}`,
          ),
        );
      }
      if (testing.has(url))
        throw conflict(
          tr(
            "Já existe um teste em andamento neste servidor.",
            "A test is already running on this server.",
          ),
        );
      testing.add(url);
      const inner = testServer(server, input, signal, opts.testClock);
      return (async function* () {
        try {
          yield* inner;
        } catch (err) {
          if (!(err instanceof ActionCancelledError)) throw err;
          const result = failedResult("chat", tr("Teste cancelado.", "Test cancelled."));
          yield { type: "result", result: { ...result, outcome: "cancelled" } };
        } finally {
          await inner.return(undefined).catch(() => {});
          testing.delete(url);
        }
      })();
    },
  };
}

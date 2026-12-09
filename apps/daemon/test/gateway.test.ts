import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import {
  createServer,
  request,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  createFileUsageStore,
  createMemorySettingsStore,
  createUsageLog,
  type UsageLog,
} from "@reator-llm-local/core";
import type { SettingsInput, UsageRecord } from "@reator-llm-local/shared";
import { buildServer } from "../src/server.ts";
import { agentName, findRoute, sameModel } from "../src/gateway/routes.ts";
import { makeWorld, type World } from "./mcp-fixtures.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
/** Real answers of Ollama 0.32 (qwen3:8b, nomic-embed-text), recorded once. */
const fixture = (name: string) =>
  readFileSync(path.join(here, "fixtures", "gateway", `${name}.body`), "utf8");

const NDJSON = "application/x-ndjson";
const SSE = "text/event-stream";
const JSON_CT = "application/json; charset=utf-8";

/** What the fake Runtime answers on each path, and what it received. */
interface Upstream {
  url: string;
  received: { method: string; url: string; headers: IncomingMessage["headers"]; body: string }[];
  answers: Map<string, { type: string; body: string; status?: number; hold?: boolean }>;
  /** Fired when a held answer's connection closes before it ends. */
  closed: () => void;
  server: Server;
}

/** Serves answers in small pieces (7 bytes, or 1/40 of a big one), so lines and SSE events arrive cut in the middle. */
async function fakeRuntime(): Promise<Upstream> {
  const up = {
    received: [],
    answers: new Map(),
    closed: vi.fn(),
  } as unknown as Upstream;
  up.server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      up.received.push({ method: req.method!, url: req.url!, headers: req.headers, body });
      const a = up.answers.get(req.url!.split("?")[0]!);
      if (!a) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(a.status ?? 200, { "content-type": a.type });
      const bytes = Buffer.from(a.body);
      const size = Math.max(7, Math.ceil(bytes.length / 40));
      let i = 0;
      const tick = () => {
        if (res.destroyed) return;
        if (i >= bytes.length) {
          if (a.hold) return; // never ends: the agent will hang up
          res.end();
          return;
        }
        res.write(bytes.subarray(i, i + size));
        i += size;
        setTimeout(tick, 1);
      };
      res.on("close", () => {
        if (!res.writableFinished) up.closed();
      });
      tick();
    });
  });
  await new Promise<void>((r) => up.server.listen(0, "127.0.0.1", r));
  up.url = `http://127.0.0.1:${(up.server.address() as AddressInfo).port}`;
  return up;
}

describe("Gateway (ADR-0013)", () => {
  let w: World;
  let up: Upstream;
  let app: FastifyInstance;
  let base: string;
  let usage: UsageLog;

  const start = async (settings: SettingsInput, log?: UsageLog) => {
    usage = log ?? createUsageLog({ throttleMs: 0 });
    await usage.start();
    app = await buildServer({
      supervisor: w.supervisor,
      activity: w.activity,
      settings: createMemorySettingsStore(settings),
      usage,
      upstreams: { ollama: up.url, lmstudio: up.url },
      port: 0,
    });
    await app.listen({ host: "127.0.0.1", port: 0 });
    const port = (app.server.address() as AddressInfo).port;
    base = `http://127.0.0.1:${port}`;
    // The Host guard is bound to the port given to buildServer: rebuild with the real one.
    await app.close();
    app = await buildServer({
      supervisor: w.supervisor,
      activity: w.activity,
      settings: createMemorySettingsStore(settings),
      usage,
      upstreams: { ollama: up.url, lmstudio: up.url },
      port,
    });
    await app.listen({ host: "127.0.0.1", port });
  };
  const ON = { mcp: { level: "off" as const }, gateway: { enabled: true, allowLoad: false } };

  const post = (route: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}/gateway/${route}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  /** The record of the request just finished (finish runs after the last byte is sent). */
  const lastRecord = async (): Promise<UsageRecord> => {
    await vi.waitFor(() => expect(usage.records().length).toBeGreaterThan(0), { timeout: 5000 });
    return usage.records()[0]!;
  };

  beforeEach(async () => {
    w = await makeWorld();
    up = await fakeRuntime();
  });
  afterEach(async () => {
    await app?.close();
    await new Promise((r) => up.server.close(r));
    await w.dispose();
  });

  it("answers 404 while off, and never reaches the Runtime", async () => {
    await start({ mcp: { level: "off" } });
    up.answers.set("/api/chat", { type: NDJSON, body: fixture("ollama-chat-stream") });
    const res = await post("ollama/api/chat", { model: "fast:1b", messages: [] });
    expect(res.status).toBe(404);
    expect(up.received).toEqual([]);
  });

  it("Ollama's API, streamed: the agent gets the same bytes; the Reator keeps the numbers", async () => {
    await start(ON);
    up.answers.set("/api/chat", { type: NDJSON, body: fixture("ollama-chat-stream") });
    const res = await post(
      "ollama/api/chat",
      { model: "fast:1b", messages: [{ role: "user", content: "oi" }] },
      { authorization: "Bearer opencode" },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(NDJSON);
    expect(await res.text()).toBe(fixture("ollama-chat-stream"));
    expect(await lastRecord()).toMatchObject({
      agent: "opencode",
      runtimeId: "ollama",
      modelId: "fast:1b",
      api: "ollama",
      kind: "chat",
      inputTokens: 23,
      outputTokens: 2,
      estimated: false,
      outcome: "ok",
      status: 200,
      // eval_count / eval_duration: 2 tokens in 25.2 ms.
      tokensPerSecond: 79.3,
    });
    expect((await lastRecord()).firstTokenMs).not.toBeNull();
    // The agent's "key" is its name, not something the Runtime gets.
    expect(up.received[0]!.headers.authorization).toBeUndefined();
  });

  it("Ollama's API, whole answer and embeddings", async () => {
    await start(ON);
    up.answers.set("/api/chat", { type: JSON_CT, body: fixture("ollama-chat") });
    up.answers.set("/api/embed", { type: JSON_CT, body: fixture("ollama-embed") });
    const chat = await post("ollama/api/chat", { model: "fast:1b", stream: false, messages: [] });
    expect(await chat.text()).toBe(fixture("ollama-chat"));
    expect(await lastRecord()).toMatchObject({
      inputTokens: 23,
      outputTokens: 2,
      firstTokenMs: null,
      tokensPerSecond: 84,
    });
    const emb = await post("ollama/api/embed", { model: "embed:small", input: "x" });
    expect(await emb.text()).toBe(fixture("ollama-embed"));
    expect(await lastRecord()).toMatchObject({
      kind: "embedding",
      modelId: "embed:small",
      inputTokens: 3,
      outputTokens: null,
      tokensPerSecond: null,
    });
  });

  it("OpenAI's API, streamed: asks for usage, then hides that extra chunk from the agent", async () => {
    await start(ON);
    const withUsage = fixture("openai-stream-usage");
    up.answers.set("/v1/chat/completions", { type: SSE, body: withUsage });
    const res = await post("ollama/v1/chat/completions", {
      model: "fast:1b",
      stream: true,
      messages: [],
    });
    const sent = JSON.parse(up.received[0]!.body) as { stream_options?: unknown };
    expect(sent.stream_options).toEqual({ include_usage: true });
    // Exactly what the Runtime sends without include_usage: every event but the usage one.
    const usageEvent = withUsage.split("\n\n").find((e) => e.includes('"choices":[]'))!;
    expect(await res.text()).toBe(withUsage.replace(`${usageEvent}\n\n`, ""));
    expect(await lastRecord()).toMatchObject({
      api: "openai",
      inputTokens: 23,
      outputTokens: 2,
      estimated: false,
    });
  });

  it("OpenAI's API: an agent that asked for usage gets it; a Runtime that never tells is estimated", async () => {
    await start(ON);
    up.answers.set("/v1/chat/completions", { type: SSE, body: fixture("openai-stream-usage") });
    const asked = await post("ollama/v1/chat/completions", {
      model: "fast:1b",
      stream: true,
      stream_options: { include_usage: true },
      messages: [],
    });
    expect(await asked.text()).toBe(fixture("openai-stream-usage"));

    up.answers.set("/v1/chat/completions", { type: SSE, body: fixture("openai-stream") });
    const silent = await post("lmstudio/v1/chat/completions", {
      model: "x",
      stream: true,
      messages: [],
    });
    // LM Studio is off in this world: 503, never forwarded.
    expect(silent.status).toBe(503);
    const res = await post("ollama/v1/chat/completions", { model: "fast:1b", stream: true });
    expect(await res.text()).toBe(fixture("openai-stream"));
    expect(await lastRecord()).toMatchObject({
      outputTokens: 1,
      estimated: true,
      inputTokens: null,
    });

    up.answers.set("/v1/chat/completions", {
      type: "application/json",
      body: fixture("openai-chat"),
    });
    await (await post("ollama/v1/chat/completions", { model: "fast:1b" })).text();
    expect(await lastRecord()).toMatchObject({
      inputTokens: 23,
      outputTokens: 2,
      estimated: false,
    });
  });

  it("Anthropic's API (Claude Code), streamed and whole, query string kept", async () => {
    await start(ON);
    up.answers.set("/v1/messages", { type: SSE, body: fixture("anthropic-stream") });
    const res = await post(
      "ollama/v1/messages?beta=true",
      { model: "fast:1b", max_tokens: 8, stream: true, messages: [] },
      { "x-api-key": "claude-code", "anthropic-version": "2023-06-01" },
    );
    expect(await res.text()).toBe(fixture("anthropic-stream"));
    expect(up.received[0]!.url).toBe("/v1/messages?beta=true");
    expect(up.received[0]!.headers["anthropic-version"]).toBe("2023-06-01");
    expect(up.received[0]!.headers["x-api-key"]).toBeUndefined();
    const r = await lastRecord();
    expect(r).toMatchObject({
      agent: "claude-code",
      api: "anthropic",
      inputTokens: 17,
      outputTokens: 8,
    });
    expect(r.firstTokenMs).not.toBeNull();

    up.answers.set("/v1/messages", { type: "application/json", body: fixture("anthropic") });
    await (await post("ollama/v1/messages", { model: "fast:1b", max_tokens: 8 })).text();
    expect(await lastRecord()).toMatchObject({ inputTokens: 17, outputTokens: 8 });
  });

  it("forwards only the closed list of routes", async () => {
    await start(ON);
    for (const p of [
      "api/pull",
      "api/delete",
      "api/create",
      "api/copy",
      "v1/messages/count_tokens",
    ]) {
      const res = await post(`ollama/${p}`, { model: "fast:1b", name: "x" });
      expect(res.status, p).toBe(404);
    }
    expect((await fetch(`${base}/gateway/nope/api/tags`)).status).toBe(404);
    expect(up.received).toEqual([]);
    up.answers.set("/api/tags", { type: JSON_CT, body: '{"models":[]}' });
    const tags = await fetch(`${base}/gateway/ollama/api/tags`);
    expect(await tags.json()).toEqual({ models: [] });
    // Listing is forwarded, not measured.
    expect(usage.records()).toEqual([]);
  });

  it("refuses a model that isn't in memory, unless the user allows loading", async () => {
    await start(ON);
    up.answers.set("/v1/chat/completions", {
      type: "application/json",
      body: fixture("openai-chat"),
    });
    const res = await post("ollama/v1/chat/completions", { model: "idle:3b", messages: [] });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: { code: "model_not_loaded", message: expect.stringMatching(/não está na memória/) },
    });
    expect(up.received).toEqual([]);
    // Ollama's own "fast:1b" matches without the tag too.
    expect(sameModel("ollama", "llama3", "llama3:latest")).toBe(true);

    await fetch(`${base}/api/settings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ gateway: { allowLoad: true } }),
    });
    const allowed = await post("ollama/v1/chat/completions", { model: "idle:3b", messages: [] });
    expect(allowed.status).toBe(200);
    await allowed.text();
    expect(up.received).toHaveLength(1);
    // The MCP level stayed as it was: a patch only changes what it names.
    const view = (await (await fetch(`${base}/api/settings`)).json()) as {
      mcp: { level: string };
      gateway: { enabled: boolean; allowLoad: boolean };
    };
    expect(view.mcp.level).toBe("off");
    expect(view.gateway).toMatchObject({ enabled: true, allowLoad: true });
  });

  it("never starts a Runtime: a stopped one is 503 in the API's own shape", async () => {
    await start(ON);
    const res = await post("lmstudio/v1/messages", { model: "x", max_tokens: 1 });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      type: "error",
      error: { message: expect.stringMatching(/Ligue o Runtime no Reator ou pelo MCP/) },
    });
    expect(w.lmstudio.calls).toEqual([]);
    expect(up.received).toEqual([]);
  });

  it("an agent hanging up cancels the request to the Runtime", async () => {
    await start(ON);
    up.answers.set("/api/chat", { type: NDJSON, body: fixture("ollama-chat-stream"), hold: true });
    // A real hang-up: the agent's connection closes. (Cancelling a fetch body is not one: the
    // fetch of Node 22, which Electron 45 ships, keeps the socket open after reader.cancel(), so
    // the request never ended and the teardown waited for it until the hook timed out.)
    const agent = request(`${base}/gateway/ollama/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
    });
    const firstBytes = new Promise<void>((resolve, reject) => {
      agent.on("response", (res) => res.once("data", () => resolve()));
      agent.on("error", reject);
    });
    agent.end(JSON.stringify({ model: "fast:1b" }));
    await firstBytes;
    expect(usage.view().live).toHaveLength(1);
    agent.destroy();
    // Two socket hops (agent → Daemon → Runtime), each an event-loop turn: under a busy test run
    // on Windows this once took over vi.waitFor's 1 s default ("expected vi.fn() to be called").
    await vi.waitFor(() => expect(up.closed).toHaveBeenCalled(), { timeout: 5000 });
    expect(await lastRecord()).toMatchObject({ outcome: "cancelled" });
    expect(usage.view().live).toEqual([]);
  });

  it("keeps numbers only: no question and no answer in usage.json", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "gw-"));
    const file = path.join(dir, "usage.json");
    try {
      await start(ON, createUsageLog({ store: createFileUsageStore(file), saveDelayMs: 0 }));
      const answer = fixture("ollama-chat-stream").replace(
        '"content":"ok"',
        '"content":"RESPOSTA-SECRETA"',
      );
      up.answers.set("/api/chat", { type: NDJSON, body: answer });
      const res = await post("ollama/api/chat", {
        model: "fast:1b",
        messages: [{ role: "user", content: "PERGUNTA-SECRETA" }],
      });
      expect(await res.text()).toContain("RESPOSTA-SECRETA");
      await lastRecord();
      await vi.waitFor(async () =>
        expect(await readFile(file, "utf8")).toContain('"outputTokens":2'),
      );
      await usage.flush();
      const saved = await readFile(file, "utf8");
      expect(saved).not.toMatch(/SECRETA/);
      expect(JSON.stringify(usage.view())).not.toMatch(/SECRETA/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("the usage view reaches the screen through GET /api/usage", async () => {
    await start(ON);
    up.answers.set("/api/chat", { type: JSON_CT, body: fixture("ollama-chat") });
    await (
      await post(
        "ollama/api/chat",
        { model: "fast:1b", stream: false },
        { "user-agent": "aider/0.80 litellm" },
      )
    ).text();
    await lastRecord();
    const view = (await (await fetch(`${base}/api/usage`)).json()) as {
      recent: UsageRecord[];
      days: { agent: string; inputTokens: number }[];
    };
    expect(view.recent[0]).toMatchObject({ agent: "aider", outputTokens: 2 });
    expect(view.days).toMatchObject([{ agent: "aider", inputTokens: 23 }]);
  });
});

describe("Gateway helpers", () => {
  it("names the agent by its key, else its User-Agent", () => {
    expect(agentName({ authorization: "Bearer opencode" })).toBe("opencode");
    expect(agentName({ "x-api-key": "claude-code" })).toBe("claude-code");
    expect(agentName({ "user-agent": "aider/0.80 litellm" })).toBe("aider");
    expect(agentName({})).toBe("Agente desconhecido");
  });

  it("matches routes exactly, by method", () => {
    expect(findRoute("POST", "v1/chat/completions")?.api).toBe("openai");
    expect(findRoute("GET", "v1/chat/completions")).toBeNull();
    expect(findRoute("POST", "/api/chat/")?.measured).toBe("chat");
    expect(findRoute("POST", "api/pull")).toBeNull();
  });
});

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  createActivityLog,
  createMemorySettingsStore,
  createSupervisor,
  createUsageLog,
  type RuntimeSupervisor,
} from "@reator-llm-local/core";
import { FakeProvider, fakeModel } from "@reator-llm-local/core/testing";
import { buildServer } from "../src/server.ts";
import { McpToolError, runAction } from "../src/mcp/control.ts";
import type { ReatorReadView } from "../src/mcp/tools.ts";

/** llama.cpp in the Daemon (ADR-0014): agents may not load, the Gateway never loads. */
describe("llama.cpp through the MCP and the Gateway", () => {
  let llama: FakeProvider;
  let supervisor: RuntimeSupervisor;
  let upstream: Server;
  let upstreamUrl: string;
  let received: string[];
  let app: FastifyInstance;
  let base: string;

  beforeEach(async () => {
    llama = new FakeProvider({
      id: "llamacpp",
      displayName: "llama.cpp",
      processPerModel: true,
      models: [fakeModel("gguf/a.gguf"), fakeModel("gguf/b.gguf")],
    });
    supervisor = createSupervisor({
      providers: [llama],
      systemMemory: () => ({ totalRamBytes: 16e9, freeRamBytes: 8e9 }),
    });
    await supervisor.start();

    received = [];
    upstream = createServer((req, res) => {
      received.push(`${req.method} ${req.url}`);
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [{ message: { content: "OK" } }],
            usage: { prompt_tokens: 3, completion_tokens: 1 },
          }),
        );
      });
    });
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
    upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await app?.close();
    await new Promise((r) => upstream.close(r));
    await supervisor.dispose();
  });

  const view = (): ReatorReadView => ({
    version: "0",
    snapshot: () => supervisor.getSnapshot(),
    metrics: () => null,
    activity: () => [],
    servers: () => [],
    usage: () => [],
  });
  const control = () => ({
    perform: supervisor.perform.bind(supervisor),
    test: supervisor.test.bind(supervisor),
  });

  it("an agent can't load a llama.cpp model, but can unload one", async () => {
    const err = await runAction(view(), control(), {
      kind: "load",
      runtimeId: "llamacpp",
      modelId: "gguf/a.gguf",
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(McpToolError);
    expect((err as Error).message).toMatch(/^not_allowed: .*execution profile/);
    expect(llama.calls).toEqual([]);

    await supervisor.perform({ kind: "load", runtimeId: "llamacpp", modelId: "gguf/a.gguf" });
    const out = await runAction(view(), control(), {
      kind: "unload",
      runtimeId: "llamacpp",
      modelId: "gguf/a.gguf",
    });
    expect(out.done).toBe(true);
  });

  const listen = async (allowLoad: boolean) => {
    const settings = createMemorySettingsStore({
      mcp: { level: "off" },
      gateway: { enabled: true, allowLoad },
    });
    const opts = {
      supervisor,
      activity: createActivityLog(),
      usage: createUsageLog({ throttleMs: 0 }),
      upstreams: {},
      upstreamFor: (runtimeId: string, modelId: string) =>
        runtimeId === "llamacpp" && llama.loaded.has(modelId) ? upstreamUrl : null,
    };
    app = await buildServer({ ...opts, settings, port: 0 });
    await app.listen({ host: "127.0.0.1", port: 0 });
    const port = (app.server.address() as AddressInfo).port;
    await app.close();
    app = await buildServer({ ...opts, settings, port });
    await app.listen({ host: "127.0.0.1", port });
    base = `http://127.0.0.1:${port}/gateway/llamacpp`;
  };
  const chat = (model: string) =>
    fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer opencode" },
      body: JSON.stringify({ model, messages: [{ role: "user", content: "oi" }] }),
    });

  it("forwards to the server of the loaded model it names", async () => {
    await supervisor.perform({ kind: "load", runtimeId: "llamacpp", modelId: "gguf/a.gguf" });
    await listen(false);
    const res = await chat("gguf/a.gguf");
    expect(res.status).toBe(200);
    expect(received).toEqual(["POST /v1/chat/completions"]);
  });

  it("never loads one, even when the Gateway may load models", async () => {
    await supervisor.perform({ kind: "load", runtimeId: "llamacpp", modelId: "gguf/a.gguf" });
    await listen(true);
    const res = await chat("gguf/b.gguf");
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { message: string } }).error.message).toMatch(
      /nunca carrega/,
    );
    expect(received).toEqual([]);
    expect(llama.calls).toEqual(["load:gguf/a.gguf"]);
  });

  it("lists the models in memory itself, and says so when none is loaded", async () => {
    await listen(false);
    const off = await fetch(`${base}/v1/models`);
    expect(off.status).toBe(503);
    expect(((await off.json()) as { error: { message: string } }).error.message).toMatch(
      /Carregue um no Reator/,
    );

    await supervisor.perform({ kind: "load", runtimeId: "llamacpp", modelId: "gguf/b.gguf" });
    const res = await fetch(`${base}/v1/models`);
    expect(await res.json()).toEqual({
      object: "list",
      data: [{ id: "gguf/b.gguf", object: "model", owned_by: "llamacpp" }],
    });
    expect(received).toEqual([]);
  });
});

/** GET /api/llamacpp/assistant (ADR-0015): the query is checked, problems come back in words. */
describe("Assistente de memória route", () => {
  let app: FastifyInstance;
  let supervisor: RuntimeSupervisor;
  afterEach(async () => {
    await app.close();
    await supervisor.dispose();
  });

  async function start(assistant?: Parameters<typeof buildServer>[0]["assistant"]) {
    supervisor = createSupervisor({
      providers: [
        new FakeProvider({ id: "llamacpp", displayName: "llama.cpp", processPerModel: true }),
      ],
      systemMemory: () => ({ totalRamBytes: 16e9, freeRamBytes: 8e9 }),
    });
    app = await buildServer({
      supervisor,
      activity: createActivityLog(),
      usage: createUsageLog(),
      settings: createMemorySettingsStore(),
      port: 4317,
      ...(assistant && { assistant }),
    });
  }
  const get = (url: string) =>
    app.inject({ method: "GET", url, headers: { host: "127.0.0.1:4317" } });

  it("passes the parsed query and answers the view", async () => {
    const seen: unknown[] = [];
    await start((q) => {
      seen.push(q);
      return Promise.resolve({ problem: "Modelo não encontrado nas pastas do llama.cpp: x" });
    });
    const res = await get(
      "/api/llamacpp/assistant?modelId=gguf%2Fm.gguf&contextSize=16384&kvCache=q8_0",
    );
    expect(seen).toEqual([{ modelId: "gguf/m.gguf", contextSize: 16384, kvCache: "q8_0" }]);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({
      error: "not_found",
      message: "Modelo não encontrado nas pastas do llama.cpp: x",
    });
    const defaults = await get("/api/llamacpp/assistant?modelId=a");
    expect(defaults.statusCode).toBe(404);
    // No context: the model's own maximum (ADR-0017).
    expect(seen[1]).toEqual({ modelId: "a", kvCache: "f16" });
  });

  it("refuses a bad query, and is 404 when not offered", async () => {
    await start(() => Promise.resolve({ problem: "x" }));
    expect((await get("/api/llamacpp/assistant?modelId=a&kvCache=q4_0")).statusCode).toBe(400);
    expect((await get("/api/llamacpp/assistant")).statusCode).toBe(400);
    await app.close();
    await supervisor.dispose();
    await start();
    expect((await get("/api/llamacpp/assistant?modelId=a")).statusCode).toBe(404);
  });
});

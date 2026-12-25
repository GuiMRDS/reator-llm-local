import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import { get as httpGet, type IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import {
  createActivityLog,
  createServerDirectory,
  createSupervisor,
  createRemovedLog,
  createUsageLog,
  type RuntimeSupervisor,
} from "@reator-llm-local/core";
import { FakeProvider } from "@reator-llm-local/core/testing";
import { buildServer } from "../src/server.ts";

const PORT = 4317;
const HOST = { host: `127.0.0.1:${PORT}` };
const json = { ...HOST, "content-type": "application/json" };

describe("daemon HTTP API", () => {
  let provider: FakeProvider;
  let supervisor: RuntimeSupervisor;
  let app: FastifyInstance;

  beforeEach(async () => {
    provider = new FakeProvider({ id: "ollama", displayName: "Ollama" });
    supervisor = createSupervisor({
      providers: [provider],
      systemMemory: () => ({ totalRamBytes: 1, freeRamBytes: 1 }),
    });
    await supervisor.start();
    app = await buildServer({ supervisor, port: PORT, sseHeartbeatMs: 50 });
  });
  afterEach(async () => {
    await app.close();
    await supervisor.dispose();
  });

  it("health identifies the app", async () => {
    const res = await app.inject({ url: "/api/health", headers: HOST });
    expect(res.json()).toEqual({ app: "reator-llm-local", version: "0.0.0" });
  });

  it("serves the snapshot", async () => {
    const res = await app.inject({ url: "/api/snapshot", headers: HOST });
    expect(res.json().runtimes[0]).toMatchObject({ id: "ollama", state: "stopped" });
  });

  it("rejects foreign Host headers (DNS rebinding)", async () => {
    const res = await app.inject({ url: "/api/snapshot", headers: { host: "evil.example:4317" } });
    expect(res.statusCode).toBe(403);
  });

  it("rejects non-JSON POSTs (cross-site simple requests)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/actions",
      headers: { ...HOST, "content-type": "text/plain" },
      payload: JSON.stringify({ kind: "stop", runtimeId: "ollama" }),
    });
    expect(res.statusCode).toBe(415);
    expect(provider.calls).toEqual([]);
  });

  it("performs an action and maps Supervisor errors to HTTP codes", async () => {
    const post = (payload: unknown) =>
      app.inject({
        method: "POST",
        url: "/api/actions",
        headers: json,
        payload: JSON.stringify(payload),
      });

    expect((await post({ kind: "start", runtimeId: "ollama" })).statusCode).toBe(200);
    expect(provider.calls).toEqual(["start"]);
    expect((await post({ kind: "start", runtimeId: "ollama" })).statusCode).toBe(422);
    expect((await post({ kind: "start", runtimeId: "nope" })).statusCode).toBe(404);
    expect((await post({ kind: "explode", runtimeId: "ollama" })).statusCode).toBe(400);

    provider.failNext.load = "no memory";
    const failed = await post({ kind: "load", runtimeId: "ollama", modelId: "chat-1" });
    expect(failed.statusCode).toBe(502);
    expect(failed.json()).toMatchObject({ error: "action_failed" });

    provider.hold("unload");
    const pending = post({ kind: "unload", runtimeId: "ollama", modelId: "chat-1" });
    await new Promise((r) => setTimeout(r, 10));
    const conflict = await post({ kind: "stop", runtimeId: "ollama" });
    expect(conflict.statusCode).toBe(409);
    provider.release("unload");
    expect((await pending).statusCode).toBe(200);

    // "Cancelar" a load in progress: both requests answer 200, the load says it was cancelled.
    provider.hold("load");
    const loading = post({ kind: "load", runtimeId: "ollama", modelId: "chat-1" });
    await new Promise((r) => setTimeout(r, 10));
    expect((await post({ kind: "cancel", runtimeId: "ollama" })).statusCode).toBe(200);
    const cancelledLoad = await loading;
    expect(cancelledLoad.statusCode).toBe(200);
    expect(cancelledLoad.json()).toMatchObject({ ok: false, cancelled: true });
  });

  it("closes while a page keeps the event stream open", async () => {
    await app.listen({ host: "127.0.0.1", port: 0 });
    const { port } = app.server.address() as AddressInfo;
    const res = await new Promise<IncomingMessage>((resolve, reject) =>
      httpGet({ host: "127.0.0.1", port, path: "/api/events", headers: HOST }, resolve).on(
        "error",
        reject,
      ),
    );
    expect(res.headers["content-type"]).toBe("text/event-stream");
    const ended = new Promise<void>((resolve) => res.on("close", () => resolve()));
    res.resume();
    const started = Date.now();
    await app.close();
    await ended;
    expect(Date.now() - started).toBeLessThan(2000);
  }, 5000);

  it("streams the current snapshot first, then changes and notices over SSE", async () => {
    await app.listen({ host: "127.0.0.1", port: 0 });
    const { port } = app.server.address() as AddressInfo;
    // The Host guard is bound to PORT; talk to the real port with the expected Host header.
    // (fetch can't set Host; node:http can)
    const res = await new Promise<IncomingMessage>((resolve, reject) =>
      httpGet({ host: "127.0.0.1", port, path: "/api/events", headers: HOST }, resolve).on(
        "error",
        reject,
      ),
    );
    expect(res.headers["content-type"]).toBe("text/event-stream");
    const reader = (Readable.toWeb(res) as unknown as ReadableStream<BufferSource>)
      .pipeThrough(new TextDecoderStream())
      .getReader();

    let buffer = "";
    const events: { event: string; data: any }[] = [];
    const readUntil = async (n: number) => {
      while (events.length < n) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        let idx;
        while ((idx = buffer.indexOf("\n\n")) >= 0) {
          const block = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const event = /^event: (.*)$/m.exec(block)?.[1];
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (event && data) events.push({ event, data: JSON.parse(data) });
        }
      }
    };

    await readUntil(1);
    expect(events[0]!.event).toBe("snapshot");
    expect(events[0]!.data.runtimes[0].state).toBe("stopped");

    provider.failNext.start = "boom";
    await supervisor.perform({ kind: "start", runtimeId: "ollama" }).catch(() => {});
    await readUntil(7);
    // On connect: the snapshot, the settings (ADR-0011), the Gateway's usage, the update's status
    // (ADR-0024); then the changes.
    expect(events.map((e) => e.event)).toEqual([
      "snapshot",
      "settings",
      "usage",
      "updates",
      "snapshot",
      "snapshot",
      "notice",
    ]);
    expect(events[1]!.data.mcp).toMatchObject({ level: "off", sessions: [] });
    expect(events[2]!.data).toMatchObject({ live: [], recent: [] });
    expect(events[3]!.data).toBeNull(); // nothing can update this one
    expect(events[4]!.data.runtimes[0].state).toBe("starting");
    expect(events[5]!.data.runtimes[0]).toMatchObject({ state: "error", error: "boom" });
    expect(events[6]!.data).toMatchObject({ level: "error", runtimeId: "ollama" });
    await reader.cancel();
    res.destroy();
  });
});

describe("metrics endpoint", () => {
  it("serves the latest sample, or null before the first one", async () => {
    const provider = new FakeProvider({ id: "ollama", displayName: "Ollama" });
    const supervisor = createSupervisor({
      providers: [provider],
      systemMemory: () => ({ totalRamBytes: 1, freeRamBytes: 1 }),
    });
    let latest: unknown = null;
    const metrics = {
      start() {},
      stop() {},
      latest: () => latest,
      subscribe: () => () => {},
    } as never;
    const app = await buildServer({ supervisor, metrics, port: PORT });
    expect((await app.inject({ url: "/api/metrics", headers: HOST })).json()).toBeNull();
    latest = {
      at: "x",
      cpu: { percent: 5, cores: 12 },
      ram: { totalBytes: 2, usedBytes: 1 },
      gpu: { name: null, percent: null, vramTotalBytes: null, vramUsedBytes: null },
      runtimes: [],
    };
    expect((await app.inject({ url: "/api/metrics", headers: HOST })).json()).toMatchObject({
      cpu: { percent: 5 },
    });
    await app.close();
    await supervisor.dispose();
  });
});

describe("activity endpoint", () => {
  it("serves the history newest first and streams it on connect", async () => {
    const provider = new FakeProvider({ id: "ollama", displayName: "Ollama" });
    const supervisor = createSupervisor({
      providers: [provider],
      systemMemory: () => ({ totalRamBytes: 1, freeRamBytes: 1 }),
    });
    await supervisor.start();
    const activity = createActivityLog();
    activity.observe(supervisor.getSnapshot().runtimes);
    supervisor.subscribe((e) => {
      if (e.type === "snapshot") activity.observe(e.snapshot.runtimes);
    });
    const app = await buildServer({ supervisor, activity, port: PORT });
    expect((await app.inject({ url: "/api/activity", headers: HOST })).json()).toEqual([]);
    await supervisor.perform({ kind: "start", runtimeId: "ollama" });
    const list = (await app.inject({ url: "/api/activity", headers: HOST })).json<
      { text: string }[]
    >();
    expect(list.map((e) => e.text)).toEqual(["Ollama ligado", "Ollama ligando"]);
    const cleared = await app.inject({
      method: "POST",
      url: "/api/activity/clear",
      headers: json,
      payload: "{}",
    });
    expect(cleared.statusCode).toBe(200);
    expect((await app.inject({ url: "/api/activity", headers: HOST })).json()).toEqual([]);
    await app.close();
    await supervisor.dispose();
  });
});

describe("storage endpoints (ADR-0016)", () => {
  it("serves the storage view and forgets a Removidos entry by id", async () => {
    const supervisor = createSupervisor({
      providers: [new FakeProvider({ id: "ollama", displayName: "Ollama" })],
      systemMemory: () => ({ totalRamBytes: 1, freeRamBytes: 1 }),
    });
    await supervisor.start();
    const removed = createRemovedLog();
    await removed.start();
    removed.recordDeleted({
      runtimeId: "ollama",
      modelId: "qwen3:8b",
      sizeBytes: 5,
      reinstall: { command: "ollama pull qwen3:8b", repo: null, guessed: false },
    });
    const app = await buildServer({
      supervisor,
      removed,
      storage: async () => ({
        drives: [],
        models: [],
        removed: removed.list(),
        pullable: [],
        recoverable: [],
      }),
      port: PORT,
    });
    const view = (await app.inject({ url: "/api/storage", headers: HOST })).json();
    expect(view.removed).toMatchObject([{ modelId: "qwen3:8b", how: "reator" }]);
    const id = view.removed[0].id as number;
    const forget = (body: unknown) =>
      app.inject({
        method: "POST",
        url: "/api/removed/forget",
        headers: json,
        payload: JSON.stringify(body),
      });
    expect((await forget({ id: "x" })).statusCode).toBe(400);
    expect((await forget({ id })).statusCode).toBe(200);
    expect((await forget({ id })).statusCode).toBe(404);
    expect(removed.list()).toEqual([]);
    await app.close();
    await supervisor.dispose();
  });

  it("rejects a pull with a name that isn't a model name", async () => {
    const supervisor = createSupervisor({
      providers: [new FakeProvider({ id: "ollama", displayName: "Ollama", running: true })],
      systemMemory: () => ({ totalRamBytes: 1, freeRamBytes: 1 }),
    });
    await supervisor.start();
    const app = await buildServer({ supervisor, port: PORT });
    const res = await app.inject({
      method: "POST",
      url: "/api/actions",
      headers: json,
      payload: JSON.stringify({ kind: "pull", runtimeId: "ollama", modelId: "x; rm -rf /" }),
    });
    expect(res.statusCode).toBe(400);
    expect((await app.inject({ url: "/api/storage", headers: HOST })).statusCode).toBe(404);
    await app.close();
    await supervisor.dispose();
  });
});

describe("usage endpoint", () => {
  it("serves every kept day and clears the counts on request (JSON only)", async () => {
    const supervisor = createSupervisor({
      providers: [new FakeProvider({ id: "ollama", displayName: "Ollama" })],
      systemMemory: () => ({ totalRamBytes: 1, freeRamBytes: 1 }),
    });
    await supervisor.start();
    const usage = createUsageLog();
    await usage.start();
    usage
      .begin({ agent: "aider", runtimeId: "ollama", modelId: "m", api: "openai", kind: "chat" })
      .finish({ outcome: "ok", status: 200, inputTokens: 3, outputTokens: 4, estimated: false });
    const app = await buildServer({ supervisor, usage, port: PORT });
    const before = (await app.inject({ url: "/api/usage", headers: HOST })).json();
    expect(before.days).toMatchObject([{ agent: "aider", inputTokens: 3, outputTokens: 4 }]);
    const plain = await app.inject({
      method: "POST",
      url: "/api/usage/clear",
      headers: { ...HOST, "content-type": "text/plain" },
      payload: "{}",
    });
    expect(plain.statusCode).toBe(415);
    const cleared = await app.inject({
      method: "POST",
      url: "/api/usage/clear",
      headers: json,
      payload: "{}",
    });
    expect(cleared.statusCode).toBe(200);
    const after = (await app.inject({ url: "/api/usage", headers: HOST })).json();
    expect(after).toMatchObject({ days: [], recent: [] });
    await app.close();
    await supervisor.dispose();
  });
});

describe("servers endpoints", () => {
  it("lists, adds (validated), removes; nothing answers on the test ports", async () => {
    const supervisor = createSupervisor({
      providers: [new FakeProvider({ id: "ollama", displayName: "Ollama" })],
      systemMemory: () => ({ totalRamBytes: 1, freeRamBytes: 1 }),
    });
    const servers = createServerDirectory({ known: [{ name: "Nada", port: 1 }] });
    await servers.start();
    const app = await buildServer({ supervisor, servers, port: PORT });
    const post = (url: string, payload: unknown) =>
      app.inject({ method: "POST", url, headers: json, payload: JSON.stringify(payload) });

    expect((await app.inject({ url: "/api/servers", headers: HOST })).json()).toEqual([]);
    expect((await post("/api/servers", { url: "ftp://x" })).statusCode).toBe(400);
    const added = await post("/api/servers", { url: "127.0.0.1:1" });
    expect(added.json()).toMatchObject({
      url: "http://127.0.0.1:1",
      source: "manual",
      online: false,
    });
    expect((await post("/api/servers/refresh", {})).json()).toHaveLength(1);
    expect((await post("/api/servers/remove", { url: "http://127.0.0.1:1" })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/servers", headers: HOST })).json()).toEqual([]);
    servers.stop();
    await app.close();
    await supervisor.dispose();
  });
});

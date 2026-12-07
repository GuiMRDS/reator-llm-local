import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ActivityEvent, ModelTestResult, RuntimeView } from "@reator-llm-local/shared";
import {
  createActivityLog,
  createFileActivityStore,
  diffRuntimes,
  sanitizeClientName,
} from "../src/activity.ts";

const runtime = (over: Partial<RuntimeView> = {}): RuntimeView => ({
  id: "ollama",
  displayName: "Ollama",
  processPerModel: false,
  state: "running",
  externallyStarted: false,
  installPath: null,
  error: null,
  pendingAction: null,
  models: [
    {
      id: "qwen3:8b",
      sizeBytes: 5e9,
      family: "qwen3",
      parameterSize: "8.2B",
      quantization: "Q4_K_M",
      kind: "chat",
      loaded: null,
    },
  ],
  ...over,
});
const loaded = () =>
  runtime({
    models: [
      {
        ...runtime().models[0]!,
        loaded: { totalBytes: 5.6e9, vramBytes: 5.6e9, ramBytes: 0, expiresAt: null },
      },
    ],
  });

describe("activity", () => {
  let dir = "";
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    dir = "";
  });

  it("diffRuntimes describes state changes, loads and unloads", () => {
    const stopped = runtime({ state: "stopped" });
    const starting = runtime({ state: "starting", pendingAction: { kind: "start" } });
    expect(diffRuntimes(null, [stopped])).toEqual([]);
    expect(diffRuntimes([stopped], [starting]).map((e) => e.text)).toEqual(["Ollama ligando"]);
    const loading = runtime({ pendingAction: { kind: "load", modelId: "qwen3:8b" } });
    expect(diffRuntimes([runtime()], [loading]).map((e) => e.kind)).toEqual(["loading"]);
    expect(diffRuntimes([loading], [loaded()]).map((e) => e.text)).toEqual([
      "qwen3:8b carregado · 5,2 GB",
    ]);
    expect(diffRuntimes([loaded()], [runtime()]).map((e) => e.text)).toEqual([
      "qwen3:8b saiu da memória",
    ]);
  });

  it("tells a cancelled start and an interrupted load apart from normal events", () => {
    const starting = runtime({ state: "starting", pendingAction: { kind: "start" } });
    expect(diffRuntimes([starting], [runtime({ state: "stopped" })]).map((e) => e.text)).toEqual([
      "Ollama: inicialização cancelada",
    ]);
    expect(diffRuntimes([runtime()], [runtime({ state: "stopped" })]).map((e) => e.text)).toEqual([
      "Ollama desligado",
    ]);
    const loading = runtime({ pendingAction: { kind: "load", modelId: "qwen3:8b" } });
    expect(diffRuntimes([loading], [runtime()]).map((e) => [e.kind, e.text])).toEqual([
      ["unloaded", "carregamento de qwen3:8b interrompido"],
    ]);
  });

  it("keeps events newest first, capped, and tells subscribers", () => {
    const log = createActivityLog({ max: 2, now: () => new Date("2026-01-01T10:00:00Z") });
    const seen: ActivityEvent[][] = [];
    log.subscribe((e) => seen.push(e));
    log.observe([runtime({ state: "stopped" })]); // first snapshot: nothing to compare
    log.observe([runtime({ state: "starting" })]);
    log.observe([runtime()]);
    log.observe([loaded()]);
    expect(log.list().map((e) => [e.id, e.text])).toEqual([
      [3, "qwen3:8b carregado · 5,2 GB"],
      [2, "Ollama ligado"],
    ]);
    expect(log.list()[0]!.at).toBe("2026-01-01T10:00:00.000Z");
    expect(seen).toHaveLength(3);
  });

  it("survives a restart through the file store, continuing the ids", async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "reator-llm-local-activity-"));
    const file = path.join(dir, "sub", "activity.json");

    const first = createActivityLog({ store: createFileActivityStore(file) });
    await first.start();
    first.observe([runtime({ state: "stopped" })]);
    first.observe([runtime()]);
    await first.flush();
    expect(JSON.parse(await readFile(file, "utf8")).events).toHaveLength(1);

    const second = createActivityLog({ store: createFileActivityStore(file) });
    await second.start();
    expect(second.list().map((e) => e.text)).toEqual(["Ollama ligado"]);
    second.observe([runtime()]);
    second.observe([runtime({ state: "stopped" })]);
    expect(second.list().map((e) => [e.id, e.text])).toEqual([
      [2, "Ollama desligado"],
      [1, "Ollama ligado"],
    ]);
    await second.flush();
  });

  it("reads a file saved with a BOM (Notepad, PowerShell 5.1)", async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "reator-llm-local-activity-"));
    const file = path.join(dir, "activity.json");
    await writeFile(
      file,
      String.fromCharCode(0xfeff) +
        JSON.stringify({
          events: [{ id: 3, at: "x", kind: "running", runtimeId: "ollama", text: "ok" }],
          lastId: 3,
        }),
    );
    expect((await createFileActivityStore(file).load()).events.map((e) => e.text)).toEqual(["ok"]);
  });

  it("a missing or corrupt file starts empty; bad entries are skipped", async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "reator-llm-local-activity-"));
    const file = path.join(dir, "activity.json");
    expect(await createFileActivityStore(file).load()).toEqual({ events: [], lastId: 0 });
    await writeFile(file, "{not json");
    expect(await createFileActivityStore(file).load()).toEqual({ events: [], lastId: 0 });
    await writeFile(
      file,
      JSON.stringify({
        events: [
          { id: 1, at: "x", kind: "running", runtimeId: "ollama", text: "ok" },
          { id: "bad" },
        ],
      }),
    );
    expect((await createFileActivityStore(file).load()).events).toHaveLength(1);
  });

  it("records how long things took: start-up, load, time in memory and busy time", () => {
    let t = Date.parse("2026-01-01T10:00:00Z");
    const log = createActivityLog({ now: () => new Date(t) });
    const usage = (gpu: number) => [
      {
        runtimeId: "ollama",
        processes: 2,
        cpuPercent: 1,
        memoryBytes: 0,
        gpuPercent: gpu,
        vramBytes: 0,
      },
    ];
    log.observe([runtime({ state: "stopped" })]);
    log.observe([runtime({ state: "starting" })]);
    t += 30_000;
    log.observe([runtime()]);
    log.observe([runtime({ pendingAction: { kind: "load", modelId: "qwen3:8b" } })]);
    t += 8_000;
    log.observe([loaded()]);
    log.observeUsage(usage(0)); // first sample only sets the clock
    t += 2_000;
    log.observeUsage(usage(90)); // busy: +2 s
    t += 2_000;
    log.observeUsage(usage(1)); // idle
    t += 60_000;
    log.observeUsage(usage(95)); // gap too long (sleep): not counted
    t += 3_000;
    log.observeUsage(usage(95)); // busy: +3 s
    t += 5_000;
    log.observe([runtime()]);
    t += 1_000;
    log.observe([runtime({ state: "stopped", models: [] })]);

    const byKind = Object.fromEntries(log.list().map((e) => [e.kind, e]));
    expect(byKind.running).toMatchObject({ durationMs: 30_000 });
    expect(byKind.loaded).toMatchObject({
      modelId: "qwen3:8b",
      durationMs: 8_000,
      bytes: 5.6e9,
      model: { family: "qwen3", parameterSize: "8.2B", quantization: "Q4_K_M", kind: "chat" },
    });
    expect(byKind.unloaded).toMatchObject({
      modelId: "qwen3:8b",
      durationMs: 72_000,
      activeMs: 5_000,
    });
    expect(byKind.stopped).toMatchObject({ durationMs: 81_000 });

    log.clear();
    expect(log.list()).toEqual([]);
  });

  it("after a restart, open sessions resume from the saved history", async () => {
    const saved = [
      {
        id: 2,
        at: "2026-01-01T10:05:00.000Z",
        kind: "loaded" as const,
        runtimeId: "ollama",
        text: "x",
        modelId: "qwen3:8b",
      },
      {
        id: 1,
        at: "2026-01-01T10:00:00.000Z",
        kind: "running" as const,
        runtimeId: "ollama",
        text: "y",
      },
    ];
    let t = Date.parse("2026-01-01T11:00:00Z");
    const log = createActivityLog({
      now: () => new Date(t),
      store: { load: async () => ({ events: saved, lastId: 2 }), save: async () => {} },
    });
    await log.start();
    log.observe([loaded()]); // baseline after restart
    t += 60_000;
    log.observe([runtime({ state: "stopped", models: [] })]);
    const byKind = Object.fromEntries(log.list().map((e) => [e.kind, e]));
    expect(byKind.stopped!.durationMs).toBe(61 * 60_000);
  });

  it("ids keep growing after 'Limpar histórico' and a restart (no reuse)", async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "reator-llm-local-activity-"));
    const file = path.join(dir, "activity.json");
    const first = createActivityLog({ store: createFileActivityStore(file) });
    await first.start();
    first.observe([runtime({ state: "stopped" })]);
    first.observe([runtime()]);
    first.observe([runtime({ state: "stopped" })]);
    first.clear();
    await first.flush();
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ events: [], lastId: 2 });

    const second = createActivityLog({ store: createFileActivityStore(file) });
    await second.start();
    second.observe([runtime({ state: "stopped" })]);
    second.observe([runtime()]);
    expect(second.list().map((e) => e.id)).toEqual([3]);
    await second.flush();
  });

  it("reads files written before lastId existed", async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "reator-llm-local-activity-"));
    const file = path.join(dir, "activity.json");
    await writeFile(
      file,
      JSON.stringify({
        events: [{ id: 7, at: "x", kind: "running", runtimeId: "ollama", text: "ok" }],
      }),
    );
    expect((await createFileActivityStore(file).load()).lastId).toBe(7);
  });

  describe("Teste de modelo", () => {
    const result = (over: Partial<ModelTestResult> = {}): ModelTestResult => ({
      testKind: "chat",
      outcome: "ok",
      reason: null,
      firstTokenMs: 310,
      tokensPerSecond: 42.46,
      tokens: 2,
      totalMs: 1840,
      estimated: false,
      dimensions: null,
      reasoningOnly: false,
      mayLoad: false,
      ...over,
    });
    const model = {
      family: "qwen3",
      parameterSize: "8.2B",
      quantization: "Q4_K_M",
      kind: "chat" as const,
    };

    it("records a finished test with its numbers in pt-BR and no question or answer", () => {
      const log = createActivityLog({ now: () => new Date("2026-12-03T10:00:00Z") });
      log.recordTest({ runtimeId: "ollama", modelId: "qwen3:8b", model, result: result() });
      const [e] = log.list();
      expect(e).toMatchObject({
        kind: "tested",
        runtimeId: "ollama",
        modelId: "qwen3:8b",
        text: "qwen3:8b testado · 42,5 tokens/s",
        durationMs: 1840,
        test: { outcome: "ok", tokensPerSecond: 42.46, firstTokenMs: 310, tokens: 2 },
      });
      // The summary schema has no room for text, and the stored event has none.
      expect(Object.keys(e!.test!)).not.toContain("reasoningOnly");
      expect(JSON.stringify(e)).not.toMatch(/Responda|OK"/);
    });

    it("words failures, estimates, embeddings and server tests", () => {
      const log = createActivityLog();
      log.recordTest({
        runtimeId: "ollama",
        modelId: "a",
        result: result({ outcome: "failed", reason: "O modelo não respondeu em 60 s." }),
      });
      log.recordTest({ runtimeId: "ollama", modelId: "b", result: result({ estimated: true }) });
      log.recordTest({
        runtimeId: "ollama",
        modelId: "c",
        result: result({ testKind: "embedding", tokensPerSecond: null, dimensions: 768 }),
      });
      log.recordTest({
        runtimeId: null,
        server: { url: "http://192.168.0.50:8080", name: "192.168.0.50:8080" },
        modelId: "d",
        result: result(),
      });
      expect(log.list().map((e) => e.text)).toEqual([
        "d testado · 42,5 tokens/s",
        "c testado · 768 dimensões",
        "b testado · ≈ 42,5 tokens/s",
        "a testado · teste falhou",
      ]);
      expect(log.list()[0]).toMatchObject({
        runtimeId: null,
        server: { name: "192.168.0.50:8080" },
      });
      expect(log.list()[3]!.test!.reason).toBe("O modelo não respondeu em 60 s.");
    });

    it("skips cancelled tests", () => {
      const log = createActivityLog();
      log.recordTest({
        runtimeId: "ollama",
        modelId: "a",
        result: result({ outcome: "cancelled" }),
      });
      expect(log.list()).toEqual([]);
    });
  });

  describe("MCP queries (ADR-0011)", () => {
    const clock = (start: string) => {
      let t = Date.parse(start);
      return { now: () => new Date(t), advance: (ms: number) => (t += ms) };
    };

    it("groups one client's calls within 10 min into one event, without arguments", () => {
      const c = clock("2026-12-05T10:00:00Z");
      const log = createActivityLog({ now: c.now });
      log.recordQuery({ client: "Claude Code", tool: "get_status" });
      const first = log.list()[0]!;
      c.advance(60_000);
      log.recordQuery({ client: "Claude Code", tool: "list_models" });
      c.advance(9 * 60_000);
      log.recordQuery({ client: "Claude Code", tool: "get_status" });
      expect(log.list()).toHaveLength(1);
      expect(log.list()[0]).toMatchObject({
        id: first.id,
        kind: "queried",
        runtimeId: null,
        at: "2026-12-05T10:10:00.000Z",
        text: "Claude Code consultou via MCP · get_status, list_models · 3 chamadas",
        mcp: {
          client: "Claude Code",
          tools: ["get_status", "list_models"],
          calls: 3,
          since: "2026-12-05T10:00:00.000Z",
        },
      });
    });

    it("opens a new event after 10 min of quiet, or for another client", () => {
      const c = clock("2026-12-05T10:00:00Z");
      const log = createActivityLog({ now: c.now });
      log.recordQuery({ client: "Cursor", tool: "get_status" });
      log.recordQuery({ client: "OpenCode", tool: "list_models" });
      c.advance(10 * 60_000 + 1);
      log.recordQuery({ client: "Cursor", tool: "get_resources" });
      expect(log.list().map((e) => e.text)).toEqual([
        "Cursor consultou via MCP · get_resources · 1 chamada",
        "OpenCode consultou via MCP · list_models · 1 chamada",
        "Cursor consultou via MCP · get_status · 1 chamada",
      ]);
      const ids = log.list().map((e) => e.id);
      expect(new Set(ids).size).toBe(3);
    });

    it("moves the updated event to the top, keeping its id", () => {
      const c = clock("2026-12-05T10:00:00Z");
      const log = createActivityLog({ now: c.now });
      log.recordQuery({ client: "Cursor", tool: "get_status" });
      log.recordTest({
        runtimeId: "ollama",
        modelId: "a",
        result: {
          testKind: "chat",
          outcome: "ok",
          reason: null,
          firstTokenMs: 1,
          tokensPerSecond: 10,
          tokens: 1,
          totalMs: 5,
          estimated: false,
          dimensions: null,
          reasoningOnly: false,
          mayLoad: false,
        },
      });
      log.recordQuery({ client: "Cursor", tool: "get_status" });
      expect(log.list().map((e) => [e.id, e.kind])).toEqual([
        [1, "queried"],
        [2, "tested"],
      ]);
    });

    it("cleans the client's name: no control characters, 64 at most, a fallback", () => {
      expect(sanitizeClientName("Claude\u0000 Code\n")).toBe("Claude Code");
      expect(sanitizeClientName("x".repeat(100))).toHaveLength(64);
      expect(sanitizeClientName("  ")).toBe("Cliente desconhecido");
      expect(sanitizeClientName(undefined)).toBe("Cliente desconhecido");
    });

    it("survives a restart through the file", async () => {
      dir = await mkdtemp(path.join(os.tmpdir(), "activity-"));
      const file = path.join(dir, "activity.json");
      const log = createActivityLog({ store: createFileActivityStore(file) });
      await log.start();
      log.recordQuery({ client: "Cursor", tool: "get_status" });
      await log.flush();
      const again = createActivityLog({ store: createFileActivityStore(file) });
      await again.start();
      expect(again.list()[0]).toMatchObject({ kind: "queried", mcp: { client: "Cursor" } });
    });
  });

  it("records an agent's Ação as its own event, never grouped (ADR-0012)", () => {
    const log = createActivityLog({ now: () => new Date("2026-12-05T10:00:00Z") });
    const ask = { client: "Claude Code", tool: "load_model", runtimeId: "ollama" };
    log.recordAgentAction({ ...ask, action: "carregar qwen3:8b", modelId: "qwen3:8b" });
    log.recordAgentAction({ ...ask, tool: "unload_model", action: "descarregar qwen3:8b" });
    const [last, first] = log.list();
    expect(log.list()).toHaveLength(2);
    expect(first).toMatchObject({
      kind: "agent_action",
      runtimeId: "ollama",
      modelId: "qwen3:8b",
      text: "Claude Code pediu: carregar qwen3:8b",
      agent: { client: "Claude Code", tool: "load_model", action: "carregar qwen3:8b" },
    });
    expect(last!.text).toBe("Claude Code pediu: descarregar qwen3:8b");
    expect(last!.id).toBeGreaterThan(first!.id);
  });
});

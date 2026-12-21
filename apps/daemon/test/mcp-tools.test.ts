import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  McpBenchmarksOutput,
  McpListModelsOutput,
  McpListServersOutput,
  McpRecommendOutput,
  McpResourcesOutput,
  McpStatusOutput,
} from "@reator-llm-local/shared/mcp";
import {
  getModelBenchmarks,
  getResources,
  getStatus,
  getTokenUsage,
  listModels,
  listServers,
  recommendModel,
} from "../src/mcp/tools.ts";
import { GB, makeWorld, testResult, type World } from "./mcp-fixtures.ts";

describe("MCP tools (ADR-0011)", () => {
  let w: World;
  beforeEach(async () => {
    w = await makeWorld();
  });
  afterEach(() => w.dispose());

  describe("get_status", () => {
    it("lists every Runtime: installed, running, version, what holds it", () => {
      const out = McpStatusOutput.parse(getStatus(w.view));
      expect(out.daemon).toMatchObject({ app: "reator-llm-local", version: "9.9.9" });
      expect(out.busy).toBe(false);
      expect(out.runtimes).toEqual([
        expect.objectContaining({
          id: "ollama",
          name: "Ollama",
          installed: true,
          state: "running",
          running: true,
          version: "0.13.0",
          pendingAction: null,
          modelCount: 4,
          loadedCount: 3,
        }),
        expect.objectContaining({
          id: "lmstudio",
          installed: true,
          running: false,
          version: null,
          modelCount: 0,
        }),
      ]);
    });

    it("shows an action in progress", async () => {
      w.ollama.hold("load");
      const loading = w.supervisor.perform({
        kind: "load",
        runtimeId: "ollama",
        modelId: "idle:3b",
      });
      const out = getStatus(w.view);
      expect(out.busy).toBe(true);
      expect(out.runtimes[0]!.pendingAction).toEqual({ kind: "load", modelId: "idle:3b" });
      w.ollama.release("load");
      await loading;
    });

    it("says when a Runtime is not installed", async () => {
      w.lmstudio.installed = false;
      await w.supervisor.dispose();
      const { createSupervisor } = await import("@reator-llm-local/core");
      const sup = createSupervisor({
        providers: [w.lmstudio],
        systemMemory: () => ({ totalRamBytes: 1, freeRamBytes: 1 }),
      });
      await sup.start();
      const out = getStatus({ ...w.view, snapshot: () => sup.getSnapshot() });
      expect(out.runtimes[0]).toMatchObject({ installed: false, state: "not_installed" });
      await sup.dispose();
    });
  });

  describe("list_models", () => {
    it("gives kind, size, quantization and memory of every model", () => {
      const out = McpListModelsOutput.parse(listModels(w.view));
      expect(out.models).toHaveLength(4);
      expect(out.models.find((m) => m.modelId === "slow:8b")).toMatchObject({
        runtimeId: "ollama",
        runtimeRunning: true,
        kind: "chat",
        sizeBytes: 5 * GB,
        quantization: "Q4_K_M",
        loaded: true,
        memory: { totalBytes: 5.6 * GB, vramBytes: 5.6 * GB, ramBytes: 0, expiresAt: null },
      });
      expect(out.models.find((m) => m.modelId === "idle:3b")).toMatchObject({
        loaded: false,
        memory: null,
      });
      expect(out.models.find((m) => m.modelId === "embed:small")!.kind).toBe("embedding");
    });

    it("filters by Runtime and by loaded", () => {
      expect(listModels(w.view, { loadedOnly: true }).models.map((m) => m.modelId)).toEqual([
        "fast:1b",
        "slow:8b",
        "embed:small",
      ]);
      expect(listModels(w.view, { runtimeId: "lmstudio" }).models).toEqual([]);
    });
  });

  describe("get_resources", () => {
    it("gives free and used CPU, RAM, GPU and VRAM, and what the local AI uses", () => {
      const out = McpResourcesOutput.parse(getResources(w.view));
      expect(out).toMatchObject({
        available: true,
        cpu: { percent: 30, cores: 16 },
        ram: { totalBytes: 32 * GB, usedBytes: 20 * GB, freeBytes: 12 * GB },
        gpu: { name: "RTX", percent: 60, unifiedMemory: false },
        vram: { totalBytes: 12 * GB, usedBytes: 8 * GB, freeBytes: 4 * GB },
        localAi: { cpuPercent: 10, memoryBytes: 1 * GB, gpuPercent: 55, vramBytes: 6 * GB },
      });
      expect(out.localAi!.runtimes).toHaveLength(2);
    });

    it("unified memory: says so, and never offers the GPU more than the RAM has free", () => {
      const m = w.metrics.latest!;
      w.metrics.latest = { ...m, gpu: { ...m.gpu, vramTotalBytes: 24 * GB, unifiedMemory: true } };
      expect(McpResourcesOutput.parse(getResources(w.view))).toMatchObject({
        gpu: { unifiedMemory: true },
        ram: { freeBytes: 12 * GB },
        vram: { totalBytes: 24 * GB, usedBytes: 8 * GB, freeBytes: 12 * GB },
      });
    });

    it("says there is no sample yet right after start", () => {
      w.metrics.latest = null;
      const out = McpResourcesOutput.parse(getResources(w.view));
      expect(out).toMatchObject({ available: false, cpu: null, localAi: null });
    });
  });

  describe("list_servers", () => {
    it("lists servers with the addresses of each API and the models exposed", () => {
      const out = McpListServersOutput.parse(listServers(w.view));
      expect(out.servers[0]).toMatchObject({
        name: "Ollama",
        runtimeId: "ollama",
        online: true,
        models: ["fast:1b", "slow:8b", "embed:small", "idle:3b"],
        endpoints: { ollama: "http://127.0.0.1:11434", openai: "http://127.0.0.1:11434/v1" },
      });
      expect(out.servers[1]).toMatchObject({
        source: "manual",
        online: false,
        endpoints: { ollama: null, openai: "http://192.168.0.50:8080/v1" },
      });
    });
  });

  describe("get_model_benchmarks", () => {
    it("gives the latest tests per model, newest first, from the Histórico", () => {
      const out = McpBenchmarksOutput.parse(getModelBenchmarks(w.view));
      expect(out.note).toBeNull();
      const slow = out.models.find((m) => m.modelId === "slow:8b")!;
      expect(slow.tests.map((t) => t.tokensPerSecond)).toEqual([15, 12]);
      expect(slow.tests[0]).toMatchObject({ outcome: "ok", firstTokenMs: 300, totalMs: 1500 });
      const remote = out.models.find((m) => m.modelId === "remote-model")!;
      expect(remote).toMatchObject({ runtimeId: null, server: { name: "192.168.0.50:8080" } });
    });

    it("filters and limits", () => {
      const out = getModelBenchmarks(w.view, { modelId: "slow:8b", limit: 1 });
      expect(out.models).toHaveLength(1);
      expect(out.models[0]!.tests).toHaveLength(1);
      expect(getModelBenchmarks(w.view, { runtimeId: "lmstudio" }).models).toEqual([]);
    });

    it("explains how to get benchmarks when there are none", () => {
      w.activity.clear();
      const out = getModelBenchmarks(w.view);
      expect(out.models).toEqual([]);
      expect(out.note).toMatch(/No model test in the Histórico\. Run a Teste de modelo/);
    });

    it("never carries a question or an answer", () => {
      expect(JSON.stringify(getModelBenchmarks(w.view))).not.toMatch(/prompt|Responda|"text"/);
    });
  });

  describe("recommend_model", () => {
    it("picks the fastest loaded chat model, with its addresses", () => {
      const out = McpRecommendOutput.parse(recommendModel(w.view, { kind: "chat" }));
      expect(out.recommended).toMatchObject({
        runtimeId: "ollama",
        modelId: "fast:1b",
        tokensPerSecond: 80,
        endpoints: { ollama: "http://127.0.0.1:11434", openai: "http://127.0.0.1:11434/v1" },
      });
      expect(out.reason).toBe("fast:1b on Ollama: 80 tokens/s in its latest test.");
      expect(out.candidates.map((c) => [c.modelId, c.eligible])).toEqual([
        ["fast:1b", true],
        ["slow:8b", true],
        ["embed:small", false],
      ]);
    });

    it("never recommends a model that is not loaded", () => {
      const ids = recommendModel(w.view, { kind: "chat" }).candidates.map((c) => c.modelId);
      expect(ids).not.toContain("idle:3b");
    });

    it("applies the minimum speed and explains the rejections", () => {
      const out = recommendModel(w.view, { kind: "chat", minTokensPerSecond: 100 });
      expect(out.recommended).toBeNull();
      expect(out.reason).toBe("No loaded chat model qualifies; see each candidate's reason.");
      expect(out.candidates.find((c) => c.modelId === "slow:8b")!.reason).toBe(
        "15 tokens/s in its latest test, below the minimum of 100.",
      );
    });

    it("skips models whose latest test failed", () => {
      w.activity.recordTest({
        runtimeId: "ollama",
        modelId: "fast:1b",
        result: testResult({ outcome: "failed", reason: "O modelo não respondeu em 60 s." }),
      });
      const out = recommendModel(w.view, { kind: "chat" });
      expect(out.recommended?.modelId).toBe("slow:8b");
      expect(out.candidates.find((c) => c.modelId === "fast:1b")).toMatchObject({
        eligible: false,
        reason: "Its latest test failed: O modelo não respondeu em 60 s.",
      });
    });

    it("recommends an untested model only without a minimum speed", () => {
      w.activity.clear();
      const out = recommendModel(w.view, { kind: "chat" });
      expect(out.recommended).toMatchObject({ testedAt: null, tokensPerSecond: null });
      expect(out.reason).toMatch(/no loaded model has been tested yet/);
      const strict = recommendModel(w.view, { kind: "chat", minTokensPerSecond: 5 });
      expect(strict.recommended).toBeNull();
      expect(strict.candidates[0]!.reason).toMatch(/Not tested yet/);
    });

    it("ranks embedding models by their latest test's total time", () => {
      w.activity.recordTest({
        runtimeId: "ollama",
        modelId: "embed:small",
        result: testResult({ testKind: "embedding", tokensPerSecond: null, dimensions: 768 }),
      });
      const out = recommendModel(w.view, { kind: "embedding", minTokensPerSecond: 1000 });
      expect(out.recommended).toMatchObject({ modelId: "embed:small", totalMs: 1500 });
      expect(out.candidates.filter((c) => c.eligible)).toHaveLength(1);
    });

    it("says why when nothing is loaded or no Runtime runs", async () => {
      await w.supervisor.perform({ kind: "unload", runtimeId: "ollama", modelId: "fast:1b" });
      await w.supervisor.perform({ kind: "unload", runtimeId: "ollama", modelId: "slow:8b" });
      await w.supervisor.perform({ kind: "unload", runtimeId: "ollama", modelId: "embed:small" });
      const none = recommendModel(w.view, { kind: "chat" });
      expect(none).toMatchObject({ recommended: null, candidates: [] });
      expect(none.reason).toMatch(/^No model is loaded\..*never loads models/);
      await w.supervisor.perform({ kind: "stop", runtimeId: "ollama" });
      expect(recommendModel(w.view, { kind: "chat" }).reason).toMatch(/^No Runtime is running/);
    });

    it("says when no loaded model is of the kind asked", async () => {
      await w.supervisor.perform({ kind: "unload", runtimeId: "ollama", modelId: "embed:small" });
      const out = recommendModel(w.view, { kind: "embedding" });
      expect(out.recommended).toBeNull();
      expect(out.reason).toMatch(/^No loaded model is an embedding model/);
    });
  });
});

describe("get_token_usage (ADR-0013)", () => {
  it("adds the Gateway's days by agent and by model, most tokens first", async () => {
    const w = await makeWorld();
    const now = Date.parse("2026-12-05T12:00:00");
    const day = (d: string, agent: string, modelId: string, input: number, output: number) => ({
      day: d,
      agent,
      runtimeId: "ollama",
      modelId,
      requests: 1,
      inputTokens: input,
      outputTokens: output,
      durationMs: 1000,
    });
    w.usage.push(
      day("2026-11-20", "opencode", "slow:8b", 9999, 9999),
      day("2026-12-01", "opencode", "slow:8b", 100, 50),
      day("2026-12-05", "claude-code", "fast:1b", 1000, 500),
      day("2026-12-05", "opencode", "fast:1b", 10, 5),
    );
    const week = getTokenUsage(w.view, { period: "7d" }, now);
    expect(week.from).toBe("2026-11-29");
    expect(week.total).toEqual({ requests: 3, inputTokens: 1110, outputTokens: 555 });
    expect(week.byAgent.map((a) => a.agent)).toEqual(["claude-code", "opencode"]);
    expect(week.byModel[0]).toMatchObject({ modelId: "fast:1b", inputTokens: 1010 });
    expect(getTokenUsage(w.view, { period: "today" }, now).total.requests).toBe(2);
    expect(getTokenUsage(w.view, { period: "30d" }, now).total.requests).toBe(4);
    w.usage.length = 0;
    expect(getTokenUsage(w.view, {}, now).note).toMatch(/No requests through the Reator's Gateway/);
    await w.dispose();
  });
});

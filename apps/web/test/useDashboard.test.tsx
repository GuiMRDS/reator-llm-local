import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type {
  Action,
  ActivityEvent,
  Metrics,
  Notice,
  RuntimeView,
  Snapshot,
  StorageView,
  SettingsPatch,
} from "@reator-llm-local/shared";
import { DaemonError, type DaemonClient, type DaemonHandlers } from "../src/api/daemon-client.ts";
import { useDashboard } from "../src/hooks/useDashboard.ts";
import {
  modelControls,
  runtimeControls,
  formatBytes,
  fmtNum,
  memoryLabel,
  gaugeFraction,
  loadedBytes,
} from "../src/logic/present.ts";
import { formatRate, formatUptime, niceMax, perfResources } from "../src/logic/performance.ts";
import { eventDetails, formatDuration, groupByDay, modelUsage } from "../src/logic/history.ts";
import { endpointsOf, isLocalAddress, sortServers, sourceLabel } from "../src/logic/servers.ts";

function fakeClient() {
  let handlers: DaemonHandlers | null = null;
  const performed: Action[] = [];
  const saved: SettingsPatch[] = [];
  let failWith: DaemonError | null = null;
  let cleared = 0;
  const forgotten: number[] = [];
  const storageView: StorageView = {
    drives: [],
    models: [],
    removed: [],
    pullable: ["ollama"],
    recoverable: ["ollama"],
  };
  let usageCleared = 0;
  const client: DaemonClient = {
    connect(h) {
      handlers = h;
      return () => (handlers = null);
    },
    async perform(a) {
      performed.push(a);
      if (failWith) throw failWith;
    },
    async clearActivity() {
      cleared++;
      if (failWith) throw failWith;
    },
    async storage() {
      return storageView;
    },
    async forgetRemoved(id) {
      forgotten.push(id);
    },
    async clearUsage() {
      usageCleared++;
      if (failWith) throw failWith;
    },
    async refreshServers() {},
    async addServer(url) {
      if (url.startsWith("ftp")) {
        throw new DaemonError(
          "bad_request",
          "Endereço inválido. Use algo como http://192.168.0.50:11434",
        );
      }
    },
    async removeServer() {},
    async saveSettings(patch) {
      saved.push(patch);
    },
    // Teste de modelo has its own tests (model-test.test.tsx).
    async *testModel() {},
    async *testServer() {},
  };
  return {
    client,
    performed,
    saved,
    failNext: (e: DaemonError) => (failWith = e),
    get cleared() {
      return cleared;
    },
    forgotten,
    get usageCleared() {
      return usageCleared;
    },
    get handlers() {
      return handlers!;
    },
  };
}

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

const snapshot = (r: RuntimeView): Snapshot => ({
  runtimes: [r],
  system: { totalRamBytes: 1, freeRamBytes: 1 },
  updatedAt: "now",
});

const notice = (id: string): Notice => ({
  id,
  level: "error",
  runtimeId: "ollama",
  message: `n${id}`,
  at: "now",
});

describe("useDashboard", () => {
  it("follows snapshots, connection and notices from the Daemon stream", () => {
    const f = fakeClient();
    const { result } = renderHook(() => useDashboard(f.client));
    expect(result.current.snapshot).toBeNull();
    act(() => {
      f.handlers.onConnectionChange(true);
      f.handlers.onSnapshot(snapshot(runtime()));
      f.handlers.onNotice(notice("1"));
      f.handlers.onNotice(notice("2"));
    });
    expect(result.current.connected).toBe(true);
    expect(result.current.snapshot?.runtimes[0]!.state).toBe("running");
    expect(result.current.notices.map((n) => n.id)).toEqual(["2", "1"]);
    act(() => result.current.dismissNotice("2"));
    expect(result.current.notices.map((n) => n.id)).toEqual(["1"]);
  });

  it("sends actions; refusals become local notices, failed actions don't duplicate the Daemon's notice", async () => {
    const f = fakeClient();
    const { result } = renderHook(() => useDashboard(f.client));
    await act(() => result.current.perform({ kind: "start", runtimeId: "ollama" }));
    expect(f.performed).toEqual([{ kind: "start", runtimeId: "ollama" }]);
    expect(result.current.notices).toEqual([]);

    f.failNext(new DaemonError("conflict", "Ollama já está executando outra ação"));
    await act(() => result.current.perform({ kind: "stop", runtimeId: "ollama" }));
    expect(result.current.notices[0]!.message).toContain("outra ação");

    f.failNext(new DaemonError("action_failed", "x"));
    await act(() => result.current.perform({ kind: "stop", runtimeId: "ollama" }));
    expect(result.current.notices).toHaveLength(1);
  });
});

describe("presentation rules", () => {
  it("runtime buttons follow state and pending actions", () => {
    expect(runtimeControls(runtime({ state: "stopped" }))).toMatchObject({
      canStart: true,
      canStop: false,
    });
    expect(runtimeControls(runtime({ state: "error" }))).toMatchObject({ canStart: true });
    expect(runtimeControls(runtime())).toMatchObject({ canStart: false, canStop: true });
    expect(runtimeControls(runtime({ pendingAction: { kind: "start" } }))).toMatchObject({
      canStart: false,
      canStop: false,
      busy: true,
    });
  });

  it("model buttons: load only when running and idle; pending shows on that model", () => {
    const r = runtime();
    const m = r.models[0]!;
    expect(modelControls(r, m)).toMatchObject({ canLoad: true, canUnload: false, pending: null });
    expect(modelControls(runtime({ state: "stopped" }), m).canLoad).toBe(false);
    const loading = runtime({ pendingAction: { kind: "load", modelId: "qwen3:8b" } });
    expect(modelControls(loading, m)).toMatchObject({ canLoad: false, pending: "loading" });
    const loaded = {
      ...m,
      loaded: { totalBytes: 5e9, vramBytes: 5e9, ramBytes: 0, expiresAt: null },
    };
    expect(modelControls(r, loaded)).toMatchObject({ loaded: true, canUnload: true });
    expect(memoryLabel(loaded)).toBe("4,7 GB VRAM · 0 B RAM");
    expect(memoryLabel({ ...m, loaded: { ...loaded.loaded, contextLength: 40960 } })).toBe(
      "4,7 GB VRAM · 0 B RAM · contexto 40.960",
    );
    expect(
      memoryLabel({
        ...m,
        loaded: { ...loaded.loaded, vramBytes: null, totalBytes: null, contextLength: 2048 },
      }),
    ).toBe("memória não informada · contexto 2.048");
  });

  it("formats bytes", () => {
    expect(formatBytes(null)).toBe("—");
    expect(formatBytes(274302450)).toBe("262 MB");
    expect(formatBytes(5225388164)).toBe("4,9 GB");
    // Brazilian format everywhere: decimal comma, thousands dot.
    expect(fmtNum(164716)).toBe("164.716");
    expect(fmtNum(3.6, 2)).toBe("3,60");
    expect(formatBytes(1.5 * 1024 ** 4)).toBe("1,5 TB");
  });
});

describe("session events", () => {
  it("useDashboard shows the daemon's saved activity as sent (newest first)", () => {
    const f = fakeClient();
    const { result } = renderHook(() => useDashboard(f.client));
    const ev = (id: number, text: string) => ({
      id,
      at: "2026-01-01T10:00:00.000Z",
      kind: "running" as const,
      runtimeId: "ollama",
      text,
    });
    act(() => f.handlers.onActivity?.([ev(2, "Ollama ligado"), ev(1, "Ollama ligando")]));
    expect(result.current.events.map((e) => e.text)).toEqual(["Ollama ligado", "Ollama ligando"]);
    act(() => f.handlers.onActivity?.([]));
    expect(result.current.events).toEqual([]);
  });

  it("gaugeFraction is the share of RAM held by the runtime's models", () => {
    const r = runtime({
      models: [
        {
          ...runtime().models[0]!,
          loaded: { totalBytes: 4e9, vramBytes: 4e9, ramBytes: 0, expiresAt: null },
        },
      ],
    });
    expect(loadedBytes(r)).toBe(4e9);
    expect(gaugeFraction(r, 16e9)).toBe(0.25);
    expect(gaugeFraction(r, 0)).toBe(0);
  });
});

describe("Desempenho (Task Manager view)", () => {
  const sample = (sec: number, cpu: number, ollamaCpu: number): Metrics => ({
    at: new Date(Date.UTC(2026, 0, 1, 0, 0, sec)).toISOString(),
    cpu: { percent: cpu, cores: 12, physicalCores: 6, name: "Ryzen", speedGhz: 3.5, baseGhz: 3.6 },
    system: { processes: 300, threads: 5000, handles: 170000, uptimeSeconds: 90061 },
    ram: {
      totalBytes: 16e9,
      usedBytes: 4e9,
      committedBytes: 8e9,
      commitLimitBytes: 20e9,
      cachedBytes: 2e9,
    },
    disk: { percent: 3, readBytesPerSec: 1000, writeBytesPerSec: 0 },
    network: { sendBytesPerSec: 1000, receiveBytesPerSec: 50_000 },
    gpu: {
      name: "GPU X",
      percent: 7,
      vramTotalBytes: 8e9,
      vramUsedBytes: 2e9,
      sharedUsedBytes: 1e8,
    },
    runtimes: [
      {
        runtimeId: "ollama",
        processes: 2,
        cpuPercent: ollamaCpu,
        memoryBytes: 1e9,
        gpuPercent: 40,
        vramBytes: 5e9,
      },
    ],
  });

  it("formats like Task Manager", () => {
    expect(formatUptime(90061)).toBe("1:01:01:01");
    expect(formatRate(50_000)).toBe("400 Kbps");
    expect(formatRate(1000)).toBe("8,0 Kbps");
    expect(niceMax(420_000, 1e5)).toBe(500_000);
    expect(niceMax(10, 1e5)).toBe(1e5);
  });

  it("lists machine resources then each installed runtime, graphs over the last 60 s", () => {
    const metrics = [sample(0, 50, 1), sample(70, 10, 2), sample(100, 30, 5)];
    const rs = perfResources(metrics, [
      runtime(),
      runtime({ id: "lmstudio", state: "not_installed" }),
    ]);
    expect(rs.map((r) => r.key)).toEqual([
      "cpu",
      "ram",
      "disk",
      "net",
      "gpu",
      "agent:all",
      "agent:ollama",
    ]);
    const cpu = rs[0]!;
    expect(cpu.graph.series[0]!.points.map((p) => p.v)).toEqual([10, 30]); // sample at 0 s is out of the window
    expect(cpu.stats.find((s) => s.label === "Tempo ativo")!.value).toBe("1:01:01:01");
    expect(rs[1]!.bar!.parts.map((p) => [p.label, p.value])).toEqual([
      ["Em uso", 4e9],
      ["Em cache", 2e9],
      ["Livre", 10e9],
    ]);
    expect(rs[3]!.graph.maxLabel).toBe("500 Kbps");
    const agent = rs[6]!;
    // "Toda a IA" sums every runtime, against the whole machine.
    expect(rs[5]).toMatchObject({ name: "Toda a IA", group: "agent", device: "1 servidor ligado" });
    expect(agent).toMatchObject({ group: "agent", name: "Ollama", summary: "5,0%  5,6 GB" });
    expect(agent.stats.find((s) => s.label === "VRAM")!.value).toBe("4,7 GB");
    expect(perfResources([], [])).toEqual([]);
  });

  it("unified memory: Runtimes are measured by the RAM they hold, with no VRAM or 0% GPU (ADR-0020)", () => {
    const s = sample(100, 30, 5);
    const mac: Metrics = {
      ...s,
      gpu: { ...s.gpu, sharedUsedBytes: null, unifiedMemory: true },
      runtimes: [{ ...s.runtimes[0]!, gpuPercent: null, vramBytes: null }],
    };
    const rs = perfResources([mac], [runtime()]);
    const by = (key: string) => rs.find((r) => r.key === key)!;
    expect(by("gpu").readout.caption).toBe("utilização · memória 1,9 GB de 7,5 GB");
    expect(by("agent:all").readout).toEqual({
      value: "954 MB",
      caption: "da memória · GPU da máquina toda 7%",
    });
    expect(by("agent:ollama").extra).toMatchObject({ title: "Memória unificada", max: 16e9 });
    const labels = rs.flatMap((r) => r.stats.map((x) => x.label));
    expect(labels.filter((l) => /VRAM|dedicada|compartilhada/.test(l))).toEqual([]);
  });

  it("useDashboard keeps the metrics history in order", () => {
    const f = fakeClient();
    const { result } = renderHook(() => useDashboard(f.client));
    act(() => {
      f.handlers.onMetrics?.(sample(1, 1, 0));
      f.handlers.onMetrics?.(sample(2, 2, 0));
    });
    expect(result.current.metrics.map((m) => m.cpu.percent)).toEqual([1, 2]);
  });
});

describe("Histórico", () => {
  const ev = (
    over: Partial<ActivityEvent> & Pick<ActivityEvent, "id" | "at" | "kind">,
  ): ActivityEvent => ({
    runtimeId: "ollama",
    text: "x",
    ...over,
  });
  const model = {
    family: "qwen3",
    parameterSize: "8.2B",
    quantization: "Q4_K_M",
    kind: "chat" as const,
  };

  it("formats durations and event details", () => {
    expect(formatDuration(8_000)).toBe("8 s");
    expect(formatDuration(12 * 60_000)).toBe("12 min");
    expect(formatDuration(65 * 60_000)).toBe("1 h 05 min");
    expect(formatDuration(27 * 3_600_000)).toBe("1 d 3 h");
    expect(
      eventDetails(
        ev({
          id: 1,
          at: "x",
          kind: "unloaded",
          modelId: "m",
          model,
          durationMs: 600_000,
          activeMs: 90_000,
        }),
      ),
    ).toEqual(["8.2B · Q4_K_M · Chat", "ficou 10 min na memória", "em uso 1 min"]);
    expect(eventDetails(ev({ id: 1, at: "x", kind: "loaded", model, durationMs: 8000 }))).toEqual([
      "8.2B · Q4_K_M · Chat",
      "carregou em 8 s",
    ]);
  });

  it("modelUsage sums sessions per model and counts the open one", () => {
    const t0 = Date.parse("2026-01-01T10:00:00Z");
    const iso = (min: number) => new Date(t0 + min * 60_000).toISOString();
    // newest first, as the daemon sends them
    const events = [
      ev({ id: 4, at: iso(30), kind: "loaded", modelId: "qwen3:8b", model, bytes: 5.6e9 }),
      ev({
        id: 3,
        at: iso(20),
        kind: "unloaded",
        modelId: "qwen3:8b",
        durationMs: 10 * 60_000,
        activeMs: 120_000,
      }),
      ev({ id: 2, at: iso(10), kind: "loaded", modelId: "qwen3:8b", model, bytes: 5.6e9 }),
      ev({ id: 1, at: iso(0), kind: "running" }),
    ];
    const loadedNow = runtime({
      models: [
        {
          ...runtime().models[0]!,
          loaded: { totalBytes: 5.6e9, vramBytes: null, ramBytes: null, expiresAt: null },
        },
      ],
    });
    const [row] = modelUsage(events, [loadedNow], t0 + 35 * 60_000);
    expect(row).toMatchObject({
      modelId: "qwen3:8b",
      runtimeName: "Ollama",
      loads: 2,
      inMemoryMs: 15 * 60_000,
      activeMs: 120_000,
      loadedSince: iso(30),
      spec: "8.2B · Q4_K_M · Chat",
    });
    // Not loaded any more (e.g. the daemon missed the unload): the open session isn't counted.
    expect(modelUsage(events, [runtime()], t0 + 35 * 60_000)[0]).toMatchObject({
      inMemoryMs: 10 * 60_000,
      loadedSince: null,
    });
  });

  it("groups the timeline by day", () => {
    const now = Date.parse("2026-01-02T12:00:00");
    const days = groupByDay(
      [
        ev({ id: 3, at: new Date("2026-01-02T09:00:00").toISOString(), kind: "running" }),
        ev({ id: 2, at: new Date("2026-01-01T20:00:00").toISOString(), kind: "stopped" }),
        ev({ id: 1, at: new Date("2025-12-28T20:00:00").toISOString(), kind: "running" }),
      ],
      now,
    );
    expect(
      days.map((d) => [
        d.label.startsWith("Hoje") || d.label.startsWith("Ontem") ? d.label : "older",
        d.events.length,
      ]),
    ).toEqual([
      ["Hoje", 1],
      ["Ontem", 1],
      ["older", 1],
    ]);
  });

  it("keeps only the newest Armazenamento read when two overlap", async () => {
    const f = fakeClient();
    const answers: ((v: StorageView) => void)[] = [];
    f.client.storage = () => new Promise((r) => answers.push(r));
    const { result } = renderHook(() => useDashboard(f.client));
    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = result.current.refreshStorage();
      second = result.current.refreshStorage();
    });
    const view = (pullable: string[]) => ({
      drives: [],
      models: [],
      removed: [],
      pullable,
      recoverable: [],
    });
    await act(async () => {
      answers.at(-1)!(view(["new"]));
      await second;
      answers.at(-2)!(view(["old"]));
      await first;
    });
    expect(result.current.storage?.pullable).toEqual(["new"]);
  });

  it("reads Armazenamento on connect and again after forgetting a Removidos entry", async () => {
    const f = fakeClient();
    const { result } = renderHook(() => useDashboard(f.client));
    await act(() => result.current.refreshStorage());
    expect(result.current.storage?.pullable).toEqual(["ollama"]);
    await act(() => result.current.forgetRemoved(4));
    expect(f.forgotten).toEqual([4]);
  });

  it("clearActivity asks the daemon; failures become a notice", async () => {
    const f = fakeClient();
    const { result } = renderHook(() => useDashboard(f.client));
    await act(() => result.current.clearActivity());
    expect(f.cleared).toBe(1);
    f.failNext(new DaemonError("network", "Sem conexão com o daemon."));
    await act(() => result.current.clearActivity());
    expect(result.current.notices[0]!.message).toMatch(/limpar o histórico/);
  });

  it("clearUsage asks the daemon; failures become a notice", async () => {
    const f = fakeClient();
    const { result } = renderHook(() => useDashboard(f.client));
    await act(() => result.current.clearUsage());
    expect(f.usageCleared).toBe(1);
    f.failNext(new DaemonError("network", "Sem conexão com o daemon."));
    await act(() => result.current.clearUsage());
    expect(result.current.notices[0]!.message).toMatch(/limpar o uso de tokens/);
  });
});

describe("Servidores (hook and rules)", () => {
  it("limitAndReload: saves Ollama's limit, restarts it, then loads (ADR-0017)", async () => {
    const f = fakeClient();
    const { result } = renderHook(() => useDashboard(f.client));
    expect(await result.current.limitAndReload("ollama", 32768, "qwen3:30b")).toBeNull();
    expect(f.saved).toEqual([{ context: { ollama: 32768 } }]);
    expect(f.performed).toEqual([
      { kind: "stop", runtimeId: "ollama" },
      { kind: "start", runtimeId: "ollama" },
      { kind: "load", runtimeId: "ollama", modelId: "qwen3:30b" },
    ]);
    f.failNext(new DaemonError("conflict", "Ollama está ocupado."));
    expect(await result.current.limitAndReload("ollama", 8192, "qwen3:30b")).toBe(
      "Ollama está ocupado.",
    );
  });

  it("limitAndReload: LM Studio saves its limit and loads, nothing switched off", async () => {
    const f = fakeClient();
    const { result } = renderHook(() => useDashboard(f.client));
    expect(await result.current.limitAndReload("lmstudio", 16384, "qwen/qwen3-30b")).toBeNull();
    expect(f.saved).toEqual([{ context: { lmstudio: 16384 } }]);
    expect(f.performed).toEqual([
      { kind: "load", runtimeId: "lmstudio", modelId: "qwen/qwen3-30b" },
    ]);
  });

  it("addServer returns the Daemon's message for an invalid address, null when added", async () => {
    const f = fakeClient();
    const { result } = renderHook(() => useDashboard(f.client));
    expect(await result.current.addServer("http://192.168.0.50:11434")).toBeNull();
    expect(await result.current.addServer("ftp://x")).toMatch(/Endereço inválido/);
    act(() =>
      f.handlers.onServers?.([
        {
          url: "http://127.0.0.1:11434",
          name: "Ollama",
          source: "known",
          runtimeId: "ollama",
          online: true,
          apis: ["ollama", "openai"],
          version: "0.32.15",
          models: ["qwen3:8b"],
          checkedAt: "x",
        },
      ]),
    );
    expect(result.current.servers.map((s) => s.name)).toEqual(["Ollama"]);
  });

  it("endpoints, labels and order", () => {
    const base = {
      source: "known" as const,
      runtimeId: null,
      version: null,
      models: [],
      checkedAt: "x",
    };
    const ollama = {
      ...base,
      url: "http://127.0.0.1:11434",
      name: "Ollama",
      runtimeId: "ollama",
      online: true,
      apis: ["ollama" as const, "openai" as const],
    };
    const remote = {
      ...base,
      url: "http://192.168.0.50:8000",
      name: "192.168.0.50:8000",
      source: "manual" as const,
      online: false,
      apis: [],
    };
    const vllm = {
      ...base,
      url: "http://127.0.0.1:8000",
      name: "vLLM",
      online: true,
      apis: ["openai" as const],
    };
    expect(endpointsOf(ollama)).toEqual([
      { label: "Compatível com OpenAI", value: "http://127.0.0.1:11434/v1" },
      { label: "API do Ollama", value: "http://127.0.0.1:11434" },
    ]);
    expect([sourceLabel(ollama), sourceLabel(remote), sourceLabel(vllm)]).toEqual([
      "controlado pelo Reator",
      "adicionado por você",
      "descoberto",
    ]);
    expect(sortServers([remote, vllm, ollama]).map((s) => s.name)).toEqual([
      "Ollama",
      "vLLM",
      "192.168.0.50:8000",
    ]);
    expect([isLocalAddress(ollama.url), isLocalAddress(remote.url)]).toEqual([true, false]);
  });
});

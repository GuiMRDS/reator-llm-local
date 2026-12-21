import {
  APP_ID,
  type ActivityEvent,
  type LocalServer,
  type Metrics,
  type Snapshot,
  type UsageDay,
} from "@reator-llm-local/shared";
import {
  MCP_BENCHMARKS_DEFAULT_LIMIT,
  type McpBenchmark,
  type McpBenchmarksOutput,
  type McpCandidate,
  type McpEndpoints,
  type McpListModelsOutput,
  type McpListServersOutput,
  type McpRecommendOutput,
  type McpResourcesOutput,
  type McpStatusOutput,
  type McpTokenUsageOutput,
} from "@reator-llm-local/shared/mcp";

/**
 * What the MCP tools may see (ADR-0011). Only getters: the tools can't reach the
 * Supervisor or the ServerDirectory, so starting, loading or testing doesn't type-check.
 */
export interface ReatorReadView {
  readonly version: string;
  snapshot(): Snapshot;
  metrics(): Metrics | null;
  activity(): ActivityEvent[];
  servers(): LocalServer[];
  /** Gateway totals per local day, agent and model (ADR-0013). */
  usage(): UsageDay[];
}

const DAY_MS = 24 * 60 * 60_000;
const ymd = (ms: number) => {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** Tokens agents spent through the Gateway, by agent and by model, most first. */
export function getTokenUsage(
  view: ReatorReadView,
  input: { period?: "today" | "7d" | "30d" | "90d" },
  now = Date.now(),
): McpTokenUsageOutput {
  const period = input.period ?? "7d";
  const span = { today: 1, "7d": 7, "30d": 30, "90d": 90 }[period];
  const from = ymd(now - (span - 1) * DAY_MS);
  const days = view.usage().filter((d) => d.day >= from);
  const zero = () => ({ requests: 0, inputTokens: 0, outputTokens: 0 });
  const add = (t: ReturnType<typeof zero>, d: UsageDay) => {
    t.requests += d.requests;
    t.inputTokens += d.inputTokens;
    t.outputTokens += d.outputTokens;
  };
  const total = zero();
  const agents = new Map<string, ReturnType<typeof zero> & { agent: string }>();
  const models = new Map<
    string,
    ReturnType<typeof zero> & { runtimeId: string; modelId: string }
  >();
  for (const d of days) {
    add(total, d);
    const a = agents.get(d.agent) ?? { agent: d.agent, ...zero() };
    add(a, d);
    agents.set(d.agent, a);
    const k = `${d.runtimeId}|${d.modelId}`;
    const m = models.get(k) ?? { runtimeId: d.runtimeId, modelId: d.modelId, ...zero() };
    add(m, d);
    models.set(k, m);
  }
  const most = (a: { inputTokens: number; outputTokens: number }, b: typeof a) =>
    b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens);
  return {
    period,
    from,
    total,
    byAgent: [...agents.values()].sort(most),
    byModel: [...models.values()].sort(most),
    note:
      days.length === 0
        ? "No requests through the Reator's Gateway in this period. Agents are only counted when they call local models through http://127.0.0.1:4317/gateway/<runtime>."
        : null,
  };
}

/** The addresses to call a server's APIs. */
export function endpointsOf(server: LocalServer | undefined): McpEndpoints {
  return {
    ollama: server?.apis.includes("ollama") ? server.url : null,
    openai: server?.apis.includes("openai") ? `${server.url}/v1` : null,
  };
}

/** A Runtime's own server in the Servidores list, when it answers. */
const serverOfRuntime = (view: ReatorReadView, runtimeId: string) =>
  view.servers().find((s) => s.runtimeId === runtimeId && s.online);

export function getStatus(view: ReatorReadView): McpStatusOutput {
  const snap = view.snapshot();
  const runtimes = snap.runtimes.map((r) => ({
    id: r.id,
    name: r.displayName,
    installed: r.state !== "not_installed",
    state: r.state,
    running: r.state === "running",
    version: view.servers().find((s) => s.runtimeId === r.id)?.version ?? null,
    externallyStarted: r.externallyStarted,
    error: r.error,
    pendingAction: r.pendingAction
      ? { kind: r.pendingAction.kind, modelId: r.pendingAction.modelId ?? null }
      : null,
    modelCount: r.models.length,
    loadedCount: r.models.filter((m) => m.loaded).length,
  }));
  return {
    daemon: { app: APP_ID, version: view.version, updatedAt: snap.updatedAt },
    runtimes,
    busy: runtimes.some((r) => r.pendingAction !== null),
  };
}

export function listModels(
  view: ReatorReadView,
  input: { runtimeId?: string | undefined; loadedOnly?: boolean | undefined } = {},
): McpListModelsOutput {
  const models = view
    .snapshot()
    .runtimes.filter((r) => !input.runtimeId || r.id === input.runtimeId)
    .flatMap((r) =>
      r.models
        .filter((m) => !input.loadedOnly || m.loaded)
        .map((m) => ({
          runtimeId: r.id,
          runtimeName: r.displayName,
          runtimeRunning: r.state === "running",
          modelId: m.id,
          kind: m.kind,
          sizeBytes: m.sizeBytes,
          family: m.family,
          parameterSize: m.parameterSize,
          quantization: m.quantization,
          loaded: m.loaded !== null,
          memory: m.loaded
            ? {
                totalBytes: m.loaded.totalBytes,
                ramBytes: m.loaded.ramBytes,
                vramBytes: m.loaded.vramBytes,
                expiresAt: m.loaded.expiresAt,
              }
            : null,
        })),
    );
  return { models };
}

/** Sum of nullable numbers: null only when every value is null. */
const sumKnown = (values: (number | null)[]) =>
  values.some((v) => v !== null) ? values.reduce<number>((a, v) => a + (v ?? 0), 0) : null;

export function getResources(view: ReatorReadView): McpResourcesOutput {
  const m = view.metrics();
  if (!m) {
    return {
      available: false,
      sampledAt: null,
      cpu: null,
      ram: null,
      gpu: null,
      vram: null,
      localAi: null,
    };
  }
  const vramTotal = m.gpu.vramTotalBytes;
  const vramUsed = m.gpu.vramUsedBytes;
  const vramFree =
    vramTotal !== null && vramUsed !== null ? Math.max(0, vramTotal - vramUsed) : null;
  const ramFree = Math.max(0, m.ram.totalBytes - m.ram.usedBytes);
  const unified = m.gpu.unifiedMemory ?? false;
  const gpuSum = sumKnown(m.runtimes.map((u) => u.gpuPercent));
  return {
    available: true,
    sampledAt: m.at,
    cpu: { percent: m.cpu.percent, cores: m.cpu.cores, name: m.cpu.name },
    ram: {
      totalBytes: m.ram.totalBytes,
      usedBytes: m.ram.usedBytes,
      freeBytes: ramFree,
    },
    gpu: { name: m.gpu.name, percent: m.gpu.percent, unifiedMemory: unified },
    vram: {
      totalBytes: vramTotal,
      usedBytes: vramUsed,
      // On unified memory the GPU can't take more than the RAM has free.
      freeBytes: vramFree === null ? null : unified ? Math.min(vramFree, ramFree) : vramFree,
    },
    localAi: {
      cpuPercent: Math.min(
        100,
        m.runtimes.reduce((a, u) => a + u.cpuPercent, 0),
      ),
      memoryBytes: m.runtimes.reduce((a, u) => a + u.memoryBytes, 0),
      gpuPercent: gpuSum === null ? null : Math.min(100, gpuSum),
      vramBytes: sumKnown(m.runtimes.map((u) => u.vramBytes)),
      runtimes: m.runtimes,
    },
  };
}

export function listServers(view: ReatorReadView): McpListServersOutput {
  return {
    servers: view.servers().map((s) => ({
      name: s.name,
      url: s.url,
      source: s.source,
      runtimeId: s.runtimeId,
      online: s.online,
      version: s.version,
      models: s.models,
      checkedAt: s.checkedAt,
      endpoints: endpointsOf(s),
    })),
  };
}

type Tested = ActivityEvent & { kind: "tested"; modelId: string; test: object };
const isTest = (e: ActivityEvent): e is Tested => e.kind === "tested" && !!e.modelId && !!e.test;
const testKey = (e: ActivityEvent) => `${e.runtimeId ?? e.server?.url ?? ""}\n${e.modelId}`;
const newestFirst = (a: ActivityEvent, b: ActivityEvent) => Date.parse(b.at) - Date.parse(a.at);

const benchmarkOf = (e: Tested): McpBenchmark => {
  const t = e.test;
  return {
    at: e.at,
    outcome: t.outcome,
    reason: t.reason,
    tokensPerSecond: t.tokensPerSecond,
    estimated: t.estimated,
    firstTokenMs: t.firstTokenMs,
    totalMs: t.totalMs,
    tokens: t.tokens,
    dimensions: t.dimensions,
  };
};

const NO_TESTS =
  "Run a Teste de modelo in the Reator (Controle tab, 'Testar' on a loaded model) to measure it. " +
  "Results come from the Reator's Histórico, so clearing it also clears them.";

export function getModelBenchmarks(
  view: ReatorReadView,
  input: {
    runtimeId?: string | undefined;
    modelId?: string | undefined;
    limit?: number | undefined;
  } = {},
): McpBenchmarksOutput {
  const limit = input.limit ?? MCP_BENCHMARKS_DEFAULT_LIMIT;
  const groups = new Map<string, Tested[]>();
  for (const e of [...view.activity()].sort(newestFirst)) {
    if (!isTest(e)) continue;
    if (input.runtimeId && e.runtimeId !== input.runtimeId) continue;
    if (input.modelId && e.modelId !== input.modelId) continue;
    const list = groups.get(testKey(e)) ?? [];
    list.push(e);
    groups.set(testKey(e), list);
  }
  const models = [...groups.values()].map((tests) => {
    const first = tests[0]!;
    return {
      runtimeId: first.runtimeId,
      server: first.server ?? null,
      modelId: first.modelId,
      testKind: first.test.testKind,
      tests: tests.slice(0, limit).map(benchmarkOf),
    };
  });
  const filtered = input.runtimeId || input.modelId ? " matching the filter" : "";
  return {
    models,
    note: models.length ? null : `No model test in the Histórico${filtered}. ${NO_TESTS}`,
  };
}

/** The latest test of a Runtime's model, if any. */
const latestTest = (view: ReatorReadView, runtimeId: string, modelId: string) =>
  [...view.activity()]
    .sort(newestFirst)
    .find((e): e is Tested => isTest(e) && e.runtimeId === runtimeId && e.modelId === modelId);

/** "a chat model", "an embedding model". */
const aKind = (kind: string) => `${/^[aeiou]/.test(kind) ? "an" : "a"} ${kind} model`;

const fmt = (n: number) => (Math.round(n * 10) / 10).toString();

export function recommendModel(
  view: ReatorReadView,
  input: { kind: "chat" | "embedding"; minTokensPerSecond?: number | undefined },
): McpRecommendOutput {
  const snap = view.snapshot();
  const min = input.kind === "chat" ? input.minTokensPerSecond : undefined;
  const loaded = snap.runtimes.flatMap((r) =>
    r.state === "running" ? r.models.filter((m) => m.loaded).map((m) => ({ r, m })) : [],
  );

  type Ranked = McpCandidate & { score: number };
  const candidates: Ranked[] = [];
  for (const { r, m } of loaded) {
    const last = latestTest(view, r.id, m.id);
    const t = last?.test;
    // A model of unknown kind counts as what its last test showed it to be.
    const kind = m.kind === "unknown" ? (t?.testKind ?? "unknown") : m.kind;
    const base = {
      runtimeId: r.id,
      modelId: m.id,
      tokensPerSecond: t?.outcome === "ok" ? t.tokensPerSecond : null,
      totalMs: t?.outcome === "ok" ? t.totalMs : null,
      testedAt: last?.at ?? null,
    };
    const reject = (reason: string) =>
      candidates.push({ ...base, eligible: false, reason, score: -Infinity });
    if (kind !== input.kind) {
      reject(kind === "unknown" ? "Model kind unknown." : `It is ${aKind(kind)}.`);
      continue;
    }
    if (r.pendingAction?.kind === "unload" && r.pendingAction.modelId === m.id) {
      reject("It is being unloaded.");
      continue;
    }
    if (t?.outcome === "failed") {
      reject(`Its latest test failed: ${(t.reason ?? "no reason given").replace(/\.$/, "")}.`);
      continue;
    }
    if (!t) {
      if (min !== undefined) {
        reject(`Not tested yet, so its speed is unknown (minimum ${fmt(min)} tokens/s).`);
        continue;
      }
      candidates.push({ ...base, eligible: true, reason: "Loaded, not tested yet.", score: 0 });
      continue;
    }
    if (input.kind === "embedding") {
      candidates.push({
        ...base,
        eligible: true,
        reason: `Latest test took ${t.totalMs} ms.`,
        score: 1 / (1 + t.totalMs),
      });
      continue;
    }
    const tps = t.tokensPerSecond;
    if (min !== undefined && (tps === null || tps < min)) {
      reject(
        tps === null
          ? "Its latest test reported no speed."
          : `${fmt(tps)} tokens/s in its latest test, below the minimum of ${fmt(min)}.`,
      );
      continue;
    }
    candidates.push({
      ...base,
      eligible: true,
      reason:
        tps === null
          ? "Answered its latest test (speed not reported)."
          : `${fmt(tps)} tokens/s in its latest test${t.estimated ? " (estimated)" : ""}.`,
      score: tps === null ? 0.5 : 1 + tps,
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  const output = candidates.map(({ score: _score, ...c }) => c);
  const best = candidates.find((c) => c.eligible);
  if (best) {
    const r = snap.runtimes.find((x) => x.id === best.runtimeId)!;
    return {
      recommended: {
        runtimeId: r.id,
        runtimeName: r.displayName,
        modelId: best.modelId,
        tokensPerSecond: best.tokensPerSecond,
        totalMs: best.totalMs,
        testedAt: best.testedAt,
        endpoints: endpointsOf(serverOfRuntime(view, r.id)),
      },
      reason:
        best.testedAt === null
          ? `${best.modelId} on ${r.displayName} is loaded and is ${aKind(input.kind)}; ` +
            "no loaded model has been tested yet, so speed was not compared."
          : `${best.modelId} on ${r.displayName}: ${best.reason}`,
      candidates: output,
    };
  }
  const running = snap.runtimes.filter((r) => r.state === "running");
  const reason =
    running.length === 0
      ? "No Runtime is running, so no model is loaded. The user can start one and load a model in the Reator; this server never does."
      : loaded.length === 0
        ? "No model is loaded. The user can load one in the Reator (Controle tab); this server never loads models."
        : output.every((c) => c.reason.startsWith("It is a") || c.reason === "Model kind unknown.")
          ? `No loaded model is ${aKind(input.kind)}. The user can load one in the Reator; this server never loads models.`
          : `No loaded ${input.kind} model qualifies; see each candidate's reason.`;
  return { recommended: null, reason, candidates: output };
}

/** One line an agent can read before the JSON. */
export const summaries = {
  get_status: (o: McpStatusOutput) =>
    `${o.runtimes.filter((r) => r.running).length} of ${o.runtimes.length} Runtimes running` +
    (o.busy ? "; an action or test is in progress." : "."),
  list_models: (o: McpListModelsOutput) =>
    `${o.models.length} models, ${o.models.filter((m) => m.loaded).length} loaded.`,
  get_resources: (o: McpResourcesOutput) =>
    o.available
      ? `Sample at ${o.sampledAt}: CPU ${o.cpu?.percent ?? "?"}%, GPU ${o.gpu?.percent ?? "?"}%.`
      : "No metrics sample yet: the Daemon has just started. Try again in a few seconds.",
  list_servers: (o: McpListServersOutput) =>
    `${o.servers.filter((s) => s.online).length} of ${o.servers.length} servers answering.`,
  get_model_benchmarks: (o: McpBenchmarksOutput) =>
    o.note ??
    `Benchmarks for ${o.models.length} model${o.models.length === 1 ? "" : "s"}, newest first.`,
  recommend_model: (o: McpRecommendOutput) => o.reason,
  get_token_usage: (o: McpTokenUsageOutput) =>
    o.note ??
    `${o.total.requests} requests since ${o.from}: ${o.total.inputTokens} tokens in, ${o.total.outputTokens} out.`,
};

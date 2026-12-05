import {
  createActivityLog,
  createSupervisor,
  type ActivityLog,
  type RuntimeSupervisor,
} from "@reator-llm-local/core";
import { FakeProvider, fakeModel } from "@reator-llm-local/core/testing";
import type { LocalServer, Metrics, ModelTestResult, UsageDay } from "@reator-llm-local/shared";
import type { ReatorReadView } from "../src/mcp/tools.ts";

export const GB = 1024 ** 3;

export const testResult = (over: Partial<ModelTestResult> = {}): ModelTestResult => ({
  testKind: "chat",
  outcome: "ok",
  reason: null,
  firstTokenMs: 300,
  tokensPerSecond: 40,
  tokens: 2,
  totalMs: 1500,
  estimated: false,
  dimensions: null,
  reasoningOnly: false,
  mayLoad: false,
  ...over,
});

export const sample = (over: Partial<Metrics> = {}): Metrics => ({
  at: "2026-12-05T10:00:00.000Z",
  cpu: { percent: 30, cores: 16, physicalCores: 8, name: "CPU", speedGhz: 4, baseGhz: 3 },
  system: { processes: 300, threads: 4000, handles: 1, uptimeSeconds: 10 },
  ram: {
    totalBytes: 32 * GB,
    usedBytes: 20 * GB,
    committedBytes: null,
    commitLimitBytes: null,
    cachedBytes: null,
  },
  disk: { percent: 1, readBytesPerSec: 0, writeBytesPerSec: 0 },
  network: { sendBytesPerSec: 0, receiveBytesPerSec: 0 },
  gpu: {
    name: "RTX",
    percent: 60,
    vramTotalBytes: 12 * GB,
    vramUsedBytes: 8 * GB,
    sharedUsedBytes: 0,
  },
  runtimes: [
    {
      runtimeId: "ollama",
      processes: 2,
      cpuPercent: 10,
      memoryBytes: 1 * GB,
      gpuPercent: 55,
      vramBytes: 6 * GB,
    },
    {
      runtimeId: "lmstudio",
      processes: 0,
      cpuPercent: 0,
      memoryBytes: 0,
      gpuPercent: null,
      vramBytes: null,
    },
  ],
  ...over,
});

export const ollamaServer: LocalServer = {
  url: "http://127.0.0.1:11434",
  name: "Ollama",
  source: "known",
  runtimeId: "ollama",
  online: true,
  apis: ["ollama", "openai"],
  version: "0.13.0",
  models: ["fast:1b", "slow:8b", "embed:small", "idle:3b"],
  checkedAt: "2026-12-05T10:00:00.000Z",
};

export const otherServer: LocalServer = {
  url: "http://192.168.0.50:8080",
  name: "192.168.0.50:8080",
  source: "manual",
  runtimeId: null,
  online: false,
  apis: ["openai"],
  version: null,
  models: [],
  checkedAt: "2026-12-05T10:00:00.000Z",
};

const loadedInfo = (modelId: string, bytes: number) => ({
  modelId,
  totalBytes: bytes,
  vramBytes: bytes,
  ramBytes: 0,
  expiresAt: null,
});

export interface World {
  ollama: FakeProvider;
  lmstudio: FakeProvider;
  supervisor: RuntimeSupervisor;
  activity: ActivityLog;
  metrics: { latest: Metrics | null };
  servers: LocalServer[];
  view: ReatorReadView;
  /** Gateway totals the view returns; tests push into it. */
  usage: UsageDay[];
  dispose(): Promise<void>;
}

/**
 * Ollama running with three models loaded (two chat, one embedding) and one on disk;
 * LM Studio installed and off. The Histórico has tests of the loaded chat models.
 */
export async function makeWorld(): Promise<World> {
  const ollama = new FakeProvider({
    id: "ollama",
    displayName: "Ollama",
    running: true,
    models: [
      fakeModel("fast:1b", { sizeBytes: 1 * GB }),
      fakeModel("slow:8b", { sizeBytes: 5 * GB }),
      fakeModel("embed:small", { kind: "embedding", sizeBytes: 0.3 * GB }),
      fakeModel("idle:3b", { sizeBytes: 2 * GB }),
    ],
  });
  ollama.loaded.set("fast:1b", loadedInfo("fast:1b", 1.2 * GB));
  ollama.loaded.set("slow:8b", loadedInfo("slow:8b", 5.6 * GB));
  ollama.loaded.set("embed:small", loadedInfo("embed:small", 0.4 * GB));
  const lmstudio = new FakeProvider({ id: "lmstudio", displayName: "LM Studio", models: [] });
  const supervisor = createSupervisor({
    providers: [ollama, lmstudio],
    systemMemory: () => ({ totalRamBytes: 32 * GB, freeRamBytes: 12 * GB }),
  });
  await supervisor.start();

  let t = Date.parse("2026-12-05T09:00:00Z");
  const activity = createActivityLog({ now: () => new Date((t += 60_000)) });
  activity.recordTest({
    runtimeId: "ollama",
    modelId: "slow:8b",
    result: testResult({ tokensPerSecond: 12 }),
  });
  activity.recordTest({
    runtimeId: "ollama",
    modelId: "fast:1b",
    result: testResult({ tokensPerSecond: 80 }),
  });
  activity.recordTest({
    runtimeId: "ollama",
    modelId: "slow:8b",
    result: testResult({ tokensPerSecond: 15 }),
  });
  activity.recordTest({
    runtimeId: null,
    server: { url: otherServer.url, name: otherServer.name },
    modelId: "remote-model",
    result: testResult({ tokensPerSecond: 99 }),
  });

  const metrics = { latest: sample() as Metrics | null };
  const servers = [ollamaServer, otherServer];
  const usage: UsageDay[] = [];
  const view: ReatorReadView = {
    version: "9.9.9",
    snapshot: () => supervisor.getSnapshot(),
    metrics: () => metrics.latest,
    activity: () => activity.list(),
    servers: () => servers,
    usage: () => usage,
  };
  return {
    ollama,
    lmstudio,
    supervisor,
    activity,
    metrics,
    servers,
    view,
    usage,
    dispose: () => supervisor.dispose(),
  };
}

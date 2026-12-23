import { z } from "zod";
import { LocalServer, ModelKind, PendingKind, RuntimeState, RuntimeUsage } from "./index.ts";

/**
 * Inputs and outputs of the read-only MCP tools (ADR-0011). Field names and descriptions
 * are in English: agents read them. Numbers are raw (bytes, percent 0..100, milliseconds).
 */

const bytes = z.number().nullable();
const pct = z.number().nullable();

/** Where an agent sends requests to use a model itself. */
export const McpEndpoints = z.object({
  ollama: z.string().nullable().describe("Base URL of the Ollama API, if the server speaks it"),
  openai: z
    .string()
    .nullable()
    .describe("Base URL of the OpenAI-compatible API (ends in /v1), if the server speaks it"),
});
export type McpEndpoints = z.infer<typeof McpEndpoints>;

/** Tools without arguments declare a schema too, so every tool states its input. */
export const McpNoInput = {};

/* ---- get_status ---- */

export const McpStatusRuntime = z.object({
  id: z.string(),
  name: z.string(),
  installed: z.boolean(),
  state: RuntimeState,
  running: z.boolean().describe("Its API answers"),
  version: z.string().nullable(),
  externallyStarted: z.boolean().describe("Running, but not started by the Reator"),
  error: z.string().nullable(),
  pendingAction: z
    .object({ kind: PendingKind, modelId: z.string().nullable() })
    .nullable()
    .describe("What holds the Runtime right now (an action or a model test), if anything"),
  modelCount: z.number(),
  loadedCount: z.number(),
});

export const McpStatusOutput = z.object({
  daemon: z.object({ app: z.string(), version: z.string(), updatedAt: z.string() }),
  runtimes: z.array(McpStatusRuntime),
  busy: z.boolean().describe("Some Runtime has an action or a model test in progress"),
});
export type McpStatusOutput = z.infer<typeof McpStatusOutput>;

/* ---- list_models ---- */

export const McpListModelsInput = {
  runtimeId: z.string().optional().describe('Only this Runtime ("ollama", "lmstudio")'),
  loadedOnly: z.boolean().optional().describe("Only models in memory right now"),
};

export const McpModel = z.object({
  runtimeId: z.string(),
  runtimeName: z.string(),
  runtimeRunning: z.boolean(),
  modelId: z.string(),
  kind: ModelKind,
  sizeBytes: bytes.describe("Size on disk"),
  family: z.string().nullable(),
  parameterSize: z.string().nullable(),
  quantization: z.string().nullable(),
  loaded: z.boolean(),
  memory: z
    .object({
      totalBytes: bytes,
      ramBytes: bytes,
      vramBytes: bytes,
      expiresAt: z.string().nullable().describe("When the Runtime will unload it; null = never"),
    })
    .nullable()
    .describe("Memory taken while loaded"),
});
export type McpModel = z.infer<typeof McpModel>;

export const McpListModelsOutput = z.object({ models: z.array(McpModel) });
export type McpListModelsOutput = z.infer<typeof McpListModelsOutput>;

/* ---- get_resources ---- */

export const McpResourcesOutput = z.object({
  available: z.boolean().describe("False until the first metrics sample"),
  sampledAt: z.string().nullable(),
  cpu: z.object({ percent: pct, cores: z.number(), name: z.string().nullable() }).nullable(),
  ram: z
    .object({ totalBytes: z.number(), usedBytes: z.number(), freeBytes: z.number() })
    .nullable(),
  gpu: z
    .object({
      name: z.string().nullable(),
      percent: pct,
      unifiedMemory: z
        .boolean()
        .describe("True when the GPU uses the RAM: vram is then a part of ram, never add them"),
    })
    .nullable(),
  vram: z.object({ totalBytes: bytes, usedBytes: bytes, freeBytes: bytes }).nullable(),
  localAi: z
    .object({
      cpuPercent: z.number(),
      memoryBytes: z.number(),
      gpuPercent: pct,
      vramBytes: bytes,
      runtimes: z.array(RuntimeUsage),
    })
    .nullable()
    .describe("What the Runtimes' processes use, summed"),
});
export type McpResourcesOutput = z.infer<typeof McpResourcesOutput>;

/* ---- list_servers ---- */

export const McpServer = LocalServer.pick({
  name: true,
  url: true,
  source: true,
  runtimeId: true,
  online: true,
  version: true,
  models: true,
  checkedAt: true,
}).extend({ endpoints: McpEndpoints });
export type McpServer = z.infer<typeof McpServer>;

export const McpListServersOutput = z.object({ servers: z.array(McpServer) });
export type McpListServersOutput = z.infer<typeof McpListServersOutput>;

/* ---- get_model_benchmarks ---- */

export const MCP_BENCHMARKS_DEFAULT_LIMIT = 5;

export const McpBenchmarksInput = {
  runtimeId: z.string().optional().describe("Only this Runtime"),
  modelId: z.string().optional().describe("Only this model"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(20)
    .optional()
    .describe(`Latest tests per model (default ${MCP_BENCHMARKS_DEFAULT_LIMIT})`),
};

export const McpBenchmark = z.object({
  at: z.string(),
  outcome: z.enum(["ok", "failed"]),
  reason: z.string().nullable().describe("Why it failed (Portuguese, as the user saw it)"),
  tokensPerSecond: z.number().nullable(),
  estimated: z.boolean().describe("Tokens counted from the stream: the server reported none"),
  firstTokenMs: z.number().nullable(),
  totalMs: z.number(),
  tokens: z.number().nullable(),
  dimensions: z.number().nullable().describe("Embedding tests: vector length"),
});
export type McpBenchmark = z.infer<typeof McpBenchmark>;

export const McpBenchmarksOutput = z.object({
  models: z.array(
    z.object({
      runtimeId: z.string().nullable(),
      server: z
        .object({ url: z.string(), name: z.string() })
        .nullable()
        .describe("Tests sent to a server that isn't a Runtime"),
      modelId: z.string(),
      testKind: z.enum(["chat", "embedding"]),
      tests: z.array(McpBenchmark).describe("Newest first"),
    }),
  ),
  note: z.string().nullable(),
});
export type McpBenchmarksOutput = z.infer<typeof McpBenchmarksOutput>;

/* ---- recommend_model ---- */

export const McpRecommendInput = {
  kind: z.enum(["chat", "embedding"]).describe("What the model is for"),
  minTokensPerSecond: z
    .number()
    .positive()
    .optional()
    .describe("Chat only: minimum speed in the latest model test"),
};

export const McpCandidate = z.object({
  runtimeId: z.string(),
  modelId: z.string(),
  eligible: z.boolean(),
  reason: z.string(),
  tokensPerSecond: z.number().nullable(),
  totalMs: z.number().nullable(),
  testedAt: z.string().nullable(),
});
export type McpCandidate = z.infer<typeof McpCandidate>;

export const McpRecommendOutput = z.object({
  recommended: z
    .object({
      runtimeId: z.string(),
      runtimeName: z.string(),
      modelId: z.string(),
      tokensPerSecond: z.number().nullable(),
      totalMs: z.number().nullable(),
      testedAt: z.string().nullable(),
      endpoints: McpEndpoints,
    })
    .nullable(),
  reason: z.string(),
  candidates: z.array(McpCandidate).describe("Every loaded model considered, best first"),
});
export type McpRecommendOutput = z.infer<typeof McpRecommendOutput>;

/* ---- Control tools (ADR-0012, level "control" only) ---- */

export const McpRuntimeInput = {
  runtimeId: z.string().describe('The Runtime ("ollama", "lmstudio"), as get_status lists it'),
};

export const McpModelInput = {
  runtimeId: z.string().describe('The Runtime ("ollama", "lmstudio"), as get_status lists it'),
  modelId: z.string().describe("The model, exactly as list_models lists it"),
};

export const McpActionOutput = z.object({
  done: z.boolean().describe("False when the action is still running (check get_status)"),
  message: z.string(),
  runtime: z
    .object({ id: z.string(), state: RuntimeState, loadedModels: z.array(z.string()) })
    .nullable()
    .describe("The Runtime as it is after the call"),
});
export type McpActionOutput = z.infer<typeof McpActionOutput>;

export const McpTestOutput = z.object({
  outcome: z.enum(["ok", "failed", "cancelled"]),
  reason: z.string().nullable(),
  testKind: z.enum(["chat", "embedding"]),
  firstTokenMs: z.number().nullable(),
  tokensPerSecond: z.number().nullable(),
  tokens: z.number().nullable(),
  totalMs: z.number(),
  estimated: z.boolean(),
  dimensions: z.number().nullable(),
});
export type McpTestOutput = z.infer<typeof McpTestOutput>;

/* ---- Token usage through the Gateway (ADR-0013) ---- */

export const McpTokenUsageInput = {
  period: z
    .enum(["today", "7d", "30d", "90d"])
    .default("7d")
    .describe("Local days counted: today, or the last 7, 30 or 90 days (today included)"),
};

const McpUsageTotals = z.object({
  requests: z.number(),
  inputTokens: z.number(),
  outputTokens: z.number(),
});

export const McpTokenUsageOutput = z.object({
  period: z.string(),
  from: z.string().describe("First local day counted, YYYY-MM-DD"),
  total: McpUsageTotals,
  byAgent: z.array(McpUsageTotals.extend({ agent: z.string() })),
  byModel: z.array(McpUsageTotals.extend({ runtimeId: z.string(), modelId: z.string() })),
  note: z.string().nullable(),
});
export type McpTokenUsageOutput = z.infer<typeof McpTokenUsageOutput>;

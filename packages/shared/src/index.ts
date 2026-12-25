import { z } from "zod";
import { LANGUAGES, tr } from "./i18n.ts";

export * from "./i18n.ts";

/** A schema's message in the language of the moment it fails, not of when this module loaded. */
const msg = (pt: string, en: string) => ({ error: () => tr(pt, en) });

/** Estado do Runtime — see GLOSSARY.md. */
export const RuntimeState = z.enum([
  "not_installed",
  "stopped",
  "starting",
  "running",
  "stopping",
  "error",
]);
export type RuntimeState = z.infer<typeof RuntimeState>;

export const ModelKind = z.enum(["chat", "embedding", "unknown"]);
export type ModelKind = z.infer<typeof ModelKind>;

/** Instância carregada. Memory fields are null when the Runtime doesn't report them. */
export const LoadedInstance = z.object({
  totalBytes: z.number().nullable(),
  vramBytes: z.number().nullable(),
  ramBytes: z.number().nullable(),
  /** ISO timestamp; null means "stays until unloaded". */
  expiresAt: z.string().nullable(),
  /** Context (tokens) it was loaded with, when the Runtime says (ADR-0017). */
  contextLength: z.number().nullable().optional(),
});
export type LoadedInstance = z.infer<typeof LoadedInstance>;

export const Model = z.object({
  id: z.string(),
  sizeBytes: z.number().nullable(),
  family: z.string().nullable(),
  parameterSize: z.string().nullable(),
  quantization: z.string().nullable(),
  kind: ModelKind,
  loaded: LoadedInstance.nullable(),
});
export type Model = z.infer<typeof Model>;

export const ActionKind = z.enum(["start", "stop", "load", "unload"]);
export type ActionKind = z.infer<typeof ActionKind>;

/** What holds a Runtime's lock: an Ação, or a Teste de modelo (ADR-0010). */
export const PendingKind = z.enum([
  "start",
  "stop",
  "load",
  "unload",
  "test",
  "delete",
  "pull",
  "recover",
]);
export type PendingKind = z.infer<typeof PendingKind>;

export const PendingAction = z.object({
  kind: PendingKind,
  modelId: z.string().optional(),
  /** "pull" only: bytes downloaded of the layer in progress, and what Ollama says it does. */
  progress: z.object({ completed: z.number(), total: z.number(), status: z.string() }).optional(),
});
export type PendingAction = z.infer<typeof PendingAction>;

/**
 * A Runtime run by the system's service manager (ADR-0019): systemd (system or user unit) or a
 * launchd agent. The Reator shows, measures, loads and tests it, but never switches it off.
 */
export const RuntimeService = z.object({
  manager: z.enum(["systemd", "systemd-user", "launchd"]),
  /** The unit (`ollama.service`) or the launchd label (`homebrew.mxcl.ollama`). */
  name: z.string().min(1),
});
export type RuntimeService = z.infer<typeof RuntimeService>;

export const RuntimeView = z.object({
  id: z.string(),
  displayName: z.string(),
  /**
   * One process per loaded model (llama.cpp, ADR-0014): there is no "Ligar"; loading a model
   * starts its process, so "load" works while stopped, and the Runtime is on while any runs.
   */
  processPerModel: z.boolean(),
  state: RuntimeState,
  externallyStarted: z.boolean(),
  /** Run by a system service: "Desligar" is off (absent from a Daemon older than 2.0). */
  service: RuntimeService.nullable().optional(),
  installPath: z.string().nullable(),
  /** Human-readable reason when state is "error". */
  error: z.string().nullable(),
  pendingAction: PendingAction.nullable(),
  models: z.array(Model),
});
export type RuntimeView = z.infer<typeof RuntimeView>;

export const Snapshot = z.object({
  runtimes: z.array(RuntimeView),
  system: z.object({
    totalRamBytes: z.number(),
    freeRamBytes: z.number(),
  }),
  updatedAt: z.string(),
});
export type Snapshot = z.infer<typeof Snapshot>;

/** KV cache types the Reator offers (llama-server `-ctk`/`-ctv`). */
export const KvCacheType = z.enum(["f16", "q8_0"]);
export type KvCacheType = z.infer<typeof KvCacheType>;

/**
 * Perfil de execução (ADR-0014): how a llama.cpp model is placed in memory. A closed set of
 * checked fields, never free text: the same object builds the command that runs and the one
 * the user sees. mmap stays on (llama.cpp's default) and mlock is never used.
 */
export const ExecutionProfile = z.object({
  /** Layers in VRAM (`-ngl`): a number, or "all". */
  gpuLayers: z.union([z.literal("all"), z.number().int().min(0).max(1000)]),
  /** MoE: expert weights of the first N layers stay in RAM (`--n-cpu-moe`); 0 = none. */
  cpuMoeLayers: z.number().int().min(0).max(1000),
  /** Context size in tokens (`-c`). */
  contextSize: z
    .number()
    .int()
    .min(512, msg("Contexto mínimo: 512 tokens.", "Minimum context: 512 tokens."))
    .max(
      1_048_576,
      msg("Contexto máximo: 1.048.576 tokens.", "Maximum context: 1,048,576 tokens."),
    ),
  kvCache: KvCacheType,
});
export type ExecutionProfile = z.infer<typeof ExecutionProfile>;

/** "unsloth/Qwen3-8B-GGUF": a Hugging Face repository, nothing else. */
export const HfRepo = z
  .string()
  .trim()
  .regex(
    /^[\w.-]+\/[\w.-]+$/,
    msg("Repositório inválido: use dono/repositório.", "Invalid repository: use owner/repository."),
  );

/** "qwen3:8b", "user/model:tag", "host/ns/model:tag": what `ollama pull` accepts. */
export const OllamaModelName = z
  .string()
  .regex(
    /^[\w.-]+(\/[\w.-]+){0,2}(:[\w.-]+)?$/,
    msg("Nome de modelo inválido.", "Invalid model name."),
  )
  // "." and ".." are folder names, never parts of a model's name.
  .refine(
    (n) => !n.split(/[/:]/).some((p) => /^\.+$/.test(p)),
    msg("Nome de modelo inválido.", "Invalid model name."),
  );

export const Action = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("start"), runtimeId: z.string() }),
  z.object({ kind: z.literal("stop"), runtimeId: z.string() }),
  z.object({
    kind: z.literal("load"),
    runtimeId: z.string(),
    modelId: z.string(),
    /** llama.cpp only: how to place the model; the Runtime's default when left out. */
    profile: ExecutionProfile.optional(),
  }),
  z.object({ kind: z.literal("unload"), runtimeId: z.string(), modelId: z.string() }),
  /** Stops whatever is starting the Runtime or loading a model on it, and undoes it. */
  z.object({ kind: z.literal("cancel"), runtimeId: z.string() }),
  /**
   * Deletes a model from the disk (ADR-0016): Ollama through its API, a GGUF to the Recycle
   * Bin. Only the user asks for it. `repo` corrects the Hugging Face repository the
   * download-again command uses (llama.cpp).
   */
  z.object({
    kind: z.literal("delete"),
    runtimeId: z.string(),
    modelId: z.string(),
    repo: HfRepo.optional(),
  }),
  /** Downloads an Ollama model again (ADR-0016); "cancel" stops it. */
  z.object({ kind: z.literal("pull"), runtimeId: z.string(), modelId: OllamaModelName }),
  /**
   * Brings a removed model back (ADR-0016): GGUFs from the Recycle Bin, else downloaded from
   * `repo` on Hugging Face; Ollama models downloaded again. Only the user asks; "cancel" stops it.
   */
  z.object({
    kind: z.literal("recover"),
    runtimeId: z.string(),
    modelId: z.string().min(1).max(500),
    repo: HfRepo.optional(),
  }),
]);
export type Action = z.infer<typeof Action>;

export const Notice = z.object({
  id: z.string(),
  level: z.enum(["info", "warning", "error"]),
  runtimeId: z.string().nullable(),
  message: z.string(),
  at: z.string(),
});
export type Notice = z.infer<typeof Notice>;

export const ApiError = z.object({
  error: z.enum([
    "conflict",
    "not_found",
    "not_allowed",
    "action_failed",
    "cancelled",
    "bad_request",
  ]),
  message: z.string(),
});
export type ApiError = z.infer<typeof ApiError>;

export const Health = z.object({
  app: z.literal("reator-llm-local"),
  version: z.string(),
});
export type Health = z.infer<typeof Health>;

export const APP_ID = "reator-llm-local" as const;
export const DEFAULT_PORT = 4317;

/** SSE event names sent on /api/events. */
export const SSE_EVENTS = {
  snapshot: "snapshot",
  notice: "notice",
  metrics: "metrics",
  activity: "activity",
  servers: "servers",
  /** Integrations (the MCP level, its open sessions, the Gateway), whole state on every change. */
  settings: "settings",
  /** Gateway requests (ADR-0013): live ones, recent ones, daily totals. */
  usage: "usage",
  /** The update's status (ADR-0024), or null when what runs the Daemon can't update itself. */
  updates: "updates",
} as const;

export const ActivityKind = z.enum([
  "running",
  "stopped",
  "starting",
  "stopping",
  "error",
  "loading",
  "loaded",
  "unloaded",
  "tested",
  /** An agent read the Reator through MCP (ADR-0011): grouped per client. */
  "queried",
  /** An agent asked for an Ação or a test through MCP (ADR-0012). */
  "agent_action",
  /** A model was deleted from the disk by the user (ADR-0016). */
  "deleted",
  /** An Ollama model was downloaded again (ADR-0016). */
  "pulled",
  /** A removed model came back: from the Recycle Bin or downloaded (ADR-0016). */
  "recovered",
]);
export type ActivityKind = z.infer<typeof ActivityKind>;

/** One thing that changed in a Runtime, kept by the Daemon across restarts. */
export const ActivityEvent = z.object({
  id: z.number(),
  at: z.string(),
  kind: ActivityKind,
  /** Null for a test sent to a server that isn't a Runtime (see `server`). */
  runtimeId: z.string().nullable(),
  /** "tested" on a server that isn't a Runtime: which one. */
  server: z.object({ url: z.string(), name: z.string() }).optional(),
  text: z.string(),
  /** Model events: which model, and what it is. */
  modelId: z.string().optional(),
  model: z
    .object({
      family: z.string().nullable(),
      parameterSize: z.string().nullable(),
      quantization: z.string().nullable(),
      kind: ModelKind,
    })
    .optional(),
  /** Memory taken when it loaded. */
  bytes: z.number().nullable().optional(),
  /**
   * How long the thing that just ended lasted: loading time ("loaded"), time in memory
   * ("unloaded"), time starting up ("running"), time switched on ("stopped").
   */
  durationMs: z.number().nullable().optional(),
  /** "unloaded" only: part of the time in memory with the Runtime actually busy. */
  activeMs: z.number().nullable().optional(),
  /** "tested" only: the outcome and numbers, never the question or the answer (ADR-0010). */
  test: z.lazy(() => ModelTestSummary).optional(),
  /** "queried" only: who asked through MCP and what, never the arguments (ADR-0011). */
  mcp: z
    .object({
      client: z.string(),
      /** Tools and resources used, in the order first used. */
      tools: z.array(z.string()),
      calls: z.number(),
      /** First call of this group (`at` is the latest). */
      since: z.string(),
    })
    .optional(),
  /** "deleted" / "pulled" (ADR-0016): the model's size on disk. */
  sizeBytes: z.number().nullable().optional(),
  /** "agent_action" only: which agent, through which tool, asked for what (ADR-0012). */
  agent: z
    .object({
      client: z.string(),
      tool: z.string(),
      /** In the user's words: "carregar qwen3:8b". */
      action: z.string(),
    })
    .optional(),
});
export type ActivityEvent = z.infer<typeof ActivityEvent>;

/** Real-time usage of one Runtime's processes (the local "agent"). */
export const RuntimeUsage = z.object({
  runtimeId: z.string(),
  processes: z.number(),
  /** 0..100 share of the whole CPU (all cores). */
  cpuPercent: z.number(),
  /** Private working set of its processes. */
  memoryBytes: z.number(),
  /** 0..100 busiest GPU engine used by its processes. */
  gpuPercent: z.number().nullable(),
  /** Dedicated GPU memory held by its processes. */
  vramBytes: z.number().nullable(),
});
export type RuntimeUsage = z.infer<typeof RuntimeUsage>;

const n = z.number().nullable();

/** One real-time sample of the machine (Task Manager style). Null = the OS didn't report it. */
export const Metrics = z.object({
  at: z.string(),
  cpu: z.object({
    percent: n,
    /** Logical processors. */
    cores: z.number(),
    physicalCores: n,
    name: z.string().nullable(),
    speedGhz: n,
    baseGhz: n,
  }),
  system: z.object({ processes: n, threads: n, handles: n, uptimeSeconds: n }),
  ram: z.object({
    totalBytes: z.number(),
    usedBytes: z.number(),
    committedBytes: n,
    commitLimitBytes: n,
    cachedBytes: n,
  }),
  disk: z.object({ percent: n, readBytesPerSec: n, writeBytesPerSec: n }),
  network: z.object({ sendBytesPerSec: n, receiveBytesPerSec: n }),
  gpu: z.object({
    name: z.string().nullable(),
    percent: n,
    vramTotalBytes: n,
    vramUsedBytes: n,
    sharedUsedBytes: n,
    /**
     * True when the GPU works in the machine's RAM (ADR-0020): the VRAM figures are then the part
     * of the RAM it may take and takes, not extra memory.
     */
    unifiedMemory: z.boolean().optional(),
  }),
  runtimes: z.array(RuntimeUsage),
});
export type Metrics = z.infer<typeof Metrics>;

export const ServerApi = z.enum(["ollama", "openai"]);
export type ServerApi = z.infer<typeof ServerApi>;

/** A local AI server found on a well-known port, or an address the user added. */
export const LocalServer = z.object({
  /** Base address, e.g. http://127.0.0.1:11434. */
  url: z.string(),
  name: z.string(),
  source: z.enum(["known", "manual"]),
  /** Set when the Daemon also controls it (Controle tab). */
  runtimeId: z.string().nullable(),
  online: z.boolean(),
  apis: z.array(ServerApi),
  version: z.string().nullable(),
  models: z.array(z.string()),
  checkedAt: z.string(),
});
export type LocalServer = z.infer<typeof LocalServer>;

/* ---- Teste de modelo (ADR-0010) ---- */

export const modelTestDefaultPrompt = () => tr("Responda apenas: OK", "Answer only: OK");
export const MODEL_TEST_PROMPT_MAX = 500;
/** Fixed limits of every test: tokens of answer, and total time. */
export const MODEL_TEST_MAX_TOKENS = 64;
export const MODEL_TEST_TIMEOUT_MS = 60_000;
/** The sentence an embedding model turns into a vector: the same in both languages. */
export const MODEL_TEST_EMBED_TEXT = "O Reator confere se este modelo gera embeddings.";

const Prompt = z
  .string()
  .trim()
  .min(1, msg("Escreva a pergunta de teste.", "Write the test question."))
  .max(
    MODEL_TEST_PROMPT_MAX,
    msg(
      `A pergunta de teste tem no máximo ${MODEL_TEST_PROMPT_MAX} caracteres.`,
      `The test question has at most ${MODEL_TEST_PROMPT_MAX} characters.`,
    ),
  );

/** Body of POST /api/models/:runtimeId/:modelId/test. */
export const ModelTestRequest = z.object({
  prompt: Prompt.default(modelTestDefaultPrompt),
});
export type ModelTestRequest = z.infer<typeof ModelTestRequest>;

/** Body of POST /api/servers/test. */
export const ServerTestRequest = z.object({
  url: z.string().min(1),
  modelId: z.string().min(1),
  prompt: Prompt.default(modelTestDefaultPrompt),
});
export type ServerTestRequest = z.infer<typeof ServerTestRequest>;

export const ModelTestKind = z.enum(["chat", "embedding"]);
export type ModelTestKind = z.infer<typeof ModelTestKind>;

/** What the Histórico keeps of a finished test: numbers, never text. */
export const ModelTestSummary = z.object({
  testKind: ModelTestKind,
  outcome: z.enum(["ok", "failed"]),
  /** Plain-language reason when it failed. */
  reason: z.string().nullable(),
  firstTokenMs: z.number().nullable(),
  tokensPerSecond: z.number().nullable(),
  tokens: z.number().nullable(),
  totalMs: z.number(),
  /** Tokens counted from the stream because the server didn't report them ("≈"). */
  estimated: z.boolean(),
  /** Embedding tests: length of the vector. */
  dimensions: z.number().nullable(),
});
export type ModelTestSummary = z.infer<typeof ModelTestSummary>;

export const ModelTestResult = ModelTestSummary.extend({
  outcome: z.enum(["ok", "failed", "cancelled"]),
  /** The model only produced reasoning within the token limit. */
  reasoningOnly: z.boolean(),
  /** The server can't tell what is in memory, so it may have loaded the model to answer. */
  mayLoad: z.boolean(),
});
export type ModelTestResult = z.infer<typeof ModelTestResult>;

/** One NDJSON line of a test's response: tokens as they arrive, then one result. */
export const ModelTestEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("token"), text: z.string() }),
  /** A reasoning chunk: counted, never shown as the answer (ADR-0010). */
  z.object({ type: z.literal("reasoning") }),
  z.object({ type: z.literal("result"), result: ModelTestResult }),
]);
export type ModelTestEvent = z.infer<typeof ModelTestEvent>;

/* ---- Settings and integrations (ADR-0011) ---- */

/** What agents may do through the MCP (ADR-0012): nothing, read, or read and control. */
export const McpLevel = z.enum(["off", "read", "control"]);
export type McpLevel = z.infer<typeof McpLevel>;

/** The ADR-0011 shape ({ enabled }) still loads, as "read" or "off". */
const McpSettings = z.preprocess(
  (v) =>
    v && typeof v === "object" && !("level" in v) && "enabled" in v
      ? { level: v.enabled === true ? "read" : "off" }
      : v,
  z.object({ level: McpLevel }),
);

/** The Gateway (ADR-0013): off by default, and never loads a model unless allowed. */
export const GatewaySettings = z.object({
  enabled: z.boolean(),
  /** Forward requests for models that aren't in memory (the Runtime then loads them). */
  allowLoad: z.boolean(),
});
export type GatewaySettings = z.infer<typeof GatewaySettings>;

/** llama.cpp (ADR-0014): which llama-server to run and where the .gguf files are. */
export const LlamaCppSettings = z.object({
  /** Absolute path of llama-server(.exe); null = look in PATH and the winget folder. */
  serverPath: z.string().nullable(),
  /** Folders of .gguf files the user chose (absolute paths). */
  modelDirs: z.array(z.string()).max(20, msg("No máximo 20 pastas.", "At most 20 folders.")),
});
export type LlamaCppSettings = z.infer<typeof LlamaCppSettings>;

/**
 * A Runtime's context limit (ADR-0017): null = no limit, each model gets its own maximum
 * (the default); a number caps every model it loads at that many tokens.
 */
export const ContextLimit = z
  .number()
  .int()
  .min(2048, msg("Contexto mínimo: 2.048 tokens.", "Minimum context: 2,048 tokens."))
  .max(1_048_576, msg("Contexto máximo: 1.048.576 tokens.", "Maximum context: 1,048,576 tokens."))
  .nullable();
export type ContextLimit = z.infer<typeof ContextLimit>;

/** The limits the user may pick in "Configurar" (null = máximo do modelo). */
export const CONTEXT_LIMITS = [32768, 16384, 8192, 4096] as const;

/**
 * GET /api/load-check (ADR-0017): whether loading a model at the context its Runtime will give
 * it (Ollama, LM Studio) fits the free memory; when not, the largest limit of "Configurar" that
 * would.
 */
export const LoadCheck = z.object({
  contextLength: z.number(),
  needBytes: z.number(),
  freeBytes: z.number(),
  fits: z.boolean(),
  suggestedLimit: z.number().nullable(),
  /** CPU and GPU share one memory: `freeBytes` is that pool. */
  unified: z.boolean().optional(),
});
export type LoadCheck = z.infer<typeof LoadCheck>;

/** The Runtimes whose loads are checked first: the ones that take a context limit. */
export const LoadCheckRuntime = z.enum(["ollama", "lmstudio"]);
export type LoadCheckRuntime = z.infer<typeof LoadCheckRuntime>;

/** Query of GET /api/load-check. */
export const LoadCheckQuery = z.discriminatedUnion("runtimeId", [
  z.object({ runtimeId: z.literal("ollama"), modelId: OllamaModelName }),
  z.object({
    runtimeId: z.literal("lmstudio"),
    modelId: z
      .string()
      .min(1, msg("Nome de modelo inválido.", "Invalid model name."))
      .max(512, msg("Nome de modelo inválido.", "Invalid model name.")),
  }),
]);

export const ContextSettings = z.object({
  ollama: ContextLimit,
  lmstudio: ContextLimit,
});
export type ContextSettings = z.infer<typeof ContextSettings>;

/** A released version, "1.1.0" (no "v"). */
export const AppVersion = z
  .string()
  .regex(/^\d+\.\d+\.\d+(-[\w.]+)?$/, msg("Versão inválida.", "Invalid version."));

/**
 * The in-app update (ADR-0018). `check`: null until the user answers the first question (nothing
 * is checked before that); "auto" = at start and every 6 h; "manual" = only "Procurar
 * atualização agora". `skipped`: the version "Agora não" set aside until a newer one.
 */
export const UpdateSettings = z.object({
  check: z.enum(["auto", "manual"]).nullable(),
  skipped: AppVersion.nullable(),
});
export type UpdateSettings = z.infer<typeof UpdateSettings>;

/** The language the user picked (ADR-0023); null = the system's. */
export const LanguageChoice = z.enum(LANGUAGES).nullable();
export type LanguageChoice = z.infer<typeof LanguageChoice>;

/** What the user chose, kept in settings.json. Missing parts load with their defaults. */
export const Settings = z.object({
  mcp: McpSettings,
  gateway: GatewaySettings.default({ enabled: false, allowLoad: false }),
  llamacpp: LlamaCppSettings.default({ serverPath: null, modelDirs: [] }),
  context: ContextSettings.default({ ollama: null, lmstudio: null }),
  updates: UpdateSettings.default({ check: null, skipped: null }),
  language: LanguageChoice.default(null),
});
export type Settings = z.infer<typeof Settings>;
/** What a settings file may hold: missing parts take their defaults. */
export type SettingsInput = z.input<typeof Settings>;

export const DEFAULT_SETTINGS: Settings = {
  mcp: { level: "off" },
  gateway: { enabled: false, allowLoad: false },
  llamacpp: { serverPath: null, modelDirs: [] },
  context: { ollama: null, lmstudio: null },
  updates: { check: null, skipped: null },
  language: null,
};

/** POST /api/settings: any part of the settings; what is left out stays as it is. */
export const SettingsPatch = z.object({
  mcp: McpSettings.optional(),
  gateway: GatewaySettings.partial().optional(),
  llamacpp: LlamaCppSettings.partial().optional(),
  context: ContextSettings.partial().optional(),
  updates: UpdateSettings.partial().optional(),
  language: LanguageChoice.optional(),
});
export type SettingsPatch = z.infer<typeof SettingsPatch>;

/** An agent connected to the MCP endpoint right now. */
export const McpSession = z.object({
  client: z.string(),
  startedAt: z.string(),
  lastAt: z.string(),
});
export type McpSession = z.infer<typeof McpSession>;

/**
 * The words that depend on the system the Daemon runs on (ADR-0019), so the web never asks
 * which system it is: it shows what it is given.
 */
export const HostInfo = z.object({
  /** The system's trash, to build sentences: "a Lixeira do Windows", "o Lixo do macOS". */
  trash: z.object({
    name: z.string(),
    /** Grammatical gender in Portuguese: "a Lixeira" (f), "o Lixo" (m). */
    gender: z.enum(["f", "m"]),
    /** Said after the name when the system is named, e.g. "do Windows"; null = not named. */
    of: z.string().nullable(),
  }),
  llamacpp: z.object({
    /** The command that installs llama.cpp here; null when there is none to suggest. */
    install: z.string().nullable(),
    /** What an empty llama-server path means here. */
    searchHint: z.string(),
    /** When this system blocks unsigned builds: what to say and a signed build's path. */
    signedBuild: z.object({ note: z.string(), example: z.string() }).nullable(),
  }),
  /** Where Claude Desktop keeps its MCP config here; null where there is no Claude Desktop. */
  claudeDesktopConfig: z.string().nullable(),
  /** Whether two paths that differ only in case are the same file here. */
  pathsIgnoreCase: z.boolean(),
});
export type HostInfo = z.infer<typeof HostInfo>;

/** GET /api/settings and the `settings` SSE event: the choice plus what it is doing now. */
export const SettingsView = z.object({
  mcp: z.object({
    level: McpLevel,
    /** Address agents connect to, e.g. http://127.0.0.1:4317/mcp. */
    url: z.string(),
    sessions: z.array(McpSession),
  }),
  gateway: GatewaySettings.extend({
    /** Base address; each Runtime under it: …/gateway/ollama, …/gateway/lmstudio. */
    url: z.string(),
  }),
  llamacpp: LlamaCppSettings,
  context: ContextSettings.default({ ollama: null, lmstudio: null }),
  /** The system's words (ADR-0019); absent from a Daemon older than 2.0. */
  host: HostInfo.optional(),
  updates: UpdateSettings.default({ check: null, skipped: null }),
  /** The choice, and the language in use; absent from a Daemon older than 2.1. */
  language: z.object({ choice: LanguageChoice, current: z.enum(LANGUAGES) }).optional(),
});
export type SettingsView = z.infer<typeof SettingsView>;

/**
 * Where the in-app update is (ADR-0018, ADR-0024), sent by the desktop app to its own window
 * and, through the Daemon it started, to browser tabs. Nothing downloads or installs without a
 * click.
 */
export const UpdateStep = z.discriminatedUnion("step", [
  /** Nothing to show: not checked yet, or the user set it aside. */
  z.object({ step: z.literal("idle") }),
  z.object({ step: z.literal("checking") }),
  /** Checked: this is the newest version. */
  z.object({ step: z.literal("latest"), checkedAt: z.string() }),
  /** A newer version: Baixar or Agora não. `notes`: what changed, as plain text. */
  z.object({ step: z.literal("available"), version: AppVersion, notes: z.string().nullable() }),
  z.object({
    step: z.literal("downloading"),
    version: AppVersion,
    /** 0–100; null while the size isn't known. */
    percent: z.number().nullable(),
    /** "Atualizar agora": it installs by itself when the download ends. */
    thenInstall: z.boolean().optional(),
    /** What is being done, when there is more than a download ("Compilando…"). */
    phase: z.string().optional(),
  }),
  /** Installed app: the installer is downloaded and its SHA-512 checked. */
  z.object({ step: z.literal("ready"), version: AppVersion }),
  /** "Reiniciar e atualizar" waits for a load, a Teste de modelo or a download to finish. */
  z.object({ step: z.literal("waiting"), version: AppVersion, reason: z.string() }),
  /** The installer is opening: the app closes and comes back in the new version. */
  z.object({
    step: z.literal("installing"),
    version: AppVersion,
    /** `.deb`: already installed by the system, only opening again. */
    restarting: z.boolean().optional(),
  }),
  /** `.deb`: open in the system's installer, where the user finishes it. */
  z.object({ step: z.literal("opened"), version: AppVersion, file: z.string() }),
  /** `.deb`: the system installed it; the app still runs the old one until "Reiniciar". */
  z.object({ step: z.literal("installed"), version: AppVersion }),
  /** From source, with the Daemon started by hand: the files are the new ones, it isn't yet. */
  z.object({ step: z.literal("restart"), version: AppVersion }),
  /** Portable: the new .exe is in the Downloads folder, its SHA-256 checked. */
  z.object({ step: z.literal("saved"), version: AppVersion, file: z.string() }),
  /** The installer didn't open (e.g. Smart App Control): the file is kept, the app stays open. */
  z.object({
    step: z.literal("blocked"),
    version: AppVersion,
    file: z.string(),
    message: z.string(),
  }),
  /** Something failed; `retry` says which button tries again. */
  z.object({
    step: z.literal("error"),
    message: z.string(),
    retry: z.enum(["check", "download", "updateNow"]),
    version: AppVersion.nullable(),
  }),
]);
export type UpdateStep = z.infer<typeof UpdateStep>;

/** The Linux and macOS packages (ADR-0022): each one updates in its own way (ADR-0024). */
export const UpdatePackage = z.enum(["appimage", "deb", "dmg"]);
export type UpdatePackage = z.infer<typeof UpdatePackage>;

export const UpdateStatus = z.object({
  /** The version running now. */
  current: AppVersion,
  /** The portable exe: it never replaces itself, the new one is saved to Downloads. */
  portable: z.boolean(),
  /** Linux and macOS in development: only tells; "Baixar" opens the release's page (ADR-0022). */
  pageOnly: z.boolean().optional(),
  /** Absent on Windows, whose installer does everything. */
  package: UpdatePackage.optional(),
  /**
   * Running from the source checkout (ADR-0024). `problem`: why it can't update itself, with what
   * to do; `restarts`: false when the Daemon was started by hand, and only the user can restart it.
   */
  source: z.object({ problem: z.string().nullable(), restarts: z.boolean() }).optional(),
  state: UpdateStep,
});
export type UpdateStatus = z.infer<typeof UpdateStatus>;

/**
 * What a page may ask of the updater (ADR-0024). A closed list without arguments: the caller
 * never picks a version, an address or a file.
 */
export const UpdateCommand = z.enum([
  "check",
  "download",
  "updateNow",
  "cancel",
  "skip",
  "later",
  "install",
  "openFolder",
  "policyChanged",
]);
export type UpdateCommand = z.infer<typeof UpdateCommand>;

/** POST /api/updates. */
export const UpdateRequest = z.strictObject({ command: UpdateCommand });

/**
 * The private channel between the Daemon and what started it, the desktop app or the starter of
 * `npm start` (ADR-0024). "shutdown": save and close, the starter is about to swap the version.
 */
export const ShellMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("update-status"), status: UpdateStatus }),
  z.object({ type: z.literal("shutdown") }),
]);
export type ShellMessage = z.infer<typeof ShellMessage>;
export const DaemonMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("update-command"), command: UpdateCommand }),
  /** The Daemon is listening to the channel: tell it the status. */
  z.object({ type: z.literal("update-hello") }),
]);
export type DaemonMessage = z.infer<typeof DaemonMessage>;

/* ---- Gateway usage (ADR-0013): numbers only, never the text ---- */

/** Which of the Runtime's APIs the agent spoke. */
export const GatewayApi = z.enum(["ollama", "openai", "anthropic"]);
export type GatewayApi = z.infer<typeof GatewayApi>;

export const UsageOutcome = z.enum(["ok", "error", "cancelled"]);
export type UsageOutcome = z.infer<typeof UsageOutcome>;

/** One request an agent made through the Gateway. */
export const UsageRecord = z.object({
  id: z.number(),
  /** When it started. */
  at: z.string(),
  agent: z.string(),
  runtimeId: z.string(),
  modelId: z.string(),
  api: GatewayApi,
  kind: z.enum(["chat", "embedding"]),
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  firstTokenMs: z.number().nullable(),
  tokensPerSecond: z.number().nullable(),
  durationMs: z.number(),
  /** Output tokens counted from the chunks: the Runtime didn't say. */
  estimated: z.boolean(),
  outcome: UsageOutcome,
  /** HTTP status the Runtime answered with (null when it never answered). */
  status: z.number().nullable(),
});
export type UsageRecord = z.infer<typeof UsageRecord>;

/** Totals of one agent on one model on one local day (YYYY-MM-DD), kept 90 days. */
export const UsageDay = z.object({
  day: z.string(),
  agent: z.string(),
  runtimeId: z.string(),
  modelId: z.string(),
  requests: z.number(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  durationMs: z.number(),
});
export type UsageDay = z.infer<typeof UsageDay>;

/** A request still running: what the Agentes tab shows live. */
export const LiveRequest = z.object({
  id: z.number(),
  at: z.string(),
  agent: z.string(),
  runtimeId: z.string(),
  modelId: z.string(),
  api: GatewayApi,
  outputTokens: z.number(),
  firstTokenMs: z.number().nullable(),
  tokensPerSecond: z.number().nullable(),
});
export type LiveRequest = z.infer<typeof LiveRequest>;

/** GET /api/usage and the `usage` SSE event. */
export const UsageView = z.object({
  live: z.array(LiveRequest),
  /** Newest first, at most 50. */
  recent: z.array(UsageRecord),
  /** Every kept daily total: the last 90 local days. */
  days: z.array(UsageDay),
});
export type UsageView = z.infer<typeof UsageView>;

/* ---- Assistente de memória (ADR-0015) ---- */

/** The four ways the Assistente places a model, fastest first. */
export const ProfileKind = z.enum(["gpu", "experts_ram", "partial", "experts_disk"]);
export type ProfileKind = z.infer<typeof ProfileKind>;

export const SpeedClass = z.enum(["alta", "media", "baixa"]);
export type SpeedClass = z.infer<typeof SpeedClass>;

/** Only the disk's type is known, never a benchmark. */
export const DiskKind = z.enum(["nvme", "ssd", "hdd"]);
export type DiskKind = z.infer<typeof DiskKind>;

/** What happened the last time a profile ran on this machine. */
export const MeasuredProfile = z.object({
  outcome: z.enum(["ok", "failed"]),
  /** From the latest Teste de modelo with this profile. */
  tokensPerSecond: z.number().nullable(),
  error: z.string().nullable(),
  at: z.string(),
});
export type MeasuredProfile = z.infer<typeof MeasuredProfile>;

export const AssistantProfile = z.object({
  kind: ProfileKind,
  /** "Experts na RAM". */
  title: z.string(),
  /** One line of what goes where: "Atenção na GPU; experts de 30 de 48 camadas na RAM". */
  placement: z.string(),
  profile: ExecutionProfile,
  vramBytes: z.number(),
  ramBytes: z.number(),
  /** Model bytes left on disk, read as needed (experts_disk only). */
  diskBytes: z.number(),
  tokensPerSecond: z.number(),
  speed: SpeedClass,
  /** True when the estimate was corrected by this machine's measured tests. */
  calibrated: z.boolean(),
  warnings: z.array(z.string()),
  /** Uses more than half of the free RAM: the user confirms first. */
  needsConfirm: z.boolean(),
  /** The exact llama-server command, to see and copy. */
  command: z.string(),
  measured: MeasuredProfile.nullable(),
});
export type AssistantProfile = z.infer<typeof AssistantProfile>;

/** GET /api/llamacpp/assistant: everything the Assistente shows for one model. */
export const AssistantView = z.object({
  modelId: z.string(),
  model: z.object({
    name: z.string().nullable(),
    architecture: z.string(),
    parameters: z.number(),
    layers: z.number(),
    contextLength: z.number().nullable(),
    quantization: z.string().nullable(),
    moe: z
      .object({ experts: z.number().nullable(), activeExperts: z.number().nullable() })
      .nullable(),
    totalBytes: z.number(),
    expertBytes: z.number(),
    /** KV cache for the chosen context. */
    kvBytes: z.number(),
  }),
  machine: z.object({
    gpuName: z.string().nullable(),
    vramFreeBytes: z.number().nullable(),
    vramTotalBytes: z.number().nullable(),
    ramFreeBytes: z.number(),
    ramTotalBytes: z.number(),
    disk: DiskKind.nullable(),
    /** What the Assistente may use: free minus the margin. */
    vramBudgetBytes: z.number(),
    ramBudgetBytes: z.number(),
    /** CPU and GPU share one memory (ADR-0020): both budgets are the same bytes. */
    unified: z.boolean().optional(),
  }),
  contextSize: z.number(),
  kvCache: KvCacheType,
  profiles: z.array(AssistantProfile),
  /** Set when nothing fits: why, in the user's words. */
  verdict: z.string().nullable(),
  /** The newest profile that loaded on this machine. */
  lastWorking: ExecutionProfile.nullable(),
  /**
   * The newest profile the user picked in the Assistente that loaded (ADR-0017): their own
   * limit, what plain "Carregar" uses. Null = plain "Carregar" uses the model's maximum.
   */
  lastChosen: ExecutionProfile.nullable().default(null),
  /** When nothing fits at this context: the largest context that does (null: none does). */
  largestFit: z.number().nullable().default(null),
});
export type AssistantView = z.infer<typeof AssistantView>;

/** Context sizes the Assistente offers; "max" is the model's own. */
export const ASSISTANT_CONTEXTS = [4096, 8192, 16384, 32768] as const;

/** Query of GET /api/llamacpp/assistant. */
export const AssistantQuery = z.object({
  modelId: z.string().min(1, msg("Informe o modelo.", "Say which model.")),
  /** Left out: the model's own maximum (ADR-0017). */
  contextSize: z.coerce.number().int().min(512).max(1_048_576).optional(),
  kvCache: KvCacheType.default("f16"),
});
export type AssistantQuery = z.infer<typeof AssistantQuery>;

/* ---- Armazenamento and Removidos (ADR-0016) ---- */

/** How to get a model back after deleting it. */
export const ReinstallHint = z.object({
  /** "ollama pull qwen3:8b", "lms get …", "hf download …"; null when unknown. */
  command: z.string().nullable(),
  /** llama.cpp / LM Studio: the Hugging Face repository the command uses. */
  repo: z.string().nullable(),
  /** The repository was guessed from the file: the user should confirm it. */
  guessed: z.boolean(),
});
export type ReinstallHint = z.infer<typeof ReinstallHint>;

/** A drive that holds models. */
export const StorageDrive = z.object({
  /** "C:\\" on Windows, the mount point elsewhere. */
  root: z.string(),
  totalBytes: z.number(),
  freeBytes: z.number(),
  /** Sum of the models on it the Reator lists. */
  modelsBytes: z.number(),
  /** Below 10 % or 20 GB free. */
  low: z.boolean(),
});
export type StorageDrive = z.infer<typeof StorageDrive>;

export const StorageModel = z.object({
  runtimeId: z.string(),
  modelId: z.string(),
  sizeBytes: z.number().nullable(),
  /** What deleting frees (Ollama: the blobs no other model uses); null when unknown. */
  freedBytes: z.number().nullable(),
  /** Drive root it lives on; null when unknown. */
  drive: z.string().nullable(),
  reinstall: ReinstallHint,
  /** Why "Apagar" is off now, in the user's words; null when it can be deleted. */
  blocked: z.string().nullable(),
});
export type StorageModel = z.infer<typeof StorageModel>;

/**
 * How "Recuperar" would bring a removed model back now: from the Recycle Bin, a download from
 * Hugging Face, the Runtime's own download (Ollama), or only the command to copy.
 */
export const Recovery = z.enum(["recycle", "download", "pull", "command"]);
export type Recovery = z.infer<typeof Recovery>;

/** One entry of Removidos: a model that left the disk. Never the model itself. */
export const RemovedModel = z.object({
  id: z.number(),
  runtimeId: z.string(),
  modelId: z.string(),
  sizeBytes: z.number().nullable(),
  removedAt: z.string(),
  /** "reator": deleted by the button; "outside": it vanished from the Runtime's listing. */
  how: z.enum(["reator", "outside"]),
  reinstall: ReinstallHint,
  /** Filled by GET /api/storage (read at that moment); never stored. */
  recovery: Recovery.optional(),
});
export type RemovedModel = z.infer<typeof RemovedModel>;

/** GET /api/storage. */
export const StorageView = z.object({
  drives: z.array(StorageDrive),
  /** Largest first. */
  models: z.array(StorageModel),
  /** Newest first. */
  removed: z.array(RemovedModel),
  /** Runtimes that can download a removed model again (Ollama). */
  pullable: z.array(z.string()),
  /** Runtimes whose removed models "Recuperar" can bring back. */
  recoverable: z.array(z.string()).default([]),
});
export type StorageView = z.infer<typeof StorageView>;

/** Body of POST /api/removed/forget. */
export const ForgetRemovedRequest = z.object({ id: z.number().int() });
export type ForgetRemovedRequest = z.infer<typeof ForgetRemovedRequest>;

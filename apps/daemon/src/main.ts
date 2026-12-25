import { fork } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createActivityLog,
  createFileActivityStore,
  createFileModelCache,
  createFileServerStore,
  createFileSettingsStore,
  createFileUsageStore,
  createUsageLog,
  createRemovedLog,
  createFileRemovedStore,
  storageView,
  type RuntimeProvider,
  createServerDirectory,
  resolveDataDir,
  createMetricsMonitor,
  createLinuxMetricsSource,
  createMacMetricsSource,
  createNodeMetricsSource,
  createWindowsMetricsSource,
  createNodeCommandRunner,
  createPlatform,
  createSupervisor,
  systemTrash,
  buildAssistantView,
  loadCheck,
  checkLlamaCppSettings,
  createFileProfileStore,
  createProfileLog,
  fileKey,
  machineKey,
  type LibraryModel,
  type Machine,
  LlamaCppProvider,
  LmStudioProvider,
  OllamaProvider,
} from "@reator-llm-local/core";
import {
  APP_ID,
  DEFAULT_PORT,
  DEFAULT_SETTINGS,
  type AssistantQuery,
  type ExecutionProfile,
  type LoadCheckRuntime,
  type Settings,
  languageFor,
  setLanguage,
  ShellMessage,
  tr,
} from "@reator-llm-local/shared";
import pkg from "../package.json" with { type: "json" };
import { buildServer } from "./server.ts";
import { ipcPort, shellUpdater, type ShellPort } from "./updater.ts";

/** The release version, from this package (the release workflow checks it against the tag). */
const VERSION = pkg.version;
const HOST = "127.0.0.1";
/** REATOR_LLM_LOCAL_* variables; the old LLM_LOCAL_* names still work. */
const env = (name: string) =>
  process.env[`REATOR_LLM_LOCAL_${name}`] ?? process.env[`LLM_LOCAL_${name}`];
const port = Number(env("PORT") ?? DEFAULT_PORT);
/** How long closing the server may take after the data is saved (forceCloseConnections). */
/** Where this system's metrics come from (ADR-0019); plain Node anywhere else. */
function metricsSourceFor(p: NodeJS.Platform) {
  if (p === "win32") return createWindowsMetricsSource();
  if (p === "linux") return createLinuxMetricsSource();
  if (p === "darwin") return createMacMetricsSource();
  return createNodeMetricsSource();
}

const SHUTDOWN_GRACE_MS = 3000;

// The system's language (ADR-0023). The desktop app says it, because it can ask for the display
// language; on its own, Node only knows the regional format.
const systemLanguage = languageFor(
  env("SYSTEM_LANGUAGE") ?? Intl.DateTimeFormat().resolvedOptions().locale,
);
setLanguage(systemLanguage);

// Everything that differs between Windows, Linux and macOS outside metrics and processes:
// folders, where each Runtime is installed, process names, the words the web shows (ADR-0019).
const platform = createPlatform({
  platform: process.platform,
  arch: process.arch,
  env: process.env,
  home: os.homedir(),
  tmp: os.tmpdir(),
});

// The user's choices, read by the llama.cpp Provider on every call (set by the server).
let settings: Settings = DEFAULT_SETTINGS;

// %LOCALAPPDATA%, ~/.local/share or ~/Library/Application Support, then reator-llm-local
// (moved from the old llm-local folder on first run).
const { dir: dataDir, migrated } = resolveDataDir(platform.dataBase);
if (migrated) console.log(tr(`Dados movidos para ${dataDir}`, `Data moved to ${dataDir}`));

// The fixed set of executables the Daemon may ever run or kill, plus the llama-server the
// user chose (checked to be one before it is saved).
const runner = createNodeCommandRunner(
  [
    ...platform.ollama.executables,
    ...platform.ollama.companions,
    ...platform.lmstudio.executables,
    ...platform.llamacpp.executables,
  ],
  () => (settings.llamacpp.serverPath ? [settings.llamacpp.serverPath] : []),
  platform.logDir,
  systemTrash({ dataHome: platform.dataBase, stateFile: path.join(dataDir, "trash.json") }),
);

// GPU, disk, network and per-Runtime numbers on Windows, Linux and macOS; elsewhere only CPU and RAM.
const metrics = createMetricsMonitor({
  source: metricsSourceFor(process.platform),
  runtimeIds: ["ollama", "lmstudio", "llamacpp"],
});

// What changed in the Runtimes, kept across restarts (newest 200).
const activity = createActivityLog({
  store: createFileActivityStore(path.join(dataDir, "activity.json")),
  trash: platform.host.trash,
});

// What agents spent through the Gateway (ADR-0013): numbers only, 7 days of requests.
const usage = createUsageLog({ store: createFileUsageStore(path.join(dataDir, "usage.json")) });

// Local AI servers: well-known ports of this machine + addresses the user added.
const servers = createServerDirectory({
  store: createFileServerStore(path.join(dataDir, "servers.json")),
});

// Assistente de memória (ADR-0015): what each profile did, per model file and machine.
const profileLog = createProfileLog(createFileProfileStore(path.join(dataDir, "profiles.json")));

/** The machine as the Assistente sees it: free memory from the latest metrics sample. */
async function machineNow(file: string | null): Promise<Machine> {
  const m = metrics.latest();
  const ramTotal = m?.ram.totalBytes ?? os.totalmem();
  const vramTotal = m?.gpu.vramTotalBytes ?? null;
  return {
    gpuName: m?.gpu.name ?? null,
    vramTotalBytes: vramTotal,
    vramFreeBytes:
      vramTotal !== null && m?.gpu.vramUsedBytes != null ? vramTotal - m.gpu.vramUsedBytes : null,
    ramTotalBytes: ramTotal,
    ramFreeBytes: m ? ramTotal - m.ram.usedBytes : os.freemem(),
    disk: file ? await metrics.diskKindOf(file) : null,
    unified: m?.gpu.unifiedMemory ?? platform.unifiedMemory,
  };
}
const machineKeyNow = () => {
  const m = metrics.latest();
  return machineKey({
    gpuName: m?.gpu.name ?? null,
    vramTotalBytes: m?.gpu.vramTotalBytes ?? null,
    ramTotalBytes: m?.ram.totalBytes ?? os.totalmem(),
  });
};
const keyOf = (m: LibraryModel) =>
  fileKey({ name: path.basename(m.file), sizeBytes: m.sizeBytes, mtimeMs: m.mtimeMs });
/** Estimates the Assistente showed, so a load records what was expected of it. */
const shownEstimates = new Map<string, number>();
const estimateKey = (modelId: string, p: ExecutionProfile) =>
  `${modelId}|${p.gpuLayers}|${p.cpuMoeLayers}|${p.contextSize}|${p.kvCache}`;

// llama.cpp (ADR-0014): one llama-server per loaded model, started by the Reator.
const llamacpp = new LlamaCppProvider({
  config: () => settings.llamacpp,
  candidates: platform.llamacpp.executables,
  runner,
  stateFile: path.join(dataDir, "llamacpp.json"),
  trash: platform.host.trash,
  rememberedProfile: (model) => profileLog.lastChosen(keyOf(model), machineKeyNow()),
  onLoadResult: ({ modelId, model, profile, error, chosen }) => {
    void profileLog.recordLoad(
      keyOf(model),
      machineKeyNow(),
      profile,
      error === null
        ? { ok: true, estimatedTps: shownEstimates.get(estimateKey(modelId, profile)) ?? null }
        : { ok: false, error },
      chosen,
    );
  },
});

async function assistant(q: AssistantQuery) {
  const d = await llamacpp.describe(q.modelId);
  if (!d)
    return {
      problem: tr(
        `Modelo não encontrado nas pastas do llama.cpp: ${q.modelId}`,
        `Model not found in llama.cpp's folders: ${q.modelId}`,
      ),
    };
  if (!d.summary)
    return {
      problem: tr(
        "Não foi possível ler o cabeçalho GGUF deste arquivo.",
        "Couldn't read this file's GGUF header.",
      ),
    };
  const view = await buildAssistantView({
    modelId: q.modelId,
    summary: d.summary,
    machine: await machineNow(d.model.file),
    contextSize: q.contextSize,
    kvCache: q.kvCache,
    fileKey: keyOf(d.model),
    machineKey: machineKeyNow(),
    log: profileLog,
    command: async (p) => (await llamacpp.previewCommand(q.modelId, p)) ?? "",
  });
  for (const p of view.profiles)
    shownEstimates.set(estimateKey(q.modelId, p.profile), p.tokensPerSecond);
  return view;
}

const ollama = new OllamaProvider({
  exeCandidates: platform.ollama.executables,
  trayCandidates: platform.ollama.companions,
  modelsDir: platform.ollama.modelsDir,
  runner,
  contextLimit: () => settings.context.ollama,
  unifiedMemory: platform.unifiedMemory,
  stateFile: path.join(dataDir, "ollama.json"),
});

const lmstudio = new LmStudioProvider({
  lmsCandidates: platform.lmstudio.executables,
  modelsDir: platform.lmstudio.modelsDir,
  trash: platform.host.trash,
  runner,
  contextLimit: () => settings.context.lmstudio,
});

/** Before an Ollama or LM Studio load at the context it will get: does it fit? (ADR-0017) */
async function checkLoad(runtimeId: LoadCheckRuntime, modelId: string) {
  const estimate = await (runtimeId === "ollama" ? ollama : lmstudio).contextEstimate(modelId);
  return estimate ? loadCheck(estimate, await machineNow(null)) : null;
}

const providers: RuntimeProvider[] = [ollama, lmstudio, llamacpp];

const supervisor = createSupervisor({
  providers,
  modelCache: createFileModelCache(path.join(dataDir, "cache.json")),
});

// Removidos (ADR-0016): models that left the disk, with the command that brings them back.
const removed = createRemovedLog({
  store: createFileRemovedStore(path.join(dataDir, "removed.json")),
  hint: async (runtimeId, modelId) =>
    (await providers.find((p) => p.id === runtimeId)?.modelDisk?.(modelId))?.reinstall ?? null,
});

// src/main.ts (tsx) and dist/daemon.mjs (bundle) sit at the same depth under apps/daemon.
const here = path.dirname(fileURLToPath(import.meta.url));
const webDir = env("WEB_DIR") ?? path.resolve(here, "..", "..", "web", "dist");

async function alreadyRunning(): Promise<boolean> {
  try {
    const res = await fetch(`http://${HOST}:${port}/api/health`, {
      signal: AbortSignal.timeout(1000),
    });
    const body = (await res.json()) as { app?: unknown } | null;
    return body?.app === APP_ID;
  } catch {
    return false;
  }
}

let supervisorStarted = false;

/**
 * Who can update this Reator (ADR-0024): the desktop app (a utility process has `parentPort`,
 * ADR-0009), the starter of `npm start` (Node's IPC), or, for a built Daemon started by hand, a
 * starter it opens beside itself, which prepares the new version but can't restart the Daemon.
 */
function updaterPort(): ShellPort | null {
  const electron = (process as { parentPort?: ShellPort }).parentPort;
  if (electron) return electron;
  if (process.send) return ipcPort(process);
  const starter = path.join(here, "starter.mjs");
  if (path.basename(import.meta.url) !== "daemon.mjs" || !existsSync(starter)) return null;
  // It ends by itself when the channel closes with this process.
  return ipcPort(fork(starter, ["--beside"]));
}

async function main() {
  const updates = updaterPort();
  const app = await buildServer({
    supervisor,
    systemLanguage,
    host: platform.host,
    metrics,
    activity,
    servers,
    settings: createFileSettingsStore(path.join(dataDir, "settings.json")),
    usage,
    removed,
    storage: () =>
      storageView({
        providers,
        snapshot: () => supervisor.getSnapshot(),
        removed: () => removed.list(),
      }),
    upstreamFor: (runtimeId, modelId) =>
      runtimeId === llamacpp.id ? llamacpp.baseUrlFor(modelId) : null,
    checkLlamaCpp: (s) => checkLlamaCppSettings(s),
    assistant,
    loadCheck: checkLoad,
    onSettings: (next) => {
      const changed = JSON.stringify(next.llamacpp) !== JSON.stringify(settings.llamacpp);
      settings = next;
      // New executable or folders: detect and list llama.cpp again now, not in 30 s.
      if (changed && supervisorStarted) void supervisor.rescan(llamacpp.id);
    },
    ...(updates && { updater: shellUpdater(updates) }),
    webDir,
    port,
    version: VERSION,
  });
  try {
    await app.listen({ host: HOST, port });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EADDRINUSE") {
      if (await alreadyRunning()) {
        console.log(
          tr(
            `reator-llm-local já está rodando em http://${HOST}:${port}`,
            `reator-llm-local is already running at http://${HOST}:${port}`,
          ),
        );
        process.exit(0);
      }
      console.error(
        tr(
          `A porta ${port} está ocupada por outro programa. Libere-a ou defina REATOR_LLM_LOCAL_PORT.`,
          `Port ${port} is in use by another program. Free it or set REATOR_LLM_LOCAL_PORT.`,
        ),
      );
      process.exit(1);
    }
    throw err;
  }
  await activity.start();
  await usage.start();
  await removed.start();
  await profileLog.start();
  await supervisor.start();
  supervisorStarted = true;
  // Baseline after detection, so a restart doesn't log "ligado" for what was already on.
  activity.observe(supervisor.getSnapshot().runtimes);
  removed.observe(supervisor.getSnapshot().runtimes);
  supervisor.subscribe((e) => {
    if (e.type === "snapshot") {
      activity.observe(e.snapshot.runtimes);
      removed.observe(e.snapshot.runtimes);
    }
    // Deleted or downloaded again by the user (ADR-0016): Histórico and Removidos.
    if (e.type === "deleted") {
      activity.recordDisk({
        kind: "deleted",
        runtimeId: e.runtimeId,
        modelId: e.modelId,
        model: e.model,
        sizeBytes: e.model.sizeBytes,
      });
      removed.recordDeleted({
        runtimeId: e.runtimeId,
        modelId: e.modelId,
        sizeBytes: e.model.sizeBytes,
        reinstall: e.reinstall,
      });
    }
    if (e.type === "pulled") {
      activity.recordDisk({
        kind: "pulled",
        runtimeId: e.runtimeId,
        modelId: e.modelId,
        model: e.model,
        sizeBytes: e.model?.sizeBytes ?? null,
      });
    }
    // Recovered (ADR-0016): the Histórico says how; Removidos drops it when it is listed again.
    if (e.type === "recovered") {
      activity.recordDisk({
        kind: "recovered",
        how: e.how,
        runtimeId: e.runtimeId,
        modelId: e.modelId,
        model: e.model,
        sizeBytes: e.model?.sizeBytes ?? null,
      });
    }
    // A Teste de modelo measured a llama.cpp profile: the Assistente shows it next time.
    if (e.type === "test" && e.runtimeId === llamacpp.id && e.result.tokensPerSecond) {
      const profile = llamacpp.profileOf(e.modelId);
      const tps = e.result.tokensPerSecond;
      if (profile && e.result.outcome === "ok") {
        void llamacpp.describe(e.modelId).then((d) => {
          if (d) void profileLog.recordSpeed(keyOf(d.model), machineKeyNow(), profile, tps);
        });
      }
    }
  });
  // Busy time per loaded model comes from the Runtime processes' GPU/CPU.
  metrics.subscribe((m) => activity.observeUsage(m.runtimes));
  metrics.start();
  await servers.start();
  console.log(
    tr(
      `reator-llm-local ouvindo em http://${HOST}:${port}`,
      `reator-llm-local listening on http://${HOST}:${port}`,
    ),
  );
  if (!existsSync(webDir))
    console.log(
      tr(
        `(UI não encontrada em ${webDir}; rode npm run build)`,
        `(UI not found in ${webDir}; run npm run build)`,
      ),
    );

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    // Runtimes keep running: the Daemon going away is not "stop".
    metrics.stop();
    servers.stop();
    await supervisor.dispose();
    await activity.flush();
    await usage.flush();
    await removed.flush();
    // The data is on disk; a connection that still won't close must not keep the Daemon alive.
    setTimeout(() => {
      console.error(
        tr(
          `O Daemon não fechou as conexões em ${SHUTDOWN_GRACE_MS / 1000} s; encerrando assim mesmo.`,
          `The Daemon didn't close its connections in ${SHUTDOWN_GRACE_MS / 1000} s; exiting anyway.`,
        ),
      );
      process.exit(0);
    }, SHUTDOWN_GRACE_MS);
    await app.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
  // The starter swaps the version, or is gone: Windows has no SIGTERM to ask with.
  if (process.send) {
    process.on("message", (m) => {
      const parsed = ShellMessage.safeParse(m);
      if (parsed.success && parsed.data.type === "shutdown") void shutdown();
    });
    process.on("disconnect", () => void shutdown());
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

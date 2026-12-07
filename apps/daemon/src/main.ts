import { existsSync, readdirSync } from "node:fs";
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
  createServerDirectory,
  resolveDataDir,
  createMetricsMonitor,
  createNodeMetricsSource,
  createWindowsMetricsSource,
  createNodeCommandRunner,
  createSupervisor,
  checkLlamaCppSettings,
  LlamaCppProvider,
  llamaServerExe,
  LmStudioProvider,
  OllamaProvider,
} from "@reator-llm-local/core";
import { APP_ID, DEFAULT_PORT, DEFAULT_SETTINGS, type Settings } from "@reator-llm-local/shared";
import { buildServer } from "./server.ts";

const VERSION = "0.1.0";
const HOST = "127.0.0.1";
/** REATOR_LLM_LOCAL_* variables; the old LLM_LOCAL_* names still work. */
const env = (name: string) =>
  process.env[`REATOR_LLM_LOCAL_${name}`] ?? process.env[`LLM_LOCAL_${name}`];
const port = Number(env("PORT") ?? DEFAULT_PORT);
const home = os.homedir();
const localAppData = process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");

function readdirSafe(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** Known install locations first, then every PATH entry. */
function candidates(known: string[], exe: string): string[] {
  const fromPath = (process.env.PATH ?? "")
    .split(path.delimiter)
    .filter(Boolean)
    .map((dir) => path.join(dir, exe));
  return [...new Set([...known, ...fromPath].map((p) => path.resolve(p)))];
}

const ollamaExes = candidates(
  [path.join(localAppData, "Programs", "Ollama", "ollama.exe")],
  "ollama.exe",
);
const lmsExes = candidates([path.join(home, ".lmstudio", "bin", "lms.exe")], "lms.exe");
// llama.cpp installed with winget (`winget install ggml.llamacpp`) or anywhere on PATH.
const wingetPackages = path.join(localAppData, "Microsoft", "WinGet", "Packages");
const llamaServerExes = candidates(
  [
    path.join(localAppData, "Microsoft", "WinGet", "Links", llamaServerExe()),
    // winget puts the package folder on the user's PATH, which a running shell doesn't see yet.
    ...readdirSafe(wingetPackages)
      .filter((d) => d.toLowerCase().startsWith("ggml.llamacpp_"))
      .map((d) => path.join(wingetPackages, d, llamaServerExe())),
  ],
  llamaServerExe(),
);

// The user's choices, read by the llama.cpp Provider on every call (set by the server).
let settings: Settings = DEFAULT_SETTINGS;

// The fixed set of executables the Daemon may ever run or kill, plus the llama-server the
// user chose (checked to be one before it is saved).
const runner = createNodeCommandRunner(
  [
    ...ollamaExes,
    ...ollamaExes.map((p) => path.join(path.dirname(p), "ollama app.exe")),
    ...lmsExes,
    ...llamaServerExes,
  ],
  () => (settings.llamacpp.serverPath ? [settings.llamacpp.serverPath] : []),
);

// Windows gets GPU/VRAM and per-process numbers; elsewhere only CPU and RAM.
const metrics = createMetricsMonitor({
  source: process.platform === "win32" ? createWindowsMetricsSource() : createNodeMetricsSource(),
  runtimeIds: ["ollama", "lmstudio", "llamacpp"],
});

// %LOCALAPPDATA%\\reator-llm-local (moved from the old llm-local folder on first run).
const { dir: dataDir, migrated } = resolveDataDir(localAppData);
if (migrated) console.log(`Dados movidos para ${dataDir}`);

// What changed in the Runtimes, kept across restarts (newest 200).
const activity = createActivityLog({
  store: createFileActivityStore(path.join(dataDir, "activity.json")),
});

// What agents spent through the Gateway (ADR-0013): numbers only, 7 days of requests.
const usage = createUsageLog({ store: createFileUsageStore(path.join(dataDir, "usage.json")) });

// Local AI servers: well-known ports of this machine + addresses the user added.
const servers = createServerDirectory({
  store: createFileServerStore(path.join(dataDir, "servers.json")),
});

// llama.cpp (ADR-0014): one llama-server per loaded model, started by the Reator.
const llamacpp = new LlamaCppProvider({
  config: () => settings.llamacpp,
  candidates: llamaServerExes,
  runner,
  stateFile: path.join(dataDir, "llamacpp.json"),
});

const supervisor = createSupervisor({
  providers: [
    new OllamaProvider({
      exeCandidates: ollamaExes,
      modelsDir: process.env.OLLAMA_MODELS ?? path.join(home, ".ollama", "models"),
      runner,
    }),
    new LmStudioProvider({
      lmsCandidates: lmsExes,
      modelsDir: path.join(home, ".lmstudio", "models"),
      runner,
    }),
    llamacpp,
  ],
  modelCache: createFileModelCache(path.join(dataDir, "cache.json")),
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

async function main() {
  const app = await buildServer({
    supervisor,
    metrics,
    activity,
    servers,
    settings: createFileSettingsStore(path.join(dataDir, "settings.json")),
    usage,
    upstreamFor: (runtimeId, modelId) =>
      runtimeId === llamacpp.id ? llamacpp.baseUrlFor(modelId) : null,
    checkLlamaCpp: (s) => checkLlamaCppSettings(s),
    onSettings: (next) => {
      const changed = JSON.stringify(next.llamacpp) !== JSON.stringify(settings.llamacpp);
      settings = next;
      // New executable or folders: detect and list llama.cpp again now, not in 30 s.
      if (changed && supervisorStarted) void supervisor.rescan(llamacpp.id);
    },
    webDir,
    port,
    version: VERSION,
  });
  try {
    await app.listen({ host: HOST, port });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EADDRINUSE") {
      if (await alreadyRunning()) {
        console.log(`reator-llm-local já está rodando em http://${HOST}:${port}`);
        process.exit(0);
      }
      console.error(
        `A porta ${port} está ocupada por outro programa. Libere-a ou defina REATOR_LLM_LOCAL_PORT.`,
      );
      process.exit(1);
    }
    throw err;
  }
  await activity.start();
  await usage.start();
  await supervisor.start();
  supervisorStarted = true;
  // Baseline after detection, so a restart doesn't log "ligado" for what was already on.
  activity.observe(supervisor.getSnapshot().runtimes);
  supervisor.subscribe((e) => {
    if (e.type === "snapshot") activity.observe(e.snapshot.runtimes);
  });
  // Busy time per loaded model comes from the Runtime processes' GPU/CPU.
  metrics.subscribe((m) => activity.observeUsage(m.runtimes));
  metrics.start();
  await servers.start();
  console.log(`reator-llm-local ouvindo em http://${HOST}:${port}`);
  if (!existsSync(webDir)) console.log(`(UI não encontrada em ${webDir}; rode npm run build)`);

  const shutdown = async () => {
    // Runtimes keep running: the Daemon going away is not "stop".
    metrics.stop();
    servers.stop();
    await supervisor.dispose();
    await activity.flush();
    await usage.flush();
    await app.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

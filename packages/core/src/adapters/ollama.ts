import { ActionCancelledError } from "../errors.ts";
import { access, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  OllamaModelName,
  tr,
  type ModelKind,
  type ModelTestEvent,
  type ModelTestResult,
  type RuntimeService,
} from "@reator-llm-local/shared";
import type { CommandRunner } from "../command-runner.ts";
import { kvBytes } from "../assistant/plan.ts";
import { readGgufSummary } from "../gguf/summary.ts";
import { answers, deleteJson, getJson, postJson, postNdjson, waitFor } from "../http.ts";
import {
  failedResult,
  ollamaChatTest,
  ollamaEmbedTest,
  ollamaKeepAlive,
  type ChatTestOptions,
  type EmbedTestOptions,
  type TestClock,
} from "../model-test.ts";
import type {
  Detection,
  LoadedInstanceInfo,
  ModelDisk,
  ModelInfo,
  ProviderStatus,
  PullProgress,
  RuntimeProvider,
} from "../provider.ts";

export interface OllamaProviderOptions {
  /** Default http://127.0.0.1:11434 */
  baseUrl?: string;
  /** Candidate paths of the ollama executable, first existing wins. */
  exeCandidates: string[];
  /**
   * The tray / menu bar app's executables (Platform.ollama.companions, ADR-0019), ended with
   * the server when Ollama was started outside the Reator: it would start the server again.
   * Default: `ollama app.exe` next to each candidate (Windows).
   */
  trayCandidates?: string[];
  /** Usually ~/.ollama/models (or $OLLAMA_MODELS). */
  modelsDir: string;
  runner: CommandRunner;
  timeouts?: Partial<{ probeMs: number; startMs: number; stopMs: number; loadMs: number }>;
  pollIntervalMs?: number;
  /** Teste de modelo: time limit and clock (tests shorten them). */
  testClock?: TestClock;
  /**
   * The user's context limit (ADR-0017), read when the Reator starts Ollama: null = each model
   * its own maximum. Ollama started by someone else keeps its own setting.
   */
  contextLimit?: () => number | null;
  /**
   * Where the `ollama serve` the Reator started is remembered (pid and context), so a Daemon
   * restarted while Ollama runs still knows it is its own and stops only that process.
   */
  stateFile?: string;
  /**
   * CPU and GPU share one memory (ADR-0020): Ollama's "VRAM" is then plain memory, so the
   * loaded models report only their total.
   */
  unifiedMemory?: boolean;
  /** Whether a pid still runs (tests replace it). */
  isAlive?: (pid: number) => boolean;
}

const pidAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * OLLAMA_CONTEXT_LENGTH for "no limit": Ollama gives each model the smaller of this and the
 * model's own maximum (checked with `ollama ps` on 0.32: nomic-embed-text got its 2048).
 */
export const OLLAMA_NO_LIMIT = 1_048_576;

/** How long a service check is reused: it lists processes (and runs launchctl on macOS). */
const SERVICE_TTL_MS = 30_000;
/** What `ollama serve` says when something already listens on its port. */
const PORT_TAKEN = /\bbind: |address already in use/i;

interface TagsResponse {
  models: {
    name: string;
    size: number;
    details?: { family?: string; parameter_size?: string; quantization_level?: string };
    capabilities?: string[];
  }[];
}

interface PsResponse {
  models: {
    name: string;
    size: number;
    size_vram?: number;
    expires_at?: string;
    context_length?: number;
  }[];
}

interface Manifest {
  config?: { digest: string; size: number };
  layers?: { mediaType?: string; digest?: string; size: number }[];
}

/** What loading a model costs at the context Ollama will give it (ADR-0017). */
export interface OllamaContextEstimate {
  /** The context Ollama will use: the smaller of its setting and the model's maximum. */
  contextLength: number;
  maxContext: number;
  /** The model's weights (its GGUF blob). */
  weightsBytes: number;
  /** Its KV cache at that context (f16, Ollama's default). */
  kvBytes: number;
}

interface PullLine {
  status?: string;
  total?: number;
  completed?: number;
  error?: string;
}

/** "llama3" and "llama3:latest" are one model in Ollama. */
const fullName = (id: string) => (/:[^/]*$/.test(id) ? id : `${id}:latest`);

interface ConfigBlob {
  model_family?: string;
  model_type?: string;
  file_type?: string;
}

/** keep_alive: -1 gives an expiry centuries away; treat it as "never". */
const NEVER_AFTER_YEAR = 2200;

const kindFromCapabilities = (caps: string[] | undefined): ModelKind => {
  if (!caps) return "unknown";
  if (caps.includes("embedding")) return "embedding";
  if (caps.includes("completion")) return "chat";
  return "unknown";
};

/** manifests/<host>/<namespace>/<name>/<tag> → the name Ollama shows. */
export function manifestPathToModelId(parts: string[]): string | null {
  if (parts.length !== 4) return null;
  const [host, ns, name, tag] = parts;
  if (host === "registry.ollama.ai") {
    return ns === "library" ? `${name}:${tag}` : `${ns}/${name}:${tag}`;
  }
  return `${host}/${ns}/${name}:${tag}`;
}

export class OllamaProvider implements RuntimeProvider {
  readonly id = "ollama";
  readonly displayName = "Ollama";
  /** Deleting and downloading go through Ollama's API (ADR-0016). */
  readonly diskNeedsRunning = true;

  private readonly base: string;
  private readonly t: { probeMs: number; startMs: number; stopMs: number; loadMs: number };
  private readonly trays: string[];
  /** The system service that runs the Ollama found up (ADR-0019), checked now and then. */
  private service: { value: RuntimeService | null; at: number } | null = null;
  private readonly pollMs: number;
  private exePath: string | null = null;
  /** The `ollama serve` this Daemon started, if any. */
  /** The `ollama serve` the Reator started; `adopted` when a previous Daemon started it. */
  private own: { pid: number | undefined; killedByUs: boolean; adopted?: boolean } | null = null;
  /** The state file was read already (once per Daemon). */
  private stateRead = false;
  /** OLLAMA_CONTEXT_LENGTH of the `ollama serve` the Reator started; null = unknown. */
  private startedContext: number | null = null;
  private crash: ProviderStatus["crash"] = null;

  constructor(private readonly opts: OllamaProviderOptions) {
    this.trays =
      opts.trayCandidates ??
      opts.exeCandidates.map((f) => path.win32.join(path.win32.dirname(f), "ollama app.exe"));
    this.base = (opts.baseUrl ?? "http://127.0.0.1:11434").replace(/\/$/, "");
    this.t = {
      probeMs: 1500,
      // Cold start does GPU discovery before opening the port: ~40 s observed on ROCm.
      startMs: 90_000,
      stopMs: 15_000,
      loadMs: 180_000,
      ...opts.timeouts,
    };
    this.pollMs = opts.pollIntervalMs ?? 250;
  }

  async detect(): Promise<Detection> {
    for (const candidate of this.opts.exeCandidates) {
      try {
        await access(candidate);
        this.exePath = candidate;
        return { installed: true, path: candidate };
      } catch {
        // try next
      }
    }
    this.exePath = null;
    return { installed: false, path: null };
  }

  private isUp = () => answers(`${this.base}/api/version`, this.t.probeMs);

  /** Writes (or, with null, removes) the pid and context of the Ollama the Reator started. */
  private async saveState(pid: number | null) {
    const file = this.opts.stateFile;
    if (!file) return;
    try {
      if (pid === null) await unlink(file);
      else {
        // Written beside it and renamed over it, so a reader never sees half a file.
        const tmp = `${file}.${process.pid}.tmp`;
        await writeFile(tmp, JSON.stringify({ pid, context: this.startedContext }));
        await rename(tmp, file).catch(async (err: unknown) => {
          await unlink(tmp).catch(() => {});
          throw err;
        });
      }
    } catch {
      // a convenience: without it a restarted Daemon only treats Ollama as started elsewhere
    }
  }

  /** A previous Daemon started this Ollama and its process still runs: it is ours. */
  private async adopt() {
    if (this.own || this.stateRead || !this.opts.stateFile) return;
    let text: string;
    try {
      text = await readFile(this.opts.stateFile, "utf8");
    } catch (err) {
      // No file: nothing to adopt. Any other error (Windows keeps the file locked while an
      // antivirus scans it, say) is passing: read it again next time instead of forgetting it.
      if ((err as NodeJS.ErrnoException).code === "ENOENT") this.stateRead = true;
      return;
    }
    this.stateRead = true;
    let s: { pid?: unknown; context?: unknown } | null = null;
    try {
      s = JSON.parse(text) as { pid?: unknown; context?: unknown };
    } catch {
      // not ours to make sense of: removed below
    }
    const alive = this.opts.isAlive ?? pidAlive;
    if (typeof s?.pid === "number" && Number.isInteger(s.pid) && s.pid > 0 && alive(s.pid)) {
      this.own = { pid: s.pid, killedByUs: false, adopted: true };
      this.startedContext = typeof s.context === "number" ? s.context : null;
      return;
    }
    await this.saveState(null);
  }

  async status(): Promise<ProviderStatus> {
    if (!(await this.isUp())) {
      this.service = null;
      return { running: false, externallyStarted: false, instances: [], crash: this.crash };
    }
    await this.adopt();
    const service = this.own ? null : await this.serviceNow();
    this.crash = null;
    let instances: LoadedInstanceInfo[] = [];
    try {
      const ps = await getJson<PsResponse>(`${this.base}/api/ps`, this.t.probeMs);
      instances = ps.models.map((m) => {
        const vram = this.opts.unifiedMemory ? null : (m.size_vram ?? null);
        const expires =
          m.expires_at && new Date(m.expires_at).getFullYear() < NEVER_AFTER_YEAR
            ? m.expires_at
            : null;
        return {
          modelId: m.name,
          totalBytes: m.size,
          vramBytes: vram,
          ramBytes: vram === null ? null : Math.max(0, m.size - vram),
          expiresAt: expires,
          contextLength: m.context_length ?? null,
        };
      });
    } catch {
      // API up but /api/ps failed: report running without instances
    }
    return {
      running: true,
      externallyStarted: this.own === null,
      instances,
      crash: null,
      service,
    };
  }

  async listModels(): Promise<ModelInfo[]> {
    if (await this.isUp()) {
      try {
        const tags = await getJson<TagsResponse>(`${this.base}/api/tags`, 5000);
        return tags.models.map((m) => ({
          id: m.name,
          sizeBytes: m.size,
          family: m.details?.family || null,
          parameterSize: m.details?.parameter_size || null,
          quantization: m.details?.quantization_level || null,
          kind: kindFromCapabilities(m.capabilities),
        }));
      } catch {
        // fall back to disk
      }
    }
    return this.listFromDisk();
  }

  private async listFromDisk(): Promise<ModelInfo[]> {
    const root = path.join(this.opts.modelsDir, "manifests");
    let files: string[];
    try {
      files = (await readdir(root, { recursive: true, withFileTypes: true }))
        .filter((d) => d.isFile())
        .map((d) => path.join(d.parentPath, d.name));
    } catch {
      return [];
    }
    const models: ModelInfo[] = [];
    for (const file of files) {
      const id = manifestPathToModelId(path.relative(root, file).split(path.sep));
      if (!id) continue;
      try {
        const manifest = JSON.parse(await readFile(file, "utf8")) as Manifest;
        const size =
          (manifest.layers ?? []).reduce((s, l) => s + l.size, 0) + (manifest.config?.size ?? 0);
        let config: ConfigBlob = {};
        if (manifest.config?.digest) {
          const blob = path.join(
            this.opts.modelsDir,
            "blobs",
            manifest.config.digest.replace(":", "-"),
          );
          config = JSON.parse(await readFile(blob, "utf8").catch(() => "{}")) as ConfigBlob;
        }
        models.push({
          id,
          sizeBytes: size,
          family: config.model_family || null,
          parameterSize: config.model_type || null,
          quantization: config.file_type || null,
          kind: "unknown",
        });
      } catch {
        // unreadable manifest: skip it
      }
    }
    return models.sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Every manifest on disk: model id → the digests and sizes of its blobs. */
  private async manifests(): Promise<Map<string, Map<string, number>>> {
    const root = path.join(this.opts.modelsDir, "manifests");
    const out = new Map<string, Map<string, number>>();
    let files: string[];
    try {
      files = (await readdir(root, { recursive: true, withFileTypes: true }))
        .filter((d) => d.isFile())
        .map((d) => path.join(d.parentPath, d.name));
    } catch {
      return out;
    }
    for (const file of files) {
      const id = manifestPathToModelId(path.relative(root, file).split(path.sep));
      if (!id) continue;
      try {
        const m = JSON.parse(await readFile(file, "utf8")) as Manifest;
        const blobs = new Map<string, number>();
        for (const b of [...(m.layers ?? []), ...(m.config ? [m.config] : [])]) {
          if (b.digest) blobs.set(b.digest, b.size);
        }
        out.set(id, blobs);
      } catch {
        // unreadable manifest: skip it
      }
    }
    return out;
  }

  /**
   * Weights and KV cache of a load at the context this Ollama will use (ADR-0017), from the
   * model's own GGUF blob; null when unknown: an Ollama started elsewhere (its setting isn't
   * known), a model not on disk, or a header that doesn't say its maximum.
   */
  async contextEstimate(modelId: string): Promise<OllamaContextEstimate | null> {
    await this.adopt();
    if (!this.own || this.startedContext === null) return null;
    if (!OllamaModelName.safeParse(modelId).success) return null;
    const root = path.join(this.opts.modelsDir, "manifests");
    const parts = fullName(modelId).replace(/:/, "/").split("/");
    const candidates = [
      path.join(root, ...parts),
      path.join(root, "registry.ollama.ai", ...parts),
      path.join(root, "registry.ollama.ai", "library", ...parts),
    ];
    for (const file of candidates) {
      if (path.relative(root, file).split(path.sep).includes("..")) continue;
      let manifest: Manifest;
      try {
        manifest = JSON.parse(await readFile(file, "utf8")) as Manifest;
      } catch {
        continue;
      }
      const layer = manifest.layers?.find(
        (l) => l.mediaType === "application/vnd.ollama.image.model",
      );
      if (!layer?.digest) return null;
      const blob = path.join(this.opts.modelsDir, "blobs", layer.digest.replace(":", "-"));
      const s = await readGgufSummary(blob).catch(() => null);
      if (!s?.contextLength) return null;
      const contextLength = Math.min(this.startedContext, s.contextLength);
      return {
        contextLength,
        maxContext: s.contextLength,
        weightsBytes: layer.size,
        kvBytes: kvBytes(s, contextLength, "f16"),
      };
    }
    return null;
  }

  modelDirs(): string[] {
    return [this.opts.modelsDir];
  }

  async modelDisk(modelId: string): Promise<ModelDisk | null> {
    const all = await this.manifests();
    const mine = all.get(fullName(modelId));
    let freed: number | null = null;
    if (mine) {
      // Blobs another model also uses stay on the disk.
      const shared = new Set<string>();
      for (const [id, blobs] of all) {
        if (id === fullName(modelId)) continue;
        for (const d of blobs.keys()) shared.add(d);
      }
      freed = [...mine].reduce((s, [d, size]) => (shared.has(d) ? s : s + size), 0);
    }
    return {
      dir: this.opts.modelsDir,
      freedBytes: freed,
      reinstall: { command: `ollama pull ${modelId}`, repo: null, guessed: false },
    };
  }

  /** `ollama rm`, through the API: Ollama keeps the blobs other models still use. */
  async deleteModel(modelId: string): Promise<void> {
    await deleteJson(`${this.base}/api/delete`, { model: modelId }, 60_000);
  }

  /** `ollama pull`, through the API, reporting the bytes of the layer in progress. */
  async pullModel(
    modelId: string,
    signal: AbortSignal,
    onProgress: (p: PullProgress) => void,
  ): Promise<void> {
    try {
      let done = false;
      for await (const line of postNdjson<PullLine>(
        `${this.base}/api/pull`,
        { model: modelId, stream: true },
        signal,
      )) {
        if (line.error) throw new Error(line.error);
        if (line.status === "success") done = true;
        onProgress({
          completed: line.completed ?? 0,
          total: line.total ?? 0,
          status: line.status ?? "",
        });
      }
      if (!done)
        throw new Error(
          tr(
            "O download terminou sem confirmação do Ollama.",
            "The download ended without Ollama's confirmation.",
          ),
        );
    } catch (err) {
      // What was downloaded stays with Ollama, which resumes it next time.
      if (signal.aborted) throw new ActionCancelledError();
      throw err;
    }
  }

  /**
   * OLLAMA_CONTEXT_LENGTH for the `ollama serve` the Reator starts: the user's limit, else no
   * limit, unless the user set the variable themselves and left the limit at "máximo".
   */
  private contextEnv(): Record<string, string> {
    const limit = this.opts.contextLimit?.() ?? null;
    if (limit === null && process.env.OLLAMA_CONTEXT_LENGTH) return {};
    return { OLLAMA_CONTEXT_LENGTH: String(limit ?? OLLAMA_NO_LIMIT) };
  }

  async start(signal?: AbortSignal): Promise<void> {
    const exe = this.exePath ?? (await this.detect()).path;
    if (!exe) throw new Error(tr("Ollama não encontrado.", "Ollama not found."));
    this.crash = null;
    const env = this.contextEnv();
    const ctx = Number(env.OLLAMA_CONTEXT_LENGTH ?? process.env.OLLAMA_CONTEXT_LENGTH);
    this.startedContext = Number.isInteger(ctx) && ctx > 0 ? ctx : null;
    const child = await this.opts.runner.spawn(exe, ["serve"], { env });
    const own = { pid: child.pid, killedByUs: false };
    this.own = own;
    this.stateRead = true;
    await this.saveState(child.pid ?? null);

    let exitedEarly: string | null = null;
    void child.exited.then(({ code, stderrTail }) => {
      if (this.own === own) {
        this.own = null;
        void this.saveState(null);
      }
      if (own.killedByUs) return;
      const tail = stderrTail.trim().split(/\r?\n/).slice(-5).join("\n");
      const how =
        code === null
          ? tr("fechou", "closed")
          : tr(`saiu com código ${code}`, `exited with code ${code}`);
      const message = `ollama serve ${how}${tail ? `: ${tail}` : ""}`;
      exitedEarly = message;
      if (code !== 0) this.crash = { message };
    });

    const up = await waitFor(async () => exitedEarly !== null || (await this.isUp()), {
      timeoutMs: this.t.startMs,
      intervalMs: this.pollMs,
      signal,
    });
    if (signal?.aborted) {
      // "Cancelar": take down only the process this start spawned (and its children).
      own.killedByUs = true;
      if (child.pid) await this.opts.runner.killTree(child.pid);
      if (this.own === own) this.own = null;
      throw new ActionCancelledError();
    }
    if (exitedEarly) {
      // Another Ollama took the port first (its own app, just installed or opened, starts a server
      // too). "On" is the API answering (ADR-0003), so wait for that one: it isn't ours.
      const taken = PORT_TAKEN.test(exitedEarly);
      const other =
        taken &&
        (await waitFor(this.isUp, {
          timeoutMs: this.t.startMs,
          intervalMs: this.pollMs,
          signal,
        }));
      if (signal?.aborted) throw new ActionCancelledError();
      if (!other) throw new Error(exitedEarly);
      return;
    }
    if (!up) {
      own.killedByUs = true;
      if (child.pid) await this.opts.runner.killTree(child.pid);
      throw new Error(
        tr(
          `Ollama não respondeu em ${this.t.startMs / 1000}s.`,
          `Ollama didn't answer in ${this.t.startMs / 1000}s.`,
        ),
      );
    }
  }

  /** The service running Ollama now, if any; one check per SERVICE_TTL_MS. */
  private async serviceNow(): Promise<RuntimeService | null> {
    if (this.service && Date.now() - this.service.at < SERVICE_TTL_MS) return this.service.value;
    const value = await this.opts.runner.serviceOf(this.opts.exeCandidates).catch(() => null);
    this.service = { value, at: Date.now() };
    return value;
  }

  async stop(): Promise<void> {
    const down = () =>
      waitFor(async () => !(await this.isUp()), {
        timeoutMs: this.t.stopMs,
        intervalMs: this.pollMs,
      });

    await this.adopt();
    if (this.own?.pid) {
      const own = this.own;
      own.killedByUs = true;
      // Adopted: not our child any more, so end that pid only if it still is Ollama's server.
      if (own.adopted) {
        const exe = this.exePath ?? (await this.detect()).path ?? this.opts.exeCandidates[0]!;
        await this.opts.runner.killPid(own.pid!, exe);
      } else await this.opts.runner.killTree(own.pid!);
      this.own = null;
      await this.saveState(null);
      if (await down()) return;
    }
    // A system service is the system's to stop (ADR-0019); the button is off, this is the guard.
    this.service = null;
    const service = await this.serviceNow();
    if (service) throw new Error(serviceStopRefusal(service));
    // Started externally (or something respawned it): the tray app restarts the server, so
    // end it first, then every server process (by full path on Linux and macOS).
    await this.opts.runner.killAll([...this.trays, ...this.opts.exeCandidates]);
    if (!(await down()))
      throw new Error(
        tr(
          `Ollama ainda responde após ${this.t.stopMs / 1000}s.`,
          `Ollama still answers after ${this.t.stopMs / 1000}s.`,
        ),
      );
  }

  async load(modelId: string, signal?: AbortSignal): Promise<void> {
    try {
      await this.setKeepAlive(modelId, -1, signal);
    } catch (err) {
      if (!signal?.aborted) throw err;
      // "Cancelar": Ollama may finish loading anyway; ask it to drop the model from memory.
      // Only memory is touched, never the model files.
      await this.setKeepAlive(modelId, 0).catch(() => {});
      throw new ActionCancelledError();
    }
  }

  async unload(modelId: string): Promise<void> {
    await this.setKeepAlive(modelId, 0);
  }

  /** The keep_alive that leaves the model as it is, or a reason not to test it. */
  private async keepAliveFor(modelId: string): Promise<number | string> {
    try {
      return (
        (await ollamaKeepAlive(this.base, modelId)) ??
        tr("O modelo não está na memória.", "The model isn't in memory.")
      );
    } catch {
      return tr("O Ollama não respondeu.", "Ollama didn't answer.");
    }
  }

  async *testModel(modelId: string, opts: ChatTestOptions): AsyncIterable<ModelTestEvent> {
    const keepAlive = await this.keepAliveFor(modelId);
    if (typeof keepAlive === "string") {
      yield { type: "result", result: failedResult("chat", keepAlive) };
      return;
    }
    yield* ollamaChatTest(this.base, modelId, { ...opts, keepAlive }, this.opts.testClock);
  }

  async testEmbedding(modelId: string, opts: EmbedTestOptions): Promise<ModelTestResult> {
    const keepAlive = await this.keepAliveFor(modelId);
    if (typeof keepAlive === "string") return failedResult("embedding", keepAlive);
    return ollamaEmbedTest(this.base, modelId, { ...opts, keepAlive }, this.opts.testClock);
  }

  /** keep_alive -1 = stay loaded until unloaded (ADR-0003); 0 = unload now. */
  private async setKeepAlive(modelId: string, keepAlive: number, signal?: AbortSignal) {
    const models = await this.listModels();
    const kind = models.find((m) => m.id === modelId)?.kind;
    if (kind === "embedding") {
      await postJson(
        `${this.base}/api/embed`,
        { model: modelId, input: [], keep_alive: keepAlive },
        this.t.loadMs,
        signal,
      );
    } else {
      await postJson(
        `${this.base}/api/generate`,
        { model: modelId, keep_alive: keepAlive },
        this.t.loadMs,
        signal,
      );
    }
  }
}

/** Why the Reator won't switch off a Runtime a service runs (ADR-0019). */
export function serviceStopRefusal(s: RuntimeService): string {
  const by =
    s.manager === "launchd" ? tr("pelo launchd", "by launchd") : tr("pelo systemd", "by systemd");
  return tr(
    `O Ollama roda como serviço do sistema (${s.name}, ${by}); o Reator não desliga serviços.`,
    `Ollama runs as a system service (${s.name}, ${by}); the Reator doesn't stop services.`,
  );
}

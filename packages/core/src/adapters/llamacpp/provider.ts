import { access, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { samePath } from "../../paths.ts";
import {
  ExecutionProfile,
  type ModelTestEvent,
  type ModelTestResult,
  tr,
} from "@reator-llm-local/shared";
import type { CommandRunner } from "../../command-runner.ts";
import { ActionCancelledError } from "../../errors.ts";
import { waitFor } from "../../http.ts";
import {
  openAiChatTest,
  openAiEmbedTest,
  type ChatTestOptions,
  type EmbedTestOptions,
  type TestClock,
} from "../../model-test.ts";
import type {
  Detection,
  LoadedInstanceInfo,
  LoadOptions,
  ModelDisk,
  ModelInfo,
  ProviderStatus,
  RuntimeProvider,
} from "../../provider.ts";
import { buildLlamaServerArgs, defaultProfile, formatCommand } from "./args.ts";
import { splitParts, type GgufSummary } from "../../gguf/summary.ts";
import { downloadFromHf } from "../../hf-download.ts";
import { inTrash, LIXEIRA, type TrashWords } from "../../trash/index.ts";
import type { RecycledFile } from "../../recycle-bin.ts";
import { ggufReinstall } from "../../reinstall.ts";
import {
  createSummaryCache,
  fileForId,
  parameterLabel,
  scanLibrary,
  type LibraryModel,
} from "./library.ts";

export interface LlamaCppConfig {
  /** The llama-server the user chose; null = the first of `candidates` that exists. */
  serverPath: string | null;
  modelDirs: string[];
}

export interface LlamaCppProviderOptions {
  /** Read on every call: the settings may change while the Daemon runs. */
  config: () => LlamaCppConfig;
  /** Where to look when the user chose none (PATH, the winget folder). */
  candidates: string[];
  runner: CommandRunner;
  /** Processes this Daemon started, kept across restarts (llamacpp.json in the data folder). */
  stateFile: string;
  /** Ports for the processes, inclusive. Default 4400–4499. */
  ports?: [number, number];
  timeouts?: Partial<{
    probeMs: number;
    /** load waits this, plus `loadPerGbMs` per GB of the model file. */
    loadBaseMs: number;
    loadPerGbMs: number;
    stopMs: number;
    detectMs: number;
  }>;
  pollIntervalMs?: number;
  testClock?: TestClock;
  /** What the system calls its trash; default "Lixeira". */
  trash?: TrashWords;
  /** Tests replace the free-port check. */
  isPortFree?: (port: number) => Promise<boolean>;
  /**
   * A load ended (not cancelled): the Assistente de memória keeps what each profile did
   * (ADR-0015). Errors thrown here are ignored.
   */
  onLoadResult?: (r: {
    modelId: string;
    model: LibraryModel;
    profile: ExecutionProfile;
    error: string | null;
    /** The profile came with the Ação (picked in the Assistente), not from the default. */
    chosen: boolean;
  }) => void;
  /**
   * The profile a plain load uses: the last one the user picked that worked here, else the
   * default (the model's maximum context, ADR-0017).
   */
  rememberedProfile?: (model: LibraryModel) => ExecutionProfile | null;
}

/** One llama-server this Daemon started. */
interface Running {
  modelId: string;
  file: string;
  pid: number;
  port: number;
  profile: ExecutionProfile;
  exe: string;
  startedAt: string;
  /** Answered /health once: from then on, its going away is a crash. */
  ready: boolean;
}

const HOST = "127.0.0.1";

/** Plain-language reason from what llama-server (or Windows) printed. */
export function explainFailure(text: string): string {
  if (/Controle de Aplicativo|Application Control|spawn UNKNOWN/i.test(text)) {
    return blockedMessage();
  }
  if (
    /out of memory|OutOfDeviceMemory|failed to allocate|unable to allocate|cannot allocate|not enough memory/i.test(
      text,
    )
  ) {
    return tr(
      "Sem memória para este perfil: tente um mais econômico.",
      "Not enough memory for this profile: try a more frugal one.",
    );
  }
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const important = lines.filter((l) => /error|failed|erro/i.test(l));
  const pick = (important.length ? important : lines).slice(-3).join(" · ");
  return (
    pick ||
    tr("o llama-server terminou sem dizer por quê.", "llama-server ended without saying why.")
  );
}

export const blockedMessage = () =>
  tr(
    "O Windows bloqueou este llama-server (Controle Inteligente de Aplicativos): o build não é assinado. Aponte um build assinado em Configurar, como o que vem com o LM Studio.",
    "Windows blocked this llama-server (Smart App Control): the build isn't signed. Point to a signed build in Configure, such as the one that ships with LM Studio.",
  );

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

function portIsFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = createServer();
    srv.once("error", () => resolve(false));
    srv.listen(port, HOST, () => srv.close(() => resolve(true)));
  });
}

/**
 * llama.cpp's llama-server, one process per loaded model (ADR-0014). The Reator only manages
 * the processes it started; other llama-servers on this machine are none of its business.
 */
export class LlamaCppProvider implements RuntimeProvider {
  readonly id = "llamacpp";
  readonly displayName = "llama.cpp";
  readonly processPerModel = true;

  private readonly t: {
    probeMs: number;
    loadBaseMs: number;
    loadPerGbMs: number;
    stopMs: number;
    detectMs: number;
  };
  private readonly pollMs: number;
  private readonly ports: [number, number];
  private readonly summaries = createSummaryCache();
  private exe: string | null = null;
  /** The executable checked last, and what checking it found. */
  private checked: { exe: string; mtimeMs: number; error: string | null } | null = null;
  private running: Running[] | null = null;
  private library: LibraryModel[] = [];
  /** Models whose process is being started or ended right now (not a crash). */
  private readonly busy = new Set<string>();
  private crash: ProviderStatus["crash"] = null;

  constructor(private readonly opts: LlamaCppProviderOptions) {
    this.t = {
      probeMs: 1500,
      loadBaseMs: 60_000,
      loadPerGbMs: 5_000,
      stopMs: 15_000,
      detectMs: 20_000,
      ...opts.timeouts,
    };
    this.pollMs = opts.pollIntervalMs ?? 250;
    this.ports = opts.ports ?? [4400, 4499];
  }

  /* ---- processes this Daemon started ---- */

  private async loadState(): Promise<Running[]> {
    if (this.running) return this.running;
    try {
      const text = await readFile(this.opts.stateFile, "utf8");
      const data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as unknown;
      this.running = Array.isArray(data)
        ? (data as Running[]).filter(
            (r) =>
              typeof r?.modelId === "string" &&
              Number.isInteger(r.pid) &&
              Number.isInteger(r.port) &&
              ExecutionProfile.safeParse(r.profile).success,
          )
        : [];
    } catch {
      this.running = [];
    }
    return this.running;
  }

  private async saveState(): Promise<void> {
    const list = this.running ?? [];
    await mkdir(path.dirname(this.opts.stateFile), { recursive: true });
    const tmp = `${this.opts.stateFile}.tmp`;
    await writeFile(tmp, JSON.stringify(list, null, 1));
    await rename(tmp, this.opts.stateFile);
  }

  private async forget(modelId: string): Promise<void> {
    const list = await this.loadState();
    this.running = list.filter((r) => r.modelId !== modelId);
    await this.saveState();
  }

  private base(r: { port: number }) {
    return `http://${HOST}:${r.port}`;
  }

  /** "ready" (200), "loading" (503 while it reads the model), or "down". */
  private async health(r: { port: number }): Promise<"ready" | "loading" | "down"> {
    try {
      const res = await fetch(`${this.base(r)}/health`, {
        signal: AbortSignal.timeout(this.t.probeMs),
      });
      await res.body?.cancel();
      return res.ok ? "ready" : res.status === 503 ? "loading" : "down";
    } catch {
      return "down";
    }
  }

  /** Whatever answers on the port serves this model's file (not a stranger on a reused port). */
  private async servesFile(r: Running): Promise<boolean> {
    try {
      const res = await fetch(`${this.base(r)}/props`, {
        signal: AbortSignal.timeout(this.t.probeMs),
      });
      if (!res.ok) return false;
      const props = (await res.json()) as { model_path?: unknown };
      return typeof props.model_path === "string" && samePath(props.model_path, r.file);
    } catch {
      return false;
    }
  }

  private logTail(r: Running): Promise<string> {
    return readFile(this.opts.runner.logFile(r.exe, logName(r.port)), "utf8")
      .then((t) => t.slice(-2000))
      .catch(() => "");
  }

  /* ---- RuntimeProvider ---- */

  async detect(): Promise<Detection> {
    const { serverPath } = this.opts.config();
    const candidates = serverPath ? [serverPath] : this.opts.candidates;
    let found: string | null = null;
    for (const c of candidates) {
      if (await exists(c)) {
        found = c;
        break;
      }
    }
    this.exe = found;
    if (!found) {
      this.checked = null;
      return { installed: false, path: null };
    }
    const mtimeMs = (await stat(found).catch(() => null))?.mtimeMs ?? 0;
    if (!this.checked || this.checked.exe !== found || this.checked.mtimeMs !== mtimeMs) {
      // Once per executable: does Windows let it run? (`--list-devices` only lists GPUs.)
      const r = await this.opts.runner.run(found, ["--list-devices"], {
        timeoutMs: this.t.detectMs,
      });
      const error =
        r.spawnError === "UNKNOWN" || /Controle de Aplicativo|Application Control/i.test(r.stderr)
          ? blockedMessage()
          : r.spawnError
            ? tr(
                `Não foi possível executar o llama-server (${r.spawnError}).`,
                `Couldn't run llama-server (${r.spawnError}).`,
              )
            : null;
      this.checked = { exe: found, mtimeMs, error };
    }
    return { installed: true, path: found, error: this.checked.error };
  }

  async status(): Promise<ProviderStatus> {
    const list = await this.loadState();
    const instances: LoadedInstanceInfo[] = [];
    let changed = false;
    for (const r of [...list]) {
      if (this.busy.has(r.modelId)) continue;
      const h = await this.health(r);
      if (h === "ready" && (await this.servesFile(r))) {
        if (!r.ready) {
          r.ready = true;
          changed = true;
        }
        instances.push({
          modelId: r.modelId,
          totalBytes: null,
          vramBytes: null,
          ramBytes: null,
          expiresAt: null,
          contextLength: r.profile.contextSize,
        });
        continue;
      }
      if (h === "loading") continue;
      // Gone (or a stranger on its port): it is not ours any more.
      this.running = (this.running ?? []).filter((x) => x !== r);
      changed = true;
      if (r.ready) {
        const why = explainFailure(await this.logTail(r));
        this.crash = { message: `${r.modelId}: ${why}` };
      }
    }
    if (changed) await this.saveState();
    if (instances.length > 0) this.crash = null;
    return {
      running: instances.length > 0,
      externallyStarted: false,
      instances,
      crash: instances.length > 0 ? null : this.crash,
    };
  }

  async listModels(): Promise<ModelInfo[]> {
    this.library = await scanLibrary(this.opts.config().modelDirs);
    const out: ModelInfo[] = [];
    for (const m of this.library) {
      const s = await this.summaries(m);
      out.push({
        id: m.id,
        sizeBytes: m.sizeBytes,
        family: s?.architecture ?? null,
        parameterSize: s ? parameterLabel(s.parameters) : null,
        quantization: s?.quantization ?? null,
        kind: s ? (s.embedding ? "embedding" : "chat") : "unknown",
      });
    }
    return out;
  }

  /** The library entry of a model id, scanning again if it isn't known yet. */
  async modelFile(modelId: string): Promise<LibraryModel | null> {
    let m = this.library.find((x) => x.id === modelId);
    if (!m) {
      this.library = await scanLibrary(this.opts.config().modelDirs);
      m = this.library.find((x) => x.id === modelId);
    }
    return m ?? null;
  }

  modelDirs(): string[] {
    return this.opts.config().modelDirs;
  }

  /** The model's files and the `hf download` that brings them back (ADR-0016). */
  async modelDisk(modelId: string, repo?: string): Promise<ModelDisk | null> {
    const d = await this.describe(modelId);
    if (!d) return null;
    const files = splitParts(d.model.file) ?? [d.model.file];
    return {
      dir: path.dirname(d.model.file),
      freedBytes: d.model.sizeBytes,
      reinstall: ggufReinstall(files, d.summary?.source, repo),
    };
  }

  /**
   * To the Recycle Bin, every part of it (ADR-0016). Only a file this Provider listed from the
   * user's folders, never one a llama-server of the Reator is serving.
   */
  async deleteModel(modelId: string): Promise<void> {
    const model = await this.modelFile(modelId);
    if (!model)
      throw new Error(
        tr(
          `Modelo não encontrado nas pastas do llama.cpp: ${modelId}`,
          `Model not found in llama.cpp's folders: ${modelId}`,
        ),
      );
    if ((await this.loadState()).some((r) => r.modelId === modelId)) {
      throw new Error(
        tr(`Descarregue ${modelId} antes de apagar.`, `Unload ${modelId} before deleting it.`),
      );
    }
    await this.opts.runner.recycle(splitParts(model.file) ?? [model.file]);
    this.library = this.library.filter((m) => m.id !== modelId);
  }

  /** The files a removed model had, and which of them wait in the Recycle Bin. */
  private async recoverPlan(modelId: string) {
    const dirs = this.opts.config().modelDirs;
    const first = fileForId(dirs, modelId);
    if (!first)
      throw new Error(
        tr(
          `Não é um modelo das pastas do llama.cpp: ${modelId}`,
          `Not a model from llama.cpp's folders: ${modelId}`,
        ),
      );
    const files = splitParts(first) ?? [first];
    const bin = await this.opts.runner.recycled(dirs);
    const inBin = new Map<string, RecycledFile>();
    for (const f of files) {
      // Newest deletion first: the copy deleted last is the one to bring back.
      const hit = bin.find((b) => samePath(b.original, f));
      if (hit) inBin.set(f, hit);
    }
    return { files, inBin };
  }

  async recoveryOf(modelId: string, repo?: string): Promise<"recycle" | "download" | null> {
    const plan = await this.recoverPlan(modelId).catch(() => null);
    if (!plan) return null;
    if (plan.inBin.size === plan.files.length) return "recycle";
    return repo ? "download" : null;
  }

  /**
   * Brings a removed model back (ADR-0016): every part from the Recycle Bin, else the missing
   * parts downloaded from `repo`. Never over an existing file.
   */
  async recoverModel(
    modelId: string,
    o: {
      repo?: string;
      signal: AbortSignal;
      onProgress: (p: { completed: number; total: number; status: string }) => void;
    },
  ): Promise<"recycle" | "download"> {
    const { files, inBin } = await this.recoverPlan(modelId);
    for (const f of files) {
      if (await stat(f).catch(() => null)) {
        throw new Error(
          tr(
            `Já existe ${path.basename(f)} na pasta: o modelo já está no disco.`,
            `${path.basename(f)} is already in the folder: the model is on the disk.`,
          ),
        );
      }
    }
    const missing = files.filter((f) => !inBin.has(f));
    if (missing.length > 0 && !o.repo) {
      throw new Error(
        tr(
          `Os arquivos não estão ${inTrash(this.opts.trash ?? LIXEIRA)} e não há repositório do Hugging Face para baixar.`,
          `The files aren't ${inTrash(this.opts.trash ?? LIXEIRA)} and there is no Hugging Face repository to download from.`,
        ),
      );
    }
    // Download first: if it fails or is cancelled, nothing came out of the Recycle Bin.
    if (missing.length > 0) {
      await downloadFromHf({
        repo: o.repo!,
        targets: missing,
        signal: o.signal,
        onProgress: o.onProgress,
      });
    }
    if (inBin.size > 0) await this.opts.runner.unrecycle([...inBin.values()]);
    this.library = await scanLibrary(this.opts.config().modelDirs);
    return missing.length > 0 ? "download" : "recycle";
  }

  /** A model and its GGUF summary (null when the header can't be read). */
  async describe(
    modelId: string,
  ): Promise<{ model: LibraryModel; summary: GgufSummary | null } | null> {
    const model = await this.modelFile(modelId);
    return model ? { model, summary: await this.summaries(model) } : null;
  }

  /**
   * The command a load with this profile would run, for the user to see and copy: the same
   * builder as load, on the port that is free now.
   */
  async previewCommand(modelId: string, profile: ExecutionProfile): Promise<string | null> {
    const model = await this.modelFile(modelId);
    const exe = this.exe ?? (await this.detect()).path;
    if (!model || !exe) return null;
    const port = await this.freePort().catch(() => this.ports[0]);
    return formatCommand(
      exe,
      buildLlamaServerArgs(profile, { modelFile: model.file, alias: modelId, port }),
    );
  }

  /** The profile a loaded (or loading) model runs with. */
  profileOf(modelId: string): ExecutionProfile | null {
    return (this.running ?? []).find((x) => x.modelId === modelId)?.profile ?? null;
  }

  /** Where a loaded model answers (the Gateway and the Teste de modelo), or null. */
  baseUrlFor(modelId: string): string | null {
    const r = (this.running ?? []).find((x) => x.modelId === modelId && x.ready);
    return r ? this.base(r) : null;
  }

  private async freePort(): Promise<number> {
    const taken = new Set((await this.loadState()).map((r) => r.port));
    const check = this.opts.isPortFree ?? portIsFree;
    for (let p = this.ports[0]; p <= this.ports[1]; p++) {
      if (!taken.has(p) && (await check(p))) return p;
    }
    throw new Error(`Nenhuma porta livre entre ${this.ports[0]} e ${this.ports[1]}.`);
  }

  start(): Promise<void> {
    return Promise.reject(
      new Error(
        tr("O llama.cpp liga ao carregar um modelo.", "llama.cpp starts when a model is loaded."),
      ),
    );
  }

  async load(modelId: string, signal?: AbortSignal, options?: LoadOptions): Promise<void> {
    const exe = this.exe ?? (await this.detect()).path;
    if (!exe) throw new Error(tr("llama-server não encontrado.", "llama-server not found."));
    if (this.checked?.error) throw new Error(this.checked.error);
    const model = await this.modelFile(modelId);
    if (!model)
      throw new Error(
        tr(
          `Modelo não encontrado nas pastas: ${modelId}`,
          `Model not found in the folders: ${modelId}`,
        ),
      );
    const list = await this.loadState();
    if (list.some((r) => r.modelId === modelId))
      throw new Error(tr(`${modelId} já está carregado.`, `${modelId} is already loaded.`));

    const summary = await this.summaries(model);
    const profile =
      options?.profile ??
      this.opts.rememberedProfile?.(model) ??
      defaultProfile(summary?.contextLength ?? null);
    const port = await this.freePort();
    const args = buildLlamaServerArgs(profile, { modelFile: model.file, alias: modelId, port });

    const report = (error: string | null) => {
      try {
        this.opts.onLoadResult?.({
          modelId,
          model,
          profile,
          error,
          chosen: options?.profile !== undefined,
        });
      } catch {
        // the log is a convenience; a load never fails because of it
      }
    };

    this.busy.add(modelId);
    try {
      const spawned = await this.opts.runner.spawn(exe, args, { logName: logName(port) });
      if (!spawned.pid) {
        const { stderrTail } = await spawned.exited;
        const why = explainFailure(stderrTail);
        report(why);
        throw new Error(why);
      }
      const entry: Running = {
        modelId,
        file: model.file,
        pid: spawned.pid,
        port,
        profile,
        exe,
        startedAt: new Date().toISOString(),
        ready: false,
      };
      this.running = [...list, entry];
      await this.saveState();

      const kill = async () => {
        await this.opts.runner.killPid(entry.pid, exe).catch(() => {});
        await this.forget(modelId);
      };

      const exit: { tail: string | null } = { tail: null };
      void spawned.exited.then(({ stderrTail }) => {
        exit.tail = stderrTail;
      });
      const limitMs = this.t.loadBaseMs + (model.sizeBytes / 1e9) * this.t.loadPerGbMs;
      const ready = await waitFor(
        async () => exit.tail !== null || (await this.health(entry)) === "ready",
        { timeoutMs: limitMs, intervalMs: this.pollMs, signal },
      );
      if (signal?.aborted) {
        // "Cancelar": end the process and free its memory. The model file is never touched.
        await kill();
        throw new ActionCancelledError();
      }
      if (exit.tail !== null) {
        await this.forget(modelId);
        const tail = exit.tail || (await this.logTail(entry));
        const why = explainFailure(tail);
        report(why);
        throw new Error(why);
      }
      if (!ready) {
        await kill();
        const why = tr(
          `O llama-server não respondeu em ${Math.round(limitMs / 1000)} s.`,
          `llama-server didn't answer in ${Math.round(limitMs / 1000)} s.`,
        );
        report(why);
        throw new Error(why);
      }
      entry.ready = true;
      await this.saveState();
      this.crash = null;
      report(null);
    } finally {
      this.busy.delete(modelId);
    }
  }

  async unload(modelId: string): Promise<void> {
    const r = (await this.loadState()).find((x) => x.modelId === modelId);
    if (!r) return;
    this.busy.add(modelId);
    try {
      await this.opts.runner.killPid(r.pid, r.exe);
      const down = await waitFor(async () => (await this.health(r)) === "down", {
        timeoutMs: this.t.stopMs,
        intervalMs: this.pollMs,
      });
      if (!down)
        throw new Error(
          tr(
            `O llama-server de ${modelId} ainda responde.`,
            `The llama-server of ${modelId} still answers.`,
          ),
        );
      await this.forget(modelId);
    } finally {
      this.busy.delete(modelId);
    }
  }

  async stop(): Promise<void> {
    const list = [...(await this.loadState())];
    const failures: string[] = [];
    for (const r of list) {
      await this.unload(r.modelId).catch((e: unknown) =>
        failures.push(e instanceof Error ? e.message : String(e)),
      );
    }
    if (failures.length) throw new Error(failures.join(" · "));
  }

  testModel(modelId: string, opts: ChatTestOptions): AsyncIterable<ModelTestEvent> {
    const base = this.baseUrlFor(modelId);
    if (!base) return notLoaded();
    return openAiChatTest(base, modelId, opts, this.opts.testClock);
  }

  testEmbedding(modelId: string, opts: EmbedTestOptions): Promise<ModelTestResult> {
    const base = this.baseUrlFor(modelId);
    if (!base)
      return Promise.reject(
        new Error(tr("O modelo não está na memória.", "The model isn't in memory.")),
      );
    return openAiEmbedTest(base, modelId, opts, this.opts.testClock);
  }
}

const logName = (port: number) => `llama-server-${port}`;

/** A test stream that fails at once: the model has no server (the Supervisor checks first). */
function notLoaded(): AsyncIterable<ModelTestEvent> {
  return {
    [Symbol.asyncIterator]: () => ({
      next: () =>
        Promise.reject(
          new Error(tr("O modelo não está na memória.", "The model isn't in memory.")),
        ),
    }),
  };
}

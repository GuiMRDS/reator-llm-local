import { ActionCancelledError } from "../errors.ts";
import { access, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { pathKey, samePath } from "../paths.ts";
import type { ModelKind, ModelTestEvent, ModelTestResult } from "@reator-llm-local/shared";
import type { CommandRunner } from "../command-runner.ts";
import { kvBytes } from "../assistant/plan.ts";
import type { ContextCost } from "../assistant/load-check.ts";
import { readGgufSummary, splitParts } from "../gguf/summary.ts";
import { answers, getJson, waitFor } from "../http.ts";
import {
  openAiChatTest,
  openAiEmbedTest,
  type ChatTestOptions,
  type EmbedTestOptions,
  type TestClock,
} from "../model-test.ts";
import { inTrash, LIXEIRA, type TrashWords } from "../trash/index.ts";
import type {
  Detection,
  LoadedInstanceInfo,
  ModelDisk,
  ModelInfo,
  ProviderStatus,
  RuntimeProvider,
} from "../provider.ts";
import { tr } from "@reator-llm-local/shared";

export interface LmStudioProviderOptions {
  /** Default http://127.0.0.1:1234 */
  baseUrl?: string;
  /** Candidate paths of lms.exe, first existing wins. */
  lmsCandidates: string[];
  /** Usually ~/.lmstudio/models */
  modelsDir: string;
  runner: CommandRunner;
  timeouts?: Partial<{ probeMs: number; startMs: number; stopMs: number; loadMs: number }>;
  pollIntervalMs?: number;
  /** Teste de modelo: time limit and clock (tests shorten them). */
  testClock?: TestClock;
  /** The user's context limit (ADR-0017): null = each model its own maximum. */
  contextLimit?: () => number | null;
  /** What the system calls its trash; default "Lixeira". */
  trash?: TrashWords;
}

/** REST v1 (LM Studio ≥ 0.4). Parsed defensively: fields may be missing. */
interface V1Models {
  models: {
    key: string;
    type?: string;
    architecture?: string;
    params_string?: string;
    size_bytes?: number;
    quantization?: { name?: string } | string;
    loaded_instances?: { id: string }[];
    max_context_length?: number;
    /** "gguf" | "mlx" | null */
    format?: string | null;
  }[];
}

/** REST v0 (beta, LM Studio 0.3.x). */
interface V0Models {
  data: {
    id: string;
    type?: string;
    arch?: string;
    quantization?: string;
    state?: string;
    max_context_length?: number;
    /** "gguf" | "mlx" */
    compatibility_type?: string;
  }[];
}

interface Listing {
  models: ModelInfo[];
  loaded: string[];
}

const kindFromType = (t: string | undefined): ModelKind => {
  if (!t) return "unknown";
  if (t.startsWith("embedding")) return "embedding";
  if (t === "llm" || t === "vlm") return "chat";
  return "unknown";
};

/** "Qwen3-8B-Q4_K_M.gguf" → "Q4_K_M" */
export function quantizationFromFileName(file: string): string | null {
  const m = /[.-](I?Q\d[A-Z0-9_]*|F16|BF16|F32)(?:-\d+-of-\d+)?\.gguf$/i.exec(file);
  return m ? m[1]!.toUpperCase() : null;
}

/**
 * LM Studio. Observation never goes through `lms`, because every `lms` command wakes the
 * LM Studio service (ADR-0003). `lms` is used only for Actions.
 */
export class LmStudioProvider implements RuntimeProvider {
  readonly id = "lmstudio";
  readonly displayName = "LM Studio";

  private readonly base: string;
  private readonly t: { probeMs: number; startMs: number; stopMs: number; loadMs: number };
  private readonly pollMs: number;
  private lmsPath: string | null = null;
  /** Each model's own maximum context, from LM Studio's listing. */
  private readonly maxContext = new Map<string, number>();
  /** What the API says of each model it lists: its size and file format (no path). */
  private readonly listed = new Map<string, { sizeBytes: number | null; format: string | null }>();

  constructor(private readonly opts: LmStudioProviderOptions) {
    this.base = (opts.baseUrl ?? "http://127.0.0.1:1234").replace(/\/$/, "");
    this.t = { probeMs: 1500, startMs: 90_000, stopMs: 15_000, loadMs: 180_000, ...opts.timeouts };
    this.pollMs = opts.pollIntervalMs ?? 500;
  }

  private get port() {
    return new URL(this.base).port || "1234";
  }

  async detect(): Promise<Detection> {
    for (const candidate of this.opts.lmsCandidates) {
      try {
        await access(candidate);
        this.lmsPath = candidate;
        return { installed: true, path: candidate };
      } catch {
        // try next
      }
    }
    this.lmsPath = null;
    return { installed: false, path: null };
  }

  private rememberMax(id: string, max: number | undefined) {
    if (typeof max === "number" && max > 0) this.maxContext.set(id, max);
  }

  /** The context `lms load` asks for; null = none given (LM Studio's own default). */
  private loadContext(modelId: string): number | null {
    const max = this.maxContext.get(modelId) ?? null;
    const limit = this.opts.contextLimit?.() ?? null;
    return limit === null ? max : max === null ? limit : Math.min(limit, max);
  }

  /**
   * `--context-length` (ADR-0017): the user's limit (never above the model's maximum), else the
   * model's maximum; nothing when neither is known (LM Studio's own default).
   */
  contextArgs(modelId: string): string[] {
    const ctx = this.loadContext(modelId);
    return ctx === null ? [] : ["--context-length", String(ctx)];
  }

  /**
   * What a load costs at the context `lms load` will ask for (ADR-0017): the GGUF's weights and
   * its KV cache (f16, LM Studio's default). Null when unknown: an MLX model, no context to
   * ask for, or no single GGUF that is surely this model's.
   */
  async contextEstimate(modelId: string): Promise<ContextCost | null> {
    const ctx = this.loadContext(modelId);
    if (ctx === null) return null;
    const parts = await this.ggufOf(modelId);
    if (!parts) return null;
    const s = await readGgufSummary(parts[0]!).catch(() => null);
    if (!s?.contextLength) return null;
    let weightsBytes = 0;
    for (const p of parts) weightsBytes += (await stat(p).catch(() => null))?.size ?? 0;
    const contextLength = Math.min(ctx, s.contextLength);
    return { contextLength, weightsBytes, kvBytes: kvBytes(s, contextLength, "f16") };
  }

  /**
   * The parts of the one GGUF a model loads. A model listed from the disk is its own file; one
   * listed by the API (a key, without its path) is the only GGUF in the models folder of
   * exactly the size the API gives. Anything less certain is null.
   */
  private async ggufOf(modelId: string): Promise<string[] | null> {
    const one = (files: string[]) => {
      const sets = new Map(files.map((f) => [(splitParts(f) ?? [f])[0]!, splitParts(f) ?? [f]]));
      return sets.size === 1 ? [...sets.values()][0]! : null;
    };
    const own = await this.filesOf(modelId);
    if (own.length > 0) return one(own);
    const api = this.listed.get(modelId);
    if (!api || api.format?.toLowerCase() === "mlx" || !api.sizeBytes) return null;
    const bySet = new Map<string, { parts: string[]; size: number }>();
    for (const m of await this.listFromDisk()) {
      const file = path.join(this.opts.modelsDir, ...m.id.split("/"));
      const parts = splitParts(file) ?? [file];
      const set = bySet.get(parts[0]!) ?? { parts, size: 0 };
      set.size += m.sizeBytes ?? 0;
      bySet.set(parts[0]!, set);
    }
    const same = [...bySet.values()].filter((v) => v.size === api.sizeBytes);
    return same.length === 1 ? same[0]!.parts : null;
  }

  private isUp = () => answers(`${this.base}/v1/models`, this.t.probeMs);

  /** Models + which are loaded, from the REST API (v1, falling back to v0). Null if down. */
  private async listOnline(): Promise<Listing | null> {
    try {
      const v1 = await getJson<V1Models>(`${this.base}/api/v1/models`, 5000);
      if (Array.isArray(v1?.models)) {
        for (const m of v1.models) {
          this.rememberMax(m.key, m.max_context_length);
          this.listed.set(m.key, { sizeBytes: m.size_bytes ?? null, format: m.format ?? null });
        }
        return {
          models: v1.models.map((m) => ({
            id: m.key,
            sizeBytes: m.size_bytes ?? null,
            family: m.architecture ?? null,
            parameterSize: m.params_string ?? null,
            quantization:
              (typeof m.quantization === "string" ? m.quantization : m.quantization?.name) ?? null,
            kind: kindFromType(m.type),
          })),
          loaded: v1.models.filter((m) => (m.loaded_instances ?? []).length > 0).map((m) => m.key),
        };
      }
    } catch {
      // try v0
    }
    try {
      const v0 = await getJson<V0Models>(`${this.base}/api/v0/models`, 5000);
      if (Array.isArray(v0?.data)) {
        for (const m of v0.data) {
          this.rememberMax(m.id, m.max_context_length);
          this.listed.set(m.id, { sizeBytes: null, format: m.compatibility_type ?? null });
        }
        return {
          models: v0.data.map((m) => ({
            id: m.id,
            sizeBytes: null,
            family: m.arch ?? null,
            parameterSize: null,
            quantization: m.quantization ?? null,
            kind: kindFromType(m.type),
          })),
          loaded: v0.data.filter((m) => m.state === "loaded").map((m) => m.id),
        };
      }
    } catch {
      // down or unknown API
    }
    return null;
  }

  async status(): Promise<ProviderStatus> {
    if (!(await this.isUp())) {
      return { running: false, externallyStarted: false, instances: [], crash: null };
    }
    const listing = await this.listOnline();
    const instances: LoadedInstanceInfo[] = (listing?.loaded ?? []).map((modelId) => ({
      modelId,
      // LM Studio's REST API doesn't report memory per instance.
      totalBytes: null,
      vramBytes: null,
      ramBytes: null,
      expiresAt: null,
    }));
    // The server is always LM Studio's own process; the Daemon never owns it.
    return { running: true, externallyStarted: true, instances, crash: null };
  }

  async listModels(): Promise<ModelInfo[]> {
    if (await this.isUp()) {
      const listing = await this.listOnline();
      if (listing) return listing.models;
    }
    return this.listFromDisk();
  }

  modelDirs(): string[] {
    return [this.opts.modelsDir];
  }

  /**
   * The weight files of a model: its own file when listed from the disk
   * ("publisher/repo/file.gguf"), or every .gguf in "<publisher>/<repo>" when listed by
   * LM Studio's API (its key). Only files inside the models folder.
   */
  private async filesOf(modelId: string): Promise<string[]> {
    const root = path.resolve(this.opts.modelsDir);
    const target = path.resolve(root, ...modelId.split("/"));
    const rel = path.relative(root, target);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return [];
    const isWeights = (n: string) => {
      const l = n.toLowerCase();
      return l.endsWith(".gguf") && !l.startsWith("mmproj");
    };
    if (isWeights(target)) {
      return (await stat(target).catch(() => null))?.isFile() ? [target] : [];
    }
    const entries = await readdir(target, { withFileTypes: true }).catch(() => []);
    return entries
      .filter((d) => d.isFile() && isWeights(d.name))
      .map((d) => path.join(target, d.name));
  }

  async modelDisk(modelId: string): Promise<ModelDisk | null> {
    const files = await this.filesOf(modelId);
    if (files.length === 0) return null;
    let size = 0;
    for (const f of files) size += (await stat(f).catch(() => null))?.size ?? 0;
    const rel = path.relative(this.opts.modelsDir, files[0]!).split(path.sep);
    const repo = rel.length >= 3 ? `${rel[0]}/${rel[1]}` : null;
    return {
      dir: path.dirname(files[0]!),
      freedBytes: size,
      reinstall: { command: repo ? `lms get ${repo}` : null, repo, guessed: false },
    };
  }

  /** The model's files to the Recycle Bin (ADR-0016); LM Studio drops it from its list. */
  async deleteModel(modelId: string): Promise<void> {
    const files = await this.filesOf(modelId);
    if (files.length === 0)
      throw new Error(
        tr(`Arquivo do modelo não encontrado: ${modelId}`, `Model file not found: ${modelId}`),
      );
    await this.opts.runner.recycle(files);
  }

  /**
   * The removed model's files waiting in the Recycle Bin: its own file, or every weights file
   * of "<publisher>/<repo>" (the newest deletion of each). LM Studio models come back only from
   * the Recycle Bin: without the files, the names to download aren't known (`lms get` instead).
   */
  private async recycledOf(modelId: string) {
    const root = path.resolve(this.opts.modelsDir);
    const target = path.resolve(root, ...modelId.split("/"));
    const rel = path.relative(root, target);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return [];
    const bin = await this.opts.runner.recycled([root]);
    const mine = target.toLowerCase().endsWith(".gguf")
      ? bin.filter((b) => samePath(b.original, target))
      : bin.filter(
          (b) =>
            samePath(path.dirname(b.original), target) &&
            !path.basename(b.original).toLowerCase().startsWith("mmproj"),
        );
    const seen = new Set<string>();
    return mine.filter((b) => {
      const k = pathKey(b.original);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  async recoveryOf(modelId: string): Promise<"recycle" | null> {
    return (await this.recycledOf(modelId).catch(() => [])).length > 0 ? "recycle" : null;
  }

  /** Back from the Recycle Bin (ADR-0016); never over an existing file. */
  async recoverModel(modelId: string): Promise<"recycle"> {
    const files = await this.recycledOf(modelId);
    if (files.length === 0) {
      throw new Error(
        tr(
          `Os arquivos não estão ${inTrash(this.opts.trash ?? LIXEIRA)}. Use o comando para baixar de novo.`,
          `The files aren't ${inTrash(this.opts.trash ?? LIXEIRA)}. Use the command to download them again.`,
        ),
      );
    }
    await this.opts.runner.unrecycle(files);
    return "recycle";
  }

  /** ~/.lmstudio/models/<publisher>/<repo>/<file>.gguf → one Model per weights file. */
  private async listFromDisk(): Promise<ModelInfo[]> {
    let entries;
    try {
      entries = await readdir(this.opts.modelsDir, { recursive: true, withFileTypes: true });
    } catch {
      return [];
    }
    const models: ModelInfo[] = [];
    for (const d of entries) {
      if (!d.isFile() || !d.name.toLowerCase().endsWith(".gguf")) continue;
      if (d.name.toLowerCase().startsWith("mmproj")) continue; // vision projector, not a model
      const full = path.join(d.parentPath, d.name);
      const rel = path.relative(this.opts.modelsDir, full).split(path.sep);
      if (rel.length < 3) continue;
      const size = await stat(full)
        .then((s) => s.size)
        .catch(() => null);
      models.push({
        id: rel.join("/"),
        sizeBytes: size,
        family: null,
        parameterSize: null,
        quantization: quantizationFromFileName(d.name),
        kind: d.name.toLowerCase().includes("embed") ? "embedding" : "unknown",
      });
    }
    return models.sort((a, b) => a.id.localeCompare(b.id));
  }

  private async lms(args: string[], timeoutMs: number, signal?: AbortSignal) {
    const exe = this.lmsPath ?? (await this.detect()).path;
    if (!exe) throw new Error(tr("lms (LM Studio) não encontrado.", "lms (LM Studio) not found."));
    const r = await this.opts.runner.run(exe, args, { timeoutMs, signal });
    if (signal?.aborted) throw new ActionCancelledError();
    if (r.exitCode !== 0) {
      const out = (r.stderr || r.stdout).trim().split(/\r?\n/).slice(-5).join("\n");
      throw new Error(
        out ||
          tr(
            `lms ${args.join(" ")} saiu com código ${r.exitCode}`,
            `lms ${args.join(" ")} exited with code ${r.exitCode}`,
          ),
      );
    }
  }

  async start(signal?: AbortSignal): Promise<void> {
    try {
      await this.lms(["server", "start", "--port", this.port], this.t.startMs, signal);
      const up = await waitFor(this.isUp, { timeoutMs: 10_000, intervalMs: this.pollMs, signal });
      if (signal?.aborted) throw new ActionCancelledError();
      if (!up)
        throw new Error(
          tr(
            "O servidor do LM Studio não respondeu após iniciar.",
            "LM Studio's server didn't answer after starting.",
          ),
        );
    } catch (err) {
      if (!signal?.aborted) throw err;
      // "Cancelar": the server may have come up meanwhile; switch it back off.
      await this.lms(["server", "stop"], this.t.stopMs).catch(() => {});
      throw new ActionCancelledError();
    }
  }

  async stop(): Promise<void> {
    await this.lms(["server", "stop"], this.t.stopMs);
    const down = await waitFor(async () => !(await this.isUp()), {
      timeoutMs: this.t.stopMs,
      intervalMs: this.pollMs,
    });
    if (!down)
      throw new Error(
        tr("O servidor do LM Studio ainda responde.", "LM Studio's server still answers."),
      );
  }

  async load(modelId: string, signal?: AbortSignal): Promise<void> {
    try {
      // One instance per Model: the identifier is the model key itself.
      await this.lms(
        ["load", modelId, "--identifier", modelId, ...this.contextArgs(modelId), "--yes"],
        this.t.loadMs,
        signal,
      );
    } catch (err) {
      if (!signal?.aborted) throw err;
      // "Cancelar": free whatever got into memory. Model files are never touched.
      await this.lms(["unload", modelId], this.t.loadMs).catch(() => {});
      throw new ActionCancelledError();
    }
  }

  async unload(modelId: string): Promise<void> {
    await this.lms(["unload", modelId], this.t.loadMs);
  }

  /**
   * Teste de modelo over LM Studio's OpenAI-compatible API. The Supervisor only calls it for a
   * model in LM Studio's loaded list, so LM Studio answers from memory (no JIT load).
   */
  testModel(modelId: string, opts: ChatTestOptions): AsyncIterable<ModelTestEvent> {
    return openAiChatTest(this.base, modelId, opts, this.opts.testClock);
  }

  testEmbedding(modelId: string, opts: EmbedTestOptions): Promise<ModelTestResult> {
    return openAiEmbedTest(this.base, modelId, opts, this.opts.testClock);
  }
}

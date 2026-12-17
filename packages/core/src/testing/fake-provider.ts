import path from "node:path";
import type { ModelTestEvent, ModelTestResult, RuntimeService } from "@reator-llm-local/shared";
import { ActionCancelledError } from "../errors.ts";
import type { ChatTestOptions, EmbedTestOptions } from "../model-test.ts";
import type {
  Detection,
  LoadOptions,
  LoadedInstanceInfo,
  ModelDisk,
  ModelInfo,
  ProviderStatus,
  PullProgress,
  RuntimeProvider,
} from "../provider.ts";

/** The root of this machine's paths ("C:\" on Windows, "/" elsewhere): fake folders live there. */
export const FAKE_ROOT = path.parse(process.cwd()).root;

export interface FakeProviderOptions {
  id?: string;
  displayName?: string;
  installed?: boolean;
  running?: boolean;
  models?: ModelInfo[];
  /** Like llama.cpp: no start; a load runs the model's own process, the last unload ends it. */
  processPerModel?: boolean;
  /** Like Ollama: deleting and downloading need the Runtime on. */
  diskNeedsRunning?: boolean;
  /**
   * Like llama.cpp (ADR-0016): deleted models wait in a fake Recycle Bin and "recover" brings
   * them back from it, or downloads them from a repository (holdable as "recover").
   */
  recovers?: boolean;
}

type FakeHoldable = "start" | "stop" | "load" | "unload" | "test" | "pull" | "recover";

export const fakeModel = (id: string, overrides: Partial<ModelInfo> = {}): ModelInfo => ({
  id,
  sizeBytes: 1000,
  family: "fake",
  parameterSize: "1B",
  quantization: "Q4_K_M",
  kind: "chat",
  ...overrides,
});

/**
 * In-memory Runtime. Scriptable: make actions fail, hang, or the Runtime crash/stop on its own.
 * `calls` records every Action received.
 */
export class FakeProvider implements RuntimeProvider {
  readonly id: string;
  readonly displayName: string;
  readonly processPerModel: boolean;
  /** Profiles received by load, to check what reached the Provider. */
  profiles: (LoadOptions["profile"] | undefined)[] = [];
  installed: boolean;
  running: boolean;
  externallyStarted = false;
  /** A system service runs it (ADR-0019). */
  service: RuntimeService | null = null;
  models: ModelInfo[];
  /** Fields hidden while stopped, to mimic offline listings. */
  offlineHides: (keyof ModelInfo)[] = [];
  loaded = new Map<string, LoadedInstanceInfo>();
  crash: ProviderStatus["crash"] = null;
  calls: string[] = [];
  failNext: Partial<
    Record<"start" | "stop" | "load" | "unload" | "delete" | "pull" | "recover", string>
  > = {};
  readonly diskNeedsRunning: boolean;
  /** Models deleted, in order. */
  deleted: string[] = [];
  /** Progress the next pulls report before finishing. */
  pullSteps: PullProgress[] = [
    { status: "pulling manifest", completed: 0, total: 0 },
    { status: "pulling abc", completed: 500, total: 1000 },
    { status: "success", completed: 1000, total: 1000 },
  ];
  /** What the next tests answer: tokens streamed, then the result (merged over a ✅). */
  testScript: { tokens: string[]; result?: Partial<ModelTestResult> } = { tokens: ["OK"] };
  /** Prompts received by testModel, to check what reached the Provider. */
  prompts: string[] = [];
  /** When set, the matching action waits until `release()` is called. */
  private gates = new Map<string, () => void>();
  private holds = new Set<string>();

  constructor(opts: FakeProviderOptions = {}) {
    this.id = opts.id ?? "fake";
    this.displayName = opts.displayName ?? "Fake";
    this.processPerModel = opts.processPerModel ?? false;
    this.diskNeedsRunning = opts.diskNeedsRunning ?? false;
    if (opts.recovers) this.enableRecovery();
    this.installed = opts.installed ?? true;
    this.running = opts.running ?? false;
    this.models = opts.models ?? [fakeModel("chat-1"), fakeModel("embed-1", { kind: "embedding" })];
  }

  hold(action: FakeHoldable) {
    this.holds.add(action);
  }

  release(action: FakeHoldable) {
    this.holds.delete(action);
    this.gates.get(action)?.();
    this.gates.delete(action);
  }

  /** The Runtime dies on its own (e.g. process crashed or killed outside the Daemon). */
  die(crashMessage?: string) {
    this.running = false;
    this.loaded.clear();
    this.crash = crashMessage ? { message: crashMessage } : null;
  }

  private async act(action: FakeHoldable, label: string, signal?: AbortSignal) {
    this.calls.push(label);
    // Like fetch: a signal that is already aborted fails right away.
    if (signal?.aborted && (this.holds.has(action) || action === "test")) {
      this.calls.push(`cancelled:${label}`);
      throw new ActionCancelledError();
    }
    if (this.holds.has(action)) {
      await new Promise<void>((resolve, reject) => {
        this.gates.set(action, resolve);
        // A held start/load ends early when cancelled, leaving no trace (like the real ones).
        signal?.addEventListener("abort", () => {
          this.gates.delete(action);
          this.calls.push(`cancelled:${label}`);
          reject(new ActionCancelledError());
        });
      });
    }
    if (action === "test") return;
    const fail = this.failNext[action];
    if (fail) {
      delete this.failNext[action];
      throw new Error(fail);
    }
  }

  async detect(): Promise<Detection> {
    return {
      installed: this.installed,
      path: this.installed ? path.join(FAKE_ROOT, "fake", `${this.id}.exe`) : null,
    };
  }

  async status(): Promise<ProviderStatus> {
    return {
      running: this.running,
      externallyStarted: this.running && this.externallyStarted,
      instances: this.running ? [...this.loaded.values()] : [],
      crash: this.running ? null : this.crash,
      service: this.running ? this.service : null,
    };
  }

  async listModels(): Promise<ModelInfo[]> {
    if (this.running) return this.models.map((m) => ({ ...m }));
    return this.models.map((m) => {
      const copy: ModelInfo = { ...m };
      for (const k of this.offlineHides) {
        if (k === "kind") copy.kind = "unknown";
        else if (k !== "id") copy[k] = null;
      }
      return copy;
    });
  }

  async start(signal?: AbortSignal) {
    await this.act("start", "start", signal);
    this.running = true;
    this.externallyStarted = false;
    this.crash = null;
  }

  async stop() {
    await this.act("stop", "stop");
    this.running = false;
    this.loaded.clear();
  }

  async load(modelId: string, signal?: AbortSignal, options?: LoadOptions) {
    await this.act("load", `load:${modelId}`, signal);
    this.profiles.push(options?.profile);
    if (this.processPerModel) this.running = true;
    this.loaded.set(modelId, {
      modelId,
      totalBytes: 2000,
      vramBytes: 1500,
      ramBytes: 500,
      expiresAt: null,
    });
  }

  async unload(modelId: string) {
    await this.act("unload", `unload:${modelId}`);
    this.loaded.delete(modelId);
    if (this.processPerModel && this.loaded.size === 0) this.running = false;
  }

  modelDirs(): string[] {
    return [path.join(FAKE_ROOT, "fake", this.id)];
  }

  async modelDisk(modelId: string, repo?: string): Promise<ModelDisk | null> {
    const m = this.models.find((x) => x.id === modelId);
    if (!m) return null;
    return {
      dir: path.join(FAKE_ROOT, "fake", this.id),
      freedBytes: m.sizeBytes,
      reinstall: { command: `fake get ${repo ?? modelId}`, repo: repo ?? null, guessed: false },
    };
  }

  async deleteModel(modelId: string): Promise<void> {
    this.calls.push(`delete:${modelId}`);
    const fail = this.failNext.delete;
    if (fail) {
      delete this.failNext.delete;
      throw new Error(fail);
    }
    const gone = this.models.find((m) => m.id === modelId);
    this.models = this.models.filter((m) => m.id !== modelId);
    this.deleted.push(modelId);
    if (gone && this.recoverModel) this.recycleBin.set(modelId, gone);
  }

  /** The fake Recycle Bin of a `recovers` Provider. */
  recycleBin = new Map<string, ModelInfo>();

  recoveryOf?: (modelId: string, repo?: string) => Promise<"recycle" | "download" | null>;
  recoverModel?: (
    modelId: string,
    o: { repo?: string; signal: AbortSignal; onProgress: (p: PullProgress) => void },
  ) => Promise<"recycle" | "download">;

  private enableRecovery() {
    this.recoveryOf = async (modelId, repo) =>
      this.recycleBin.has(modelId) ? "recycle" : repo ? "download" : null;
    this.recoverModel = async (modelId, o) => {
      const inBin = this.recycleBin.get(modelId);
      if (inBin) {
        await this.act("recover", `restore:${modelId}`, o.signal);
        this.recycleBin.delete(modelId);
        this.models.push(inBin);
        return "recycle";
      }
      if (!o.repo) throw new Error("Os arquivos não estão na Lixeira.");
      const [first, ...rest] = this.pullSteps;
      if (first) o.onProgress(first);
      await this.act("recover", `download:${o.repo}:${modelId}`, o.signal);
      for (const step of rest) o.onProgress(step);
      this.models.push(fakeModel(modelId));
      return "download";
    };
  }

  /** Reports `pullSteps`; `hold("pull")` waits after the first step until released or cancelled. */
  async pullModel(
    modelId: string,
    signal: AbortSignal,
    onProgress: (p: PullProgress) => void,
  ): Promise<void> {
    const [first, ...rest] = this.pullSteps;
    if (first) onProgress(first);
    await this.act("pull", `pull:${modelId}`, signal);
    const fail = this.failNext.pull;
    if (fail) {
      delete this.failNext.pull;
      throw new Error(fail);
    }
    for (const p of rest) onProgress(p);
    if (!this.models.some((m) => m.id === modelId)) this.models.push(fakeModel(modelId));
  }

  private testResult(testKind: ModelTestResult["testKind"]): ModelTestResult {
    return {
      testKind,
      outcome: "ok",
      reason: null,
      firstTokenMs: 120,
      tokensPerSecond: 42.5,
      tokens: this.testScript.tokens.length,
      totalMs: 300,
      estimated: false,
      dimensions: testKind === "embedding" ? 768 : null,
      reasoningOnly: false,
      mayLoad: false,
      ...this.testScript.result,
    };
  }

  /** Streams `testScript.tokens`; `hold("test")` stops after the first one until released or cancelled. */
  async *testModel(modelId: string, opts: ChatTestOptions): AsyncIterable<ModelTestEvent> {
    this.prompts.push(opts.prompt);
    const [first, ...rest] = this.testScript.tokens;
    if (first !== undefined) yield { type: "token", text: first };
    await this.act("test", `test:${modelId}`, opts.signal);
    for (const text of rest) yield { type: "token", text };
    yield { type: "result", result: this.testResult("chat") };
  }

  async testEmbedding(modelId: string, opts: EmbedTestOptions): Promise<ModelTestResult> {
    await this.act("test", `embed:${modelId}`, opts.signal);
    return this.testResult("embedding");
  }
}

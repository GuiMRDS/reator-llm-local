import type { ModelTestEvent, ModelTestResult } from "@reator-llm-local/shared";
import { ActionCancelledError } from "../errors.ts";
import type { ChatTestOptions, EmbedTestOptions } from "../model-test.ts";
import type {
  Detection,
  LoadOptions,
  LoadedInstanceInfo,
  ModelInfo,
  ProviderStatus,
  RuntimeProvider,
} from "../provider.ts";

export interface FakeProviderOptions {
  id?: string;
  displayName?: string;
  installed?: boolean;
  running?: boolean;
  models?: ModelInfo[];
  /** Like llama.cpp: no start; a load runs the model's own process, the last unload ends it. */
  processPerModel?: boolean;
}

type FakeHoldable = "start" | "stop" | "load" | "unload" | "test";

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
  models: ModelInfo[];
  /** Fields hidden while stopped, to mimic offline listings. */
  offlineHides: (keyof ModelInfo)[] = [];
  loaded = new Map<string, LoadedInstanceInfo>();
  crash: ProviderStatus["crash"] = null;
  calls: string[] = [];
  failNext: Partial<Record<"start" | "stop" | "load" | "unload", string>> = {};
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
    return { installed: this.installed, path: this.installed ? `C:\\fake\\${this.id}.exe` : null };
  }

  async status(): Promise<ProviderStatus> {
    return {
      running: this.running,
      externallyStarted: this.running && this.externallyStarted,
      instances: this.running ? [...this.loaded.values()] : [],
      crash: this.running ? null : this.crash,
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

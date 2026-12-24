import os from "node:os";
import {
  MODEL_TEST_EMBED_TEXT,
  MODEL_TEST_MAX_TOKENS,
  OllamaModelName,
  tr,
  type Action,
  type ModelTestEvent,
  type ModelTestResult,
  type ReinstallHint,
  type Model,
  type Notice,
  type PendingAction,
  type RuntimeService,
  type RuntimeState,
  type RuntimeView,
  type Snapshot,
} from "@reator-llm-local/shared";
import {
  ActionCancelledError,
  actionFailed,
  cancelled,
  conflict,
  notAllowed,
  notFound,
} from "./errors.ts";
import { failedResult } from "./model-test.ts";
import type { LoadedInstanceInfo, ModelInfo, RuntimeProvider } from "./provider.ts";

export type SupervisorEvent =
  | { type: "snapshot"; snapshot: Snapshot }
  | { type: "notice"; notice: Notice }
  /** A Teste de modelo finished (or was cancelled): the Histórico records it. */
  | { type: "test"; runtimeId: string; modelId: string; model: ModelInfo; result: ModelTestResult }
  /** The user deleted a model from the disk (ADR-0016): Removidos and the Histórico keep it. */
  | {
      type: "deleted";
      runtimeId: string;
      modelId: string;
      model: ModelInfo;
      freedBytes: number | null;
      reinstall: ReinstallHint;
    }
  /** An Ollama model was downloaded again (ADR-0016). */
  | { type: "pulled"; runtimeId: string; modelId: string; model: ModelInfo | null }
  /** A removed model came back (ADR-0016): from the Recycle Bin, or downloaded. */
  | {
      type: "recovered";
      runtimeId: string;
      modelId: string;
      model: ModelInfo | null;
      how: "recycle" | "download" | "pull";
    };

export interface TestRequest {
  runtimeId: string;
  modelId: string;
  prompt: string;
}

/** Last full model lists, keyed by Runtime id. Fills gaps in offline listings. */
export interface ModelCache {
  load(): Promise<Record<string, ModelInfo[]>>;
  save(data: Record<string, ModelInfo[]>): Promise<void>;
}

export interface SupervisorOptions {
  providers: RuntimeProvider[];
  modelCache?: ModelCache;
  systemMemory?: () => { totalRamBytes: number; freeRamBytes: number };
  intervals?: { runningMs?: number; idleMs?: number; detectMs?: number };
  now?: () => Date;
}

export interface RuntimeSupervisor {
  /** Detects and reads every Runtime once, then keeps polling. */
  start(): Promise<void>;
  dispose(): Promise<void>;
  getSnapshot(): Snapshot;
  subscribe(listener: (e: SupervisorEvent) => void): () => void;
  /** Throws SupervisorError: conflict | not_found | not_allowed | action_failed. */
  perform(action: Action): Promise<void>;
  /**
   * Teste de modelo (ADR-0010). Checks everything before returning, throwing SupervisorError
   * (not_found, conflict, not_allowed: not running or not loaded), then holds the Runtime's
   * lock until the returned stream ends. Iterate it to the end (or `return()` it): the lock
   * is released when it finishes, however it finishes. `signal` or the "cancel" Ação stop it.
   */
  test(request: TestRequest, signal?: AbortSignal): AsyncIterable<ModelTestEvent>;
  /** Detects and lists a Runtime again now (its configuration changed). */
  rescan(runtimeId: string): Promise<void>;
}

interface Entry {
  provider: RuntimeProvider;
  detected: boolean;
  lastDetectAt: number;
  lastModelsAt: number;
  installPath: string | null;
  installed: boolean;
  state: RuntimeState;
  externallyStarted: boolean;
  /** Run by a system service (ADR-0019): shown and used, never switched off. */
  service: RuntimeService | null;
  error: string | null;
  /** Installed but unusable (Detection.error): shown until detection says otherwise. */
  detectError: string | null;
  /** Error from a failed start, shown until the Runtime runs or a new start begins. */
  startError: string | null;
  pending: PendingAction | null;
  /** Aborts the pending start/load ("Cancelar"). */
  abort: AbortController | null;
  /** Settles when the pending Action has finished (cancelled or not). */
  inflight: Promise<unknown> | null;
  models: ModelInfo[];
  instances: LoadedInstanceInfo[];
  timer: ReturnType<typeof setTimeout> | null;
  refreshing: Promise<void> | null;
}

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));
const RAM_ROUNDING = 100 * 1024 * 1024;

export function createSupervisor(opts: SupervisorOptions): RuntimeSupervisor {
  const runningMs = opts.intervals?.runningMs ?? 2000;
  const idleMs = opts.intervals?.idleMs ?? 5000;
  const detectMs = opts.intervals?.detectMs ?? 30_000;
  const now = opts.now ?? (() => new Date());
  const systemMemory =
    opts.systemMemory ?? (() => ({ totalRamBytes: os.totalmem(), freeRamBytes: os.freemem() }));

  const entries = new Map<string, Entry>();
  for (const provider of opts.providers) {
    entries.set(provider.id, {
      provider,
      detected: false,
      lastDetectAt: 0,
      lastModelsAt: 0,
      installPath: null,
      installed: false,
      state: "not_installed",
      externallyStarted: false,
      service: null,
      error: null,
      detectError: null,
      startError: null,
      pending: null,
      abort: null,
      inflight: null,
      models: [],
      instances: [],
      timer: null,
      refreshing: null,
    });
  }

  const listeners = new Set<(e: SupervisorEvent) => void>();
  let cache: Record<string, ModelInfo[]> = {};
  let disposed = false;
  let lastSignature = "";
  let noticeSeq = 0;

  const emit = (e: SupervisorEvent) => {
    for (const l of listeners) {
      try {
        l(e);
      } catch {
        // a broken listener must not break the Supervisor
      }
    }
  };

  const notice = (level: Notice["level"], runtimeId: string | null, message: string) =>
    emit({
      type: "notice",
      notice: { id: String(++noticeSeq), level, runtimeId, message, at: now().toISOString() },
    });

  const view = (e: Entry): RuntimeView => {
    const byModel = new Map(e.instances.map((i) => [i.modelId, i]));
    const models: Model[] = e.models.map((m) => {
      const inst = byModel.get(m.id);
      return {
        ...m,
        loaded: inst
          ? {
              totalBytes: inst.totalBytes,
              vramBytes: inst.vramBytes,
              ramBytes: inst.ramBytes,
              expiresAt: inst.expiresAt,
              contextLength: inst.contextLength ?? null,
            }
          : null,
      };
    });
    return {
      id: e.provider.id,
      displayName: e.provider.displayName,
      processPerModel: e.provider.processPerModel === true,
      state: e.state,
      externallyStarted: e.externallyStarted,
      service: e.service,
      installPath: e.installPath,
      error: e.error,
      pendingAction: e.pending,
      models,
    };
  };

  const getSnapshot = (): Snapshot => ({
    runtimes: [...entries.values()].map(view),
    system: systemMemory(),
    updatedAt: now().toISOString(),
  });

  /** Emits a snapshot only when something visible changed. */
  const publish = (force = false) => {
    const snap = getSnapshot();
    const signature = JSON.stringify({
      r: snap.runtimes,
      f: Math.round(snap.system.freeRamBytes / RAM_ROUNDING),
    });
    if (!force && signature === lastSignature) return;
    lastSignature = signature;
    emit({ type: "snapshot", snapshot: snap });
  };

  /** Offline listings may lack fields; fill them from the last full listing. */
  const mergeWithCache = (runtimeId: string, models: ModelInfo[]): ModelInfo[] => {
    const known = new Map((cache[runtimeId] ?? []).map((m) => [m.id, m]));
    return models.map((m) => {
      const c = known.get(m.id);
      if (!c) return m;
      return {
        id: m.id,
        sizeBytes: m.sizeBytes ?? c.sizeBytes,
        family: m.family ?? c.family,
        parameterSize: m.parameterSize ?? c.parameterSize,
        quantization: m.quantization ?? c.quantization,
        kind: m.kind === "unknown" ? c.kind : m.kind,
      };
    });
  };

  const refreshModels = async (e: Entry, running: boolean) => {
    const id = e.provider.id;
    const listed = await e.provider.listModels();
    e.models = mergeWithCache(id, listed);
    e.lastModelsAt = Date.now();
    if (running && opts.modelCache) {
      cache = { ...cache, [id]: e.models };
      await opts.modelCache.save(cache).catch(() => {});
    }
  };

  const doRefresh = async (e: Entry, forceModels: boolean) => {
    const id = e.provider.id;
    const t = Date.now();
    if (!e.detected || t - e.lastDetectAt >= detectMs) {
      const d = await e.provider.detect();
      e.detected = true;
      e.lastDetectAt = t;
      e.installPath = d.path;
      e.detectError = d.installed ? (d.error ?? null) : null;
      if (d.installed && !e.installed) forceModels = true;
      e.installed = d.installed;
    }
    if (!e.installed) {
      e.state = "not_installed";
      e.models = [];
      e.instances = [];
      e.externallyStarted = false;
      e.service = null;
      e.error = null;
      return;
    }

    const status = await e.provider.status();
    const prev = e.state;
    e.instances = status.running ? status.instances : [];
    e.externallyStarted = status.running && status.externallyStarted;
    e.service = status.running ? (status.service ?? null) : null;

    if (e.pending?.kind === "start" || e.pending?.kind === "stop") {
      // the Action owns the state until it finishes
    } else if (status.running) {
      e.state = "running";
      e.error = null;
      e.startError = null;
      if (prev !== "running") forceModels = true;
    } else if (status.crash) {
      if (prev !== "error" || e.error !== status.crash.message) {
        notice(
          "error",
          id,
          tr(
            `${e.provider.displayName} terminou com erro: ${status.crash.message}`,
            `${e.provider.displayName} ended with an error: ${status.crash.message}`,
          ),
        );
      }
      e.state = "error";
      e.error = status.crash.message;
    } else if (e.startError) {
      e.state = "error";
      e.error = e.startError;
    } else if (e.detectError) {
      e.state = "error";
      e.error = e.detectError;
    } else {
      // A process-per-model Runtime goes off when its last model is unloaded; its crashes
      // come as `status.crash` (a process that served its model and went away).
      if (prev === "running" && !e.provider.processPerModel) {
        notice(
          "warning",
          id,
          tr(
            `${e.provider.displayName} parou inesperadamente.`,
            `${e.provider.displayName} stopped unexpectedly.`,
          ),
        );
      }
      e.state = "stopped";
      e.error = null;
    }

    if (forceModels || e.lastModelsAt === 0 || t - e.lastModelsAt >= detectMs) {
      await refreshModels(e, status.running);
    }
  };

  /** Serialised per Runtime: concurrent callers share the in-flight refresh. */
  const refresh = async (e: Entry, forceModels = false): Promise<void> => {
    if (e.refreshing) {
      await e.refreshing;
      if (!forceModels) return;
    }
    e.refreshing = doRefresh(e, forceModels)
      .catch((err) => {
        // Provider bugs/unexpected failures never crash the Supervisor.
        e.state = "error";
        e.error = errorMessage(err);
      })
      .finally(() => {
        e.refreshing = null;
      });
    await e.refreshing;
    publish();
  };

  const schedule = (e: Entry) => {
    if (disposed) return;
    if (e.timer) clearTimeout(e.timer);
    const delay = e.state === "running" ? runningMs : e.installed ? idleMs : detectMs;
    e.timer = setTimeout(() => {
      void refresh(e).then(() => schedule(e));
    }, delay);
  };

  const entryFor = (runtimeId: string) => {
    const e = entries.get(runtimeId);
    if (!e)
      throw notFound(tr(`Runtime desconhecido: ${runtimeId}`, `Unknown Runtime: ${runtimeId}`));
    return e;
  };

  const actionLabels = (): Record<Action["kind"] | "test", string> => ({
    start: tr("ligar", "start"),
    stop: tr("desligar", "stop"),
    load: tr("carregar", "load"),
    unload: tr("descarregar", "unload"),
    cancel: tr("cancelar", "cancel"),
    test: tr("testar", "test"),
    delete: tr("apagar", "delete"),
    pull: tr("baixar", "download"),
    recover: tr("recuperar", "recover"),
  });
  const actionLabel = (kind: Action["kind"] | "test") => actionLabels()[kind];

  /** Download progress is published at most this often. */
  const PROGRESS_MS = 500;

  /** "Cancelar": only what is being started, loaded or tested can be cancelled. */
  const cancel = async (e: Entry) => {
    const kind = e.pending?.kind;
    const cancellable = ["start", "load", "test", "pull", "recover"];
    if (!e.abort || !kind || !cancellable.includes(kind)) {
      throw notAllowed(
        tr(
          `Nada sendo ligado, carregado, baixado ou testado em ${e.provider.displayName}.`,
          `Nothing is starting, loading, downloading or being tested on ${e.provider.displayName}.`,
        ),
      );
    }
    e.abort.abort();
    // Answer once the Provider has undone its work, so the UI sees the final state.
    await e.inflight?.catch(() => {});
  };

  /** Runs one test while the Runtime's lock is held; always yields exactly one result. */
  async function* runTest(
    e: Entry,
    model: ModelInfo,
    prompt: string,
    signal: AbortSignal,
  ): AsyncGenerator<ModelTestEvent> {
    const testKind = model.kind === "embedding" ? "embedding" : "chat";
    let result: ModelTestResult | null = null;
    try {
      if (testKind === "embedding") {
        result = await e.provider.testEmbedding(model.id, { text: MODEL_TEST_EMBED_TEXT, signal });
      } else {
        const events = e.provider.testModel(model.id, {
          prompt,
          maxTokens: MODEL_TEST_MAX_TOKENS,
          signal,
        });
        for await (const ev of events) {
          if (ev.type === "result") result = ev.result;
          else yield ev;
        }
      }
    } catch (err) {
      result =
        err instanceof ActionCancelledError || signal.aborted
          ? {
              ...failedResult(testKind, tr("Teste cancelado.", "Test cancelled.")),
              outcome: "cancelled",
            }
          : failedResult(
              testKind,
              tr(
                `Falha inesperada: ${errorMessage(err)}`,
                `Unexpected failure: ${errorMessage(err)}`,
              ),
            );
    }
    result ??= failedResult(
      testKind,
      tr("O teste terminou sem resultado.", "The test ended without a result."),
    );
    if (signal.aborted && result.outcome !== "cancelled") {
      result = {
        ...result,
        outcome: "cancelled",
        reason: tr("Teste cancelado.", "Test cancelled."),
      };
    }
    emit({ type: "test", runtimeId: e.provider.id, modelId: model.id, model, result });
    yield { type: "result", result };
  }

  return {
    test(request, signal) {
      const e = entryFor(request.runtimeId);
      const name = e.provider.displayName;
      if (e.pending) {
        throw conflict(
          tr(
            `${name} já está executando outra ação (${actionLabel(e.pending.kind)}).`,
            `${name} is already running another action (${actionLabel(e.pending.kind)}).`,
          ),
        );
      }
      if (e.state !== "running")
        throw notAllowed(tr(`${name} precisa estar ligado.`, `${name} has to be on.`));
      const model = e.models.find((m) => m.id === request.modelId);
      if (!model)
        throw notFound(
          tr(
            `Modelo desconhecido em ${name}: ${request.modelId}`,
            `Unknown model on ${name}: ${request.modelId}`,
          ),
        );
      if (!e.instances.some((i) => i.modelId === model.id)) {
        throw notAllowed(tr("Carregue o modelo para testar.", "Load the model to test it."));
      }

      const controller = new AbortController();
      e.pending = { kind: "test", modelId: model.id };
      e.abort = controller;
      let settle!: () => void;
      e.inflight = new Promise<void>((r) => (settle = r));
      publish();
      const combined = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;

      const inner = runTest(e, model, request.prompt, combined);
      return (async function* () {
        try {
          yield* inner;
        } finally {
          // Also runs when the caller stops early (closed request): never leave the lock held.
          if (!combined.aborted) controller.abort();
          await inner.return(undefined).catch(() => {});
          e.pending = null;
          e.abort = null;
          e.inflight = null;
          settle();
          publish();
        }
      })();
    },

    async start() {
      if (opts.modelCache) cache = await opts.modelCache.load().catch(() => ({}));
      await Promise.all([...entries.values()].map((e) => refresh(e)));
      publish();
      for (const e of entries.values()) schedule(e);
    },

    async dispose() {
      disposed = true;
      for (const e of entries.values()) if (e.timer) clearTimeout(e.timer);
      await Promise.all([...entries.values()].flatMap((e) => (e.refreshing ? [e.refreshing] : [])));
      listeners.clear();
    },

    getSnapshot,

    async rescan(runtimeId) {
      const e = entryFor(runtimeId);
      e.lastDetectAt = 0;
      e.detected = false;
      await refresh(e, true);
      schedule(e);
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async perform(action) {
      const e = entryFor(action.runtimeId);
      const name = e.provider.displayName;
      if (action.kind === "cancel") return cancel(e);
      if (e.pending) {
        throw conflict(
          tr(
            `${name} já está executando outra ação (${actionLabel(e.pending.kind)}).`,
            `${name} is already running another action (${actionLabel(e.pending.kind)}).`,
          ),
        );
      }
      if (!e.installed)
        throw notAllowed(tr(`${name} não está instalado.`, `${name} isn't installed.`));

      const perModel = e.provider.processPerModel === true;
      if (action.kind === "start" && perModel) {
        throw notAllowed(
          tr(`${name} liga ao carregar um modelo.`, `${name} starts when a model is loaded.`),
        );
      }
      if (action.kind === "start" && e.state === "running") {
        throw notAllowed(tr(`${name} já está ligado.`, `${name} is already on.`));
      }
      if (action.kind === "stop" && e.state !== "running") {
        throw notAllowed(tr(`${name} não está ligado.`, `${name} isn't on.`));
      }
      if (action.kind === "stop" && e.service) {
        throw notAllowed(
          tr(
            `${name} roda como serviço do sistema (${e.service.name}); o Reator não desliga serviços.`,
            `${name} runs as a system service (${e.service.name}); the Reator doesn't stop services.`,
          ),
        );
      }
      const p = e.provider;
      if (action.kind === "delete") {
        if (!p.deleteModel)
          throw notAllowed(
            tr(
              `${name} não apaga modelos pelo Reator.`,
              `${name} doesn't delete models through the Reator.`,
            ),
          );
        if (p.diskNeedsRunning && e.state !== "running") {
          throw notAllowed(
            tr(`Ligue o ${name} para apagar modelos.`, `Start ${name} to delete models.`),
          );
        }
        if (!e.models.some((m) => m.id === action.modelId)) {
          throw notFound(
            tr(
              `Modelo desconhecido em ${name}: ${action.modelId}`,
              `Unknown model on ${name}: ${action.modelId}`,
            ),
          );
        }
        if (e.instances.some((i) => i.modelId === action.modelId)) {
          throw notAllowed(
            tr(
              `Descarregue ${action.modelId} antes de apagar.`,
              `Unload ${action.modelId} before deleting it.`,
            ),
          );
        }
      } else if (action.kind === "pull") {
        if (!p.pullModel)
          throw notAllowed(
            tr(
              `${name} não baixa modelos pelo Reator.`,
              `${name} doesn't download models through the Reator.`,
            ),
          );
        if (p.diskNeedsRunning && e.state !== "running") {
          throw notAllowed(
            tr(`Ligue o ${name} para baixar modelos.`, `Start ${name} to download models.`),
          );
        }
      } else if (action.kind === "recover") {
        if (e.models.some((m) => m.id === action.modelId)) {
          throw notAllowed(
            tr(`${action.modelId} já está no disco.`, `${action.modelId} is already on the disk.`),
          );
        }
        if (!p.recoverModel) {
          // Ollama: recovering is downloading again, through its API.
          if (!p.pullModel)
            throw notAllowed(
              tr(
                `${name} não recupera modelos pelo Reator.`,
                `${name} doesn't recover models through the Reator.`,
              ),
            );
          if (!OllamaModelName.safeParse(action.modelId).success) {
            throw notAllowed(
              tr(
                `Nome de modelo inválido: ${action.modelId}`,
                `Invalid model name: ${action.modelId}`,
              ),
            );
          }
          if (p.diskNeedsRunning && e.state !== "running") {
            throw notAllowed(
              tr(`Ligue o ${name} para baixar modelos.`, `Start ${name} to download models.`),
            );
          }
        }
      } else if (
        action.kind === "load" &&
        perModel &&
        e.models.some((m) => m.id === action.modelId)
      ) {
        if (e.instances.some((i) => i.modelId === action.modelId)) {
          throw notAllowed(
            tr(`${action.modelId} já está carregado.`, `${action.modelId} is already loaded.`),
          );
        }
      } else if (action.kind === "load" || action.kind === "unload") {
        if (e.state !== "running")
          throw notAllowed(tr(`${name} precisa estar ligado.`, `${name} has to be on.`));
        if (!e.models.some((m) => m.id === action.modelId)) {
          throw notFound(
            tr(
              `Modelo desconhecido em ${name}: ${action.modelId}`,
              `Unknown model on ${name}: ${action.modelId}`,
            ),
          );
        }
      }

      e.pending =
        "modelId" in action
          ? { kind: action.kind, modelId: action.modelId }
          : { kind: action.kind };
      if (action.kind === "start") {
        e.state = "starting";
        e.startError = null;
        e.error = null;
      }
      if (action.kind === "stop") e.state = "stopping";
      const controller = new AbortController();
      e.abort =
        action.kind === "start" ||
        action.kind === "load" ||
        action.kind === "pull" ||
        action.kind === "recover"
          ? controller
          : null;
      publish();

      // Deleting: what Removidos needs, read before the model is gone.
      const deleting =
        action.kind === "delete"
          ? {
              model: e.models.find((m) => m.id === action.modelId)!,
              disk: await p.modelDisk?.(action.modelId, action.repo).catch(() => null),
            }
          : null;
      let lastProgress = 0;
      // Downloads (pull, recover) publish their progress on the Snapshot, at most every 500 ms.
      const onProgress = (progress: { completed: number; total: number; status: string }) => {
        if (!e.pending || (e.pending.kind !== "pull" && e.pending.kind !== "recover")) return;
        e.pending = { ...e.pending, progress };
        const t = Date.now();
        if (t - lastProgress < PROGRESS_MS) return;
        lastProgress = t;
        publish();
      };
      let recoveredHow: "recycle" | "download" | "pull" | null = null;

      let failure: string | null = null;
      const run = (async () => {
        switch (action.kind) {
          case "start":
            return e.provider.start(controller.signal);
          case "stop":
            return e.provider.stop();
          case "load":
            return e.provider.load(
              action.modelId,
              controller.signal,
              action.profile ? { profile: action.profile } : undefined,
            );
          case "unload":
            return e.provider.unload(action.modelId);
          case "delete":
            return p.deleteModel!(action.modelId);
          case "pull":
            return p.pullModel!(action.modelId, controller.signal, onProgress);
          case "recover":
            if (p.recoverModel) {
              recoveredHow = await p.recoverModel(action.modelId, {
                ...(action.repo ? { repo: action.repo } : {}),
                signal: controller.signal,
                onProgress,
              });
            } else {
              await p.pullModel!(action.modelId, controller.signal, onProgress);
              recoveredHow = "pull";
            }
            return;
        }
      })();
      e.inflight = run;
      try {
        await run;
      } catch (err) {
        failure = errorMessage(err);
        if (action.kind === "start" && !controller.signal.aborted) e.startError = failure;
      }
      const wasCancelled = controller.signal.aborted;

      e.pending = null;
      e.abort = null;
      e.inflight = null;
      // Let the next status read decide the state (avoids flashing "stopped" after a failed stop).
      if (action.kind === "stop" && !failure) e.state = "stopped";
      if (action.kind === "start" && !failure) e.state = "running";
      // Cancelled start: the Provider killed what it spawned; the status read decides.
      if (action.kind === "stop" && failure) e.state = "running";
      await refresh(e, true);
      schedule(e);

      const target = "modelId" in action ? ` ${action.modelId}` : "";
      if (wasCancelled) {
        const message = tr(
          `Cancelado: ${actionLabel(action.kind)}${target} (${name}).`,
          `Cancelled: ${actionLabel(action.kind)}${target} (${name}).`,
        );
        notice("info", e.provider.id, message);
        throw cancelled(message);
      }
      if (failure) {
        const message = tr(
          `Falha ao ${actionLabel(action.kind)}${target} (${name}): ${failure}`,
          `Failed to ${actionLabel(action.kind)}${target} (${name}): ${failure}`,
        );
        notice("error", e.provider.id, message);
        throw actionFailed(message);
      }
      if (deleting && action.kind === "delete") {
        emit({
          type: "deleted",
          runtimeId: e.provider.id,
          modelId: action.modelId,
          model: deleting.model,
          freedBytes: deleting.disk?.freedBytes ?? null,
          reinstall: deleting.disk?.reinstall ?? { command: null, repo: null, guessed: false },
        });
      }
      if (action.kind === "recover" && recoveredHow) {
        emit({
          type: "recovered",
          runtimeId: e.provider.id,
          modelId: action.modelId,
          model: e.models.find((m) => m.id === action.modelId) ?? null,
          how: recoveredHow,
        });
      }
      if (action.kind === "pull") {
        emit({
          type: "pulled",
          runtimeId: e.provider.id,
          modelId: action.modelId,
          model: e.models.find((m) => m.id === action.modelId) ?? null,
        });
      }
    },
  };
}

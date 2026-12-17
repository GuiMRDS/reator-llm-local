import type {
  ExecutionProfile,
  LoadedInstance,
  ModelKind,
  ModelTestEvent,
  ModelTestResult,
  ReinstallHint,
  RuntimeService,
} from "@reator-llm-local/shared";
import type { ChatTestOptions, EmbedTestOptions } from "./model-test.ts";

export type { ChatTestOptions, EmbedTestOptions } from "./model-test.ts";

export interface Detection {
  installed: boolean;
  path: string | null;
  /** Installed but unusable (e.g. Windows blocked the executable): shown as the Runtime's error. */
  error?: string | null;
}

export interface LoadOptions {
  /** Perfil de execução (process-per-model Runtimes only). */
  profile?: ExecutionProfile;
}

export interface LoadedInstanceInfo extends LoadedInstance {
  modelId: string;
}

export interface ProviderStatus {
  running: boolean;
  /** Running, but not started by this Daemon. */
  externallyStarted: boolean;
  instances: LoadedInstanceInfo[];
  /** Set when a process this Daemon started exited on its own with an error. */
  crash: { message: string } | null;
  /** Running under a system service (ADR-0019): never switched off by the Reator. */
  service?: RuntimeService | null;
}

/** Where a model lives on the disk and how to get it back (ADR-0016). */
export interface ModelDisk {
  /** A folder on the model's drive (Armazenamento measures the drive). */
  dir: string;
  /** What deleting frees (Ollama: blobs no other model uses); null when unknown. */
  freedBytes: number | null;
  reinstall: ReinstallHint;
}

export interface PullProgress {
  completed: number;
  total: number;
  status: string;
}

export interface ModelInfo {
  id: string;
  sizeBytes: number | null;
  family: string | null;
  parameterSize: string | null;
  quantization: string | null;
  kind: ModelKind;
}

/**
 * The seam between the Daemon and one kind of Runtime.
 *
 * Invariants:
 * - `detect`, `status` and `listModels` never change the machine's state.
 * - `listModels` works while the Runtime is stopped (fields may be unknown/null).
 * - `start` resolves once the Runtime's API answers; `stop` once it no longer does.
 *   Both throw on failure or timeout.
 * - `start` and `load` take an AbortSignal (the user's "Cancelar"). On abort they undo what they
 *   began (kill the process they spawned, free the model from memory) and throw
 *   ActionCancelledError. Cancelling never touches model files on disk.
 * - `processPerModel` Runtimes (llama.cpp) have no `start`: `load` starts the model's own
 *   process (from the stopped state too), `unload` ends it, `stop` ends them all.
 * - Actions only ever run a fixed set of commands.
 * - `testModel` / `testEmbedding` (Teste de modelo, ADR-0010) only run on a model already in
 *   memory and never load one or change its time in memory. `testModel` yields tokens and ends
 *   with one `result`; failures are a result with a reason, aborting `signal` throws
 *   ActionCancelledError.
 */
export interface RuntimeProvider {
  readonly id: string;
  readonly displayName: string;
  readonly processPerModel?: boolean;
  detect(): Promise<Detection>;
  status(): Promise<ProviderStatus>;
  start(signal?: AbortSignal): Promise<void>;
  stop(): Promise<void>;
  listModels(): Promise<ModelInfo[]>;
  load(modelId: string, signal?: AbortSignal, options?: LoadOptions): Promise<void>;
  unload(modelId: string): Promise<void>;
  testModel(modelId: string, opts: ChatTestOptions): AsyncIterable<ModelTestEvent>;
  testEmbedding(modelId: string, opts: EmbedTestOptions): Promise<ModelTestResult>;

  /* ---- Disk (ADR-0016): optional; a Provider without them can't delete or download. ---- */

  /** Folders holding this Runtime's models (Armazenamento measures their drives). */
  modelDirs?(): string[];
  /**
   * Where a model lives and how to get it back; `repo` replaces the guessed Hugging Face
   * repository in the command. Null for an unknown model. Never changes anything.
   */
  modelDisk?(modelId: string, repo?: string): Promise<ModelDisk | null>;
  /** Deleting and downloading need the Runtime on (Ollama: they go through its API). */
  readonly diskNeedsRunning?: boolean;
  /**
   * Deletes a model from the disk: through the Runtime's own API, or its files to the Recycle
   * Bin. Only for a model that isn't loaded; the Supervisor checks that first.
   */
  deleteModel?(modelId: string): Promise<void>;
  /** Downloads a model again; aborting `signal` stops it and throws ActionCancelledError. */
  pullModel?(
    modelId: string,
    signal: AbortSignal,
    onProgress: (p: PullProgress) => void,
  ): Promise<void>;
  /**
   * How "Recuperar" would bring a removed model back now (ADR-0016): its files are in the
   * Recycle Bin, or they can be downloaded from `repo`; null when neither. Never changes anything.
   */
  recoveryOf?(modelId: string, repo?: string): Promise<"recycle" | "download" | null>;
  /**
   * Brings a removed model back to where it was: from the Recycle Bin first, else downloaded
   * from `repo` on Hugging Face. Never over an existing file. Aborting `opts.signal` stops a
   * download (nothing half-written stays) and throws ActionCancelledError.
   */
  recoverModel?(
    modelId: string,
    opts: { repo?: string; signal: AbortSignal; onProgress: (p: PullProgress) => void },
  ): Promise<"recycle" | "download">;
}

import {
  tr,
  Action,
  ActivityEvent,
  AssistantView,
  LoadCheck,
  type AssistantQuery,
  type LoadCheckRuntime,
  ApiError,
  LocalServer,
  Metrics,
  ModelTestEvent,
  Notice,
  SettingsPatch,
  SettingsView,
  UsageView,
  Snapshot,
  StorageView,
  SSE_EVENTS,
  UpdateStatus,
  type UpdateCommand,
} from "@reator-llm-local/shared";

export class DaemonError extends Error {
  constructor(
    readonly code: ApiError["error"] | "network",
    message: string,
  ) {
    super(message);
  }
}

export interface DaemonHandlers {
  onSnapshot(s: Snapshot): void;
  onNotice(n: Notice): void;
  onConnectionChange(connected: boolean): void;
  /** Real-time machine metrics (optional: older daemons don't send them). */
  onMetrics?(m: Metrics): void;
  /** The Daemon's saved activity history, newest first (whole list on every change). */
  onActivity?(events: ActivityEvent[]): void;
  /** Local AI servers (well-known ports + added addresses). */
  onServers?(servers: LocalServer[]): void;
  /** Integrations: the MCP level, its address and the agents connected now. */
  onSettings?(settings: SettingsView): void;
  /** Gateway requests: live, recent, daily totals (ADR-0013). */
  onUsage?(usage: UsageView): void;
  /** The update's status (ADR-0024); null when this Reator can't update itself. */
  onUpdates?(status: UpdateStatus | null): void;
}

/** The UI's only way to reach the Daemon. Swap it for a fake in tests. */
export interface DaemonClient {
  /** Opens the live stream; reconnects on its own. Returns a disconnect function. */
  connect(handlers: DaemonHandlers): () => void;
  /** Resolves when the Action finished; throws DaemonError otherwise. */
  perform(action: Action): Promise<void>;
  /** Forgets the Daemon's activity history; throws DaemonError on failure. */
  clearActivity(): Promise<void>;
  /** Armazenamento (ADR-0016): drives, models and Removidos. */
  storage(): Promise<StorageView>;
  /** Takes one entry out of Removidos. */
  forgetRemoved(id: number): Promise<void>;
  /** Forgets the Gateway's token counts (usage.json); throws DaemonError on failure. */
  clearUsage(): Promise<void>;
  /** Checks every server address now. */
  refreshServers(): Promise<void>;
  /** Adds an address (maybe another machine); throws DaemonError when it's invalid. */
  addServer(url: string): Promise<void>;
  removeServer(url: string): Promise<void>;
  /** Saves the user's choices (the MCP level); throws DaemonError on failure. */
  /** Saves part of the settings; what is left out stays as it is. */
  saveSettings(patch: SettingsPatch): Promise<void>;
  /** An update button pressed in a browser tab (ADR-0024); throws DaemonError when refused. */
  update?(command: UpdateCommand): Promise<void>;
  /** The Assistente de memória for a llama.cpp model (ADR-0015); throws DaemonError. */
  assistant?(q: AssistantQuery): Promise<AssistantView>;
  /** Before an Ollama or LM Studio load (ADR-0017): whether it fits; null when unknown. */
  loadCheck?(runtimeId: LoadCheckRuntime, modelId: string): Promise<LoadCheck | null>;
  /**
   * Teste de modelo on a Runtime's loaded model: the answer's tokens, then one result.
   * Throws DaemonError before streaming when the Daemon refuses (not loaded, busy…).
   * Aborting the signal closes the request, which cancels the test on the Daemon.
   */
  testModel(
    runtimeId: string,
    modelId: string,
    prompt: string,
    signal: AbortSignal,
  ): AsyncIterable<ModelTestEvent>;
  /** The same on a listed server ("Testar conexão" in Servidores). */
  testServer(
    url: string,
    modelId: string,
    prompt: string,
    signal: AbortSignal,
  ): AsyncIterable<ModelTestEvent>;
}

/** Reads an NDJSON response: one ModelTestEvent per line; unknown lines are skipped. */
async function* readTestStream(res: Response): AsyncGenerator<ModelTestEvent> {
  if (!res.body) return;
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let data: unknown;
        try {
          data = JSON.parse(line);
        } catch {
          continue;
        }
        const parsed = ModelTestEvent.safeParse(data);
        if (parsed.success) yield parsed.data;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/** POST that answers with a test stream; refusals (non-2xx) become a DaemonError. */
async function* postTest(
  url: string,
  body: unknown,
  signal: AbortSignal,
): AsyncGenerator<ModelTestEvent> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (signal.aborted) throw err;
    throw new DaemonError(
      "network",
      tr("Sem conexão com o daemon.", "No connection to the daemon."),
    );
  }
  if (!res.ok) {
    const parsed = ApiError.safeParse(await res.json().catch(() => null));
    throw parsed.success
      ? new DaemonError(parsed.data.error, parsed.data.message)
      : new DaemonError("action_failed", tr(`Erro ${res.status}`, `Error ${res.status}`));
  }
  yield* readTestStream(res);
}

/** JSON POST to the Daemon; any non-2xx becomes a DaemonError. */
async function post(url: string, body: unknown): Promise<void> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new DaemonError(
      "network",
      tr("Sem conexão com o daemon.", "No connection to the daemon."),
    );
  }
  if (res.ok) return;
  const parsed = ApiError.safeParse(await res.json().catch(() => null));
  throw parsed.success
    ? new DaemonError(parsed.data.error, parsed.data.message)
    : new DaemonError("action_failed", tr(`Erro ${res.status}`, `Error ${res.status}`));
}

async function getStorage(baseUrl: string): Promise<StorageView> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/api/storage`);
  } catch {
    throw new DaemonError(
      "network",
      tr("Sem conexão com o daemon.", "No connection to the daemon."),
    );
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const parsed = ApiError.safeParse(body);
    throw parsed.success
      ? new DaemonError(parsed.data.error, parsed.data.message)
      : new DaemonError("action_failed", tr(`Erro ${res.status}`, `Error ${res.status}`));
  }
  return StorageView.parse(body);
}

async function getAssistant(baseUrl: string, q: AssistantQuery): Promise<AssistantView> {
  const qs = new URLSearchParams({ modelId: q.modelId, kvCache: q.kvCache });
  // Left out: the model's own maximum (ADR-0017).
  if (q.contextSize !== undefined) qs.set("contextSize", String(q.contextSize));
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/api/llamacpp/assistant?${qs.toString()}`);
  } catch {
    throw new DaemonError(
      "network",
      tr("Sem conexão com o daemon.", "No connection to the daemon."),
    );
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const parsed = ApiError.safeParse(body);
    throw parsed.success
      ? new DaemonError(parsed.data.error, parsed.data.message)
      : new DaemonError("action_failed", tr(`Erro ${res.status}`, `Error ${res.status}`));
  }
  return AssistantView.parse(body);
}

/** Null on any failure: the check only decides whether to ask before loading. */
async function getLoadCheck(baseUrl: string, runtimeId: LoadCheckRuntime, modelId: string) {
  try {
    const res = await fetch(
      `${baseUrl}/api/load-check?${new URLSearchParams({ runtimeId, modelId }).toString()}`,
    );
    if (!res.ok) return null;
    const body = (await res.json()) as { check?: unknown };
    return LoadCheck.nullable().parse(body.check ?? null);
  } catch {
    return null;
  }
}

export function createDaemonClient(baseUrl = ""): DaemonClient {
  return {
    assistant: (q) => getAssistant(baseUrl, q),
    loadCheck: (runtimeId, modelId) => getLoadCheck(baseUrl, runtimeId, modelId),
    connect(h) {
      const es = new EventSource(`${baseUrl}/api/events`);
      es.onopen = () => h.onConnectionChange(true);
      es.onerror = () => h.onConnectionChange(false); // EventSource retries by itself
      es.addEventListener(SSE_EVENTS.snapshot, (e) => {
        const parsed = Snapshot.safeParse(JSON.parse((e as MessageEvent<string>).data) as unknown);
        if (parsed.success) h.onSnapshot(parsed.data);
      });
      es.addEventListener(SSE_EVENTS.notice, (e) => {
        const parsed = Notice.safeParse(JSON.parse((e as MessageEvent<string>).data) as unknown);
        if (parsed.success) h.onNotice(parsed.data);
      });
      es.addEventListener(SSE_EVENTS.metrics, (e) => {
        const parsed = Metrics.safeParse(JSON.parse((e as MessageEvent<string>).data) as unknown);
        if (parsed.success) h.onMetrics?.(parsed.data);
      });
      es.addEventListener(SSE_EVENTS.activity, (e) => {
        const parsed = ActivityEvent.array().safeParse(
          JSON.parse((e as MessageEvent<string>).data) as unknown,
        );
        if (parsed.success) h.onActivity?.(parsed.data);
      });
      es.addEventListener(SSE_EVENTS.servers, (e) => {
        const parsed = LocalServer.array().safeParse(
          JSON.parse((e as MessageEvent<string>).data) as unknown,
        );
        if (parsed.success) h.onServers?.(parsed.data);
      });
      es.addEventListener(SSE_EVENTS.settings, (e) => {
        const parsed = SettingsView.safeParse(
          JSON.parse((e as MessageEvent<string>).data) as unknown,
        );
        if (parsed.success) h.onSettings?.(parsed.data);
      });
      es.addEventListener(SSE_EVENTS.usage, (e) => {
        const parsed = UsageView.safeParse(JSON.parse((e as MessageEvent<string>).data) as unknown);
        if (parsed.success) h.onUsage?.(parsed.data);
      });
      es.addEventListener(SSE_EVENTS.updates, (e) => {
        const parsed = UpdateStatus.nullable().safeParse(
          JSON.parse((e as MessageEvent<string>).data) as unknown,
        );
        if (parsed.success) h.onUpdates?.(parsed.data);
      });
      return () => es.close();
    },

    perform: (action) => post(`${baseUrl}/api/actions`, Action.parse(action)),

    clearActivity: () => post(`${baseUrl}/api/activity/clear`, {}),
    storage: () => getStorage(baseUrl),
    forgetRemoved: (id) => post(`${baseUrl}/api/removed/forget`, { id }),
    clearUsage: () => post(`${baseUrl}/api/usage/clear`, {}),

    refreshServers: () => post(`${baseUrl}/api/servers/refresh`, {}),
    addServer: (url) => post(`${baseUrl}/api/servers`, { url }),
    removeServer: (url) => post(`${baseUrl}/api/servers/remove`, { url }),
    saveSettings: (patch) => post(`${baseUrl}/api/settings`, SettingsPatch.parse(patch)),
    update: (command) => post(`${baseUrl}/api/updates`, { command }),

    testModel: (runtimeId, modelId, prompt, signal) =>
      postTest(
        `${baseUrl}/api/models/${encodeURIComponent(runtimeId)}/${encodeURIComponent(modelId)}/test`,
        { prompt },
        signal,
      ),
    testServer: (url, modelId, prompt, signal) =>
      postTest(`${baseUrl}/api/servers/test`, { url, modelId, prompt }, signal),
  };
}

import { existsSync } from "node:fs";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import fastifyStatic from "@fastify/static";
import {
  SupervisorError,
  type ActivityLog,
  failedResult,
  normalizeServerUrl,
  InvalidServerUrlError,
  type ServerDirectory,
  type MetricsMonitor,
  type RuntimeSupervisor,
  type SettingsStore,
  createMemorySettingsStore,
  createUsageLog,
  type UsageLog,
  type RemovedLog,
  agentActionText,
} from "@reator-llm-local/core";
import {
  Action,
  AssistantQuery,
  type AssistantView,
  APP_ID,
  ModelTestRequest,
  ServerTestRequest,
  ForgetRemovedRequest,
  LoadCheckQuery,
  type LoadCheck,
  type LoadCheckRuntime,
  type StorageView,
  SettingsPatch,
  SSE_EVENTS,
  UpdateRequest,
  type Notice,
  type Settings,
  type HostInfo,
  type SettingsView,
  type ApiError,
  type ModelTestEvent,
  type ModelTestResult,
  language,
  setLanguage,
  type Language,
  tr,
} from "@reator-llm-local/shared";
import { createMcpEndpoint, registerMcpRoutes } from "./mcp/endpoint.ts";
import { createGateway, registerGatewayRoutes } from "./gateway/gateway.ts";
import { GATEWAY_PATH } from "./gateway/routes.ts";
import type { Updater } from "./updater.ts";

/** Where the Runtimes answer on this machine (the Gateway's upstreams, ADR-0013). */
export const DEFAULT_UPSTREAMS: Record<string, string> = {
  ollama: "http://127.0.0.1:11434",
  lmstudio: "http://127.0.0.1:1234",
};

export interface ServerOptions {
  supervisor: RuntimeSupervisor;
  /** The system's words for the web (ADR-0019), sent with the settings. */
  host?: HostInfo;
  /** Real-time machine + runtime process metrics (optional). */
  metrics?: MetricsMonitor;
  /** Persistent history of what changed in the Runtimes (optional). */
  activity?: ActivityLog;
  /** Local AI servers: well-known ports + addresses the user added (optional). */
  servers?: ServerDirectory;
  /** The user's choices (MCP level, Gateway). Default: in memory, both off. */
  settings?: SettingsStore;
  /** The system's language, used until the user picks one (ADR-0023); default pt-BR. */
  systemLanguage?: Language;
  /** What agents spent through the Gateway (ADR-0013). Default: in memory. */
  usage?: UsageLog;
  /** Removidos (ADR-0016): models that left the disk. Optional. */
  removed?: RemovedLog;
  /** Armazenamento (ADR-0016): drives, models and Removidos. Default: not offered (404). */
  storage?: () => Promise<StorageView>;
  /** Where each Runtime answers. Default: DEFAULT_UPSTREAMS. */
  upstreams?: Record<string, string>;
  /** Process-per-model Runtimes (llama.cpp): where a loaded model answers. */
  upstreamFor?: (runtimeId: string, modelId: string) => string | null;
  /**
   * Checks llama.cpp settings before they are saved (paths exist, the right executable);
   * returns the problem in the user's words, or null. Default: everything passes.
   */
  checkLlamaCpp?: (s: Settings["llamacpp"]) => Promise<string | null>;
  /**
   * The Assistente de memória for one llama.cpp model (ADR-0015): its view, or the problem
   * in the user's words (unknown model, unreadable file). Default: not offered (404).
   */
  assistant?: (q: AssistantQuery) => Promise<AssistantView | { problem: string }>;
  /**
   * Before an Ollama or LM Studio load (ADR-0017): whether it fits the free memory at the context
   * the Runtime will use; null when unknown (Ollama started elsewhere, an MLX model, no GGUF).
   */
  loadCheck?: (runtimeId: LoadCheckRuntime, modelId: string) => Promise<LoadCheck | null>;
  /** Called with the settings once loaded and after every change (the Daemon wires Providers). */
  onSettings?: (s: Settings) => void;
  /** What can update this Reator (ADR-0024). Default: nothing can, and pages show no updater. */
  updater?: Updater;
  /** Built web UI (apps/web/dist). Skipped if missing. */
  webDir?: string;
  /** Host headers accepted (DNS-rebinding guard). Default: localhost/127.0.0.1 on `port`. */
  port: number;
  version?: string;
  sseHeartbeatMs?: number;
}

const STATUS: Record<ApiError["error"], number> = {
  bad_request: 400,
  not_found: 404,
  conflict: 409,
  not_allowed: 422,
  /** The Action was cancelled by the user before it finished. */
  cancelled: 409,
  action_failed: 502,
};

/** The first validation problem, in the user's words. */
const firstIssue = (error: { issues: { message: string }[] }, fallback: string) =>
  error.issues[0]?.message ?? fallback;

/**
 * Streams a Teste de modelo as NDJSON (ADR-0010): one JSON object per line, tokens and then
 * one result. `start` throws SupervisorError before anything streams (→ JSON error with its
 * status). The test is aborted when the client goes away (Cancelar, closed tab).
 */
async function streamTest(
  reply: FastifyReply,
  start: (signal: AbortSignal) => AsyncIterable<ModelTestEvent>,
  onResult?: (result: ModelTestResult) => void,
) {
  const controller = new AbortController();
  let events: AsyncIterable<ModelTestEvent>;
  try {
    events = start(controller.signal);
  } catch (err) {
    if (err instanceof SupervisorError) {
      return reply.code(STATUS[err.code]).send({ error: err.code, message: err.message });
    }
    throw err;
  }
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-cache" });
  // The response's close (not the request's: on a POST that fires once the body is read).
  res.on("close", () => {
    if (!res.writableFinished) controller.abort();
  });
  try {
    for await (const e of events) {
      if (e.type === "result") onResult?.(e.result);
      if (!res.destroyed) res.write(`${JSON.stringify(e)}\n`);
    }
  } catch (err) {
    // Unexpected: the stream still ends with a result the UI understands.
    const message = err instanceof Error ? err.message : String(err);
    const result = failedResult("chat", `Falha inesperada: ${message}`);
    if (!res.destroyed) res.write(`${JSON.stringify({ type: "result", result })}\n`);
  }
  res.end();
}

export async function buildServer(opts: ServerOptions): Promise<FastifyInstance> {
  const { supervisor } = opts;
  // Closing also ends the connections that never finish on their own: the SSE stream an open
  // page keeps and the Gateway's streaming answers (both reply.hijack()). Without it, Ctrl+C
  // or "Sair" waits forever while a page is open. An agent mid-answer sees the connection drop.
  const app = Fastify({ logger: false, forceCloseConnections: true });
  const allowedHosts = new Set([
    `127.0.0.1:${opts.port}`,
    `localhost:${opts.port}`,
    `[::1]:${opts.port}`,
  ]);

  // Only this machine's own pages may talk to the Daemon: reject foreign Host headers
  // (DNS rebinding) and non-JSON POSTs (cross-site "simple" requests skip CORS preflight).
  app.addHook("onRequest", async (req, reply) => {
    if (!allowedHosts.has(req.headers.host ?? "")) {
      return reply
        .code(403)
        .send({ error: "bad_request", message: tr("Host não permitido.", "Host not allowed.") });
    }
    if (req.method === "POST" && !req.headers["content-type"]?.startsWith("application/json")) {
      return reply
        .code(415)
        .send({ error: "bad_request", message: "Content-Type deve ser application/json." });
    }
  });

  const usage = opts.usage ?? createUsageLog();

  // Settings: what the user chose, plus what it is doing now; every change goes to the SSE.
  const settingsStore = opts.settings ?? createMemorySettingsStore();
  let settings = await settingsStore.load();
  const applyLanguage = () => setLanguage(settings.language ?? opts.systemLanguage ?? "pt-BR");
  applyLanguage();
  opts.onSettings?.(settings);
  const settingsListeners = new Set<(view: SettingsView) => void>();

  // Avisos the Daemon raises itself (an agent's Ação, ADR-0012), next to the Supervisor's.
  const noticeListeners = new Set<(n: Notice) => void>();
  let agentNoticeSeq = 0;

  // The MCP endpoint (ADR-0011) reads through getters; at the "control" level (ADR-0012) it
  // also gets the Supervisor's Ações and test, with their locks, and nothing else.
  const mcp = createMcpEndpoint({
    view: {
      version: opts.version ?? "0.0.0",
      snapshot: () => supervisor.getSnapshot(),
      metrics: () => opts.metrics?.latest() ?? null,
      activity: () => opts.activity?.list() ?? [],
      servers: () => opts.servers?.list() ?? [],
      usage: () => usage.days(),
    },
    activity: opts.activity,
    control: {
      perform: (action) => supervisor.perform(action),
      test: (request, signal) => supervisor.test(request, signal),
    },
    onAgentAction: (a) => {
      const notice: Notice = {
        id: `agent-${++agentNoticeSeq}`,
        level: "info",
        runtimeId: a.runtimeId,
        message: agentActionText(a.client, a.action),
        at: new Date().toISOString(),
      };
      for (const l of noticeListeners) l(notice);
    },
    port: opts.port,
    level: settings.mcp.level,
  });
  registerMcpRoutes(app, mcp);
  const settingsView = (): SettingsView => ({
    mcp: {
      level: mcp.level,
      url: `http://127.0.0.1:${opts.port}/mcp`,
      sessions: mcp.sessions(),
    },
    gateway: { ...settings.gateway, url: `http://127.0.0.1:${opts.port}${GATEWAY_PATH}` },
    llamacpp: settings.llamacpp,
    context: settings.context,
    ...(opts.host && { host: opts.host }),
    updates: settings.updates,
    language: { choice: settings.language, current: language() },
  });

  // The Gateway (ADR-0013): agents use the Runtimes' models through the Reator, measured.
  registerGatewayRoutes(
    app,
    createGateway({
      settings: () => settings.gateway,
      snapshot: () => supervisor.getSnapshot(),
      upstreams: opts.upstreams ?? DEFAULT_UPSTREAMS,
      ...(opts.upstreamFor && { upstreamFor: opts.upstreamFor }),
      usage,
    }),
  );
  app.get("/api/usage", () => usage.view());
  app.post("/api/usage/clear", async () => {
    await usage.clear();
    return { ok: true };
  });

  app.get("/api/storage", async (_req, reply) => {
    if (!opts.storage) {
      return reply.code(404).send({
        error: "not_found",
        message: tr("Armazenamento indisponível.", "Storage unavailable."),
      });
    }
    return opts.storage();
  });
  app.post("/api/removed/forget", async (req, reply) => {
    const parsed = ForgetRemovedRequest.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "bad_request", message: "Informe o id." });
    }
    if (!opts.removed?.forget(parsed.data.id)) {
      return reply
        .code(404)
        .send({ error: "not_found", message: tr("Não está em Removidos.", "Not in Removed.") });
    }
    return { ok: true };
  });

  app.get("/api/load-check", async (req, reply) => {
    const q = LoadCheckQuery.safeParse(req.query);
    if (!q.success) {
      return reply.code(400).send({
        error: "bad_request",
        message: firstIssue(q.error, tr("Pedido inválido.", "Invalid request.")),
      });
    }
    return { check: (await opts.loadCheck?.(q.data.runtimeId, q.data.modelId)) ?? null };
  });

  app.get("/api/llamacpp/assistant", async (req, reply) => {
    if (!opts.assistant) {
      return reply.code(404).send({
        error: "not_found",
        message: tr("Assistente indisponível.", "Assistant unavailable."),
      });
    }
    const q = AssistantQuery.safeParse(req.query);
    if (!q.success) {
      return reply.code(400).send({
        error: "bad_request",
        message: firstIssue(q.error, tr("Pedido inválido.", "Invalid request.")),
      });
    }
    const view = await opts.assistant(q.data);
    if ("problem" in view) {
      return reply.code(404).send({ error: "not_found", message: view.problem });
    }
    return view;
  });
  const publishSettings = () => {
    const view = settingsView();
    for (const l of settingsListeners) l(view);
  };

  const stopSessions = mcp.onSessionsChange(publishSettings);
  app.addHook("onClose", async () => {
    stopSessions();
    await mcp.close();
  });

  app.get("/api/settings", () => settingsView());

  app.post("/api/settings", async (req, reply) => {
    // Any part of the settings; what is left out stays as it is.
    const parsed = SettingsPatch.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: "bad_request",
        message: firstIssue(parsed.error, tr("Configuração inválida.", "Invalid settings.")),
      });
    }
    const next: Settings = {
      mcp: parsed.data.mcp ?? settings.mcp,
      gateway: { ...settings.gateway, ...parsed.data.gateway },
      llamacpp: { ...settings.llamacpp, ...parsed.data.llamacpp },
      context: { ...settings.context, ...parsed.data.context },
      updates: { ...settings.updates, ...parsed.data.updates },
      language: parsed.data.language === undefined ? settings.language : parsed.data.language,
    };
    if (parsed.data.llamacpp) {
      const problem = await opts.checkLlamaCpp?.(next.llamacpp);
      if (problem) return reply.code(400).send({ error: "bad_request", message: problem });
    }
    settings = next;
    applyLanguage();
    await settingsStore.save(settings);
    opts.onSettings?.(settings);
    await mcp.setLevel(settings.mcp.level);
    publishSettings();
    return settingsView();
  });

  // The update's buttons, for browser tabs (ADR-0024): a command from a closed list, nothing else.
  app.post("/api/updates", (req, reply) => {
    const parsed = UpdateRequest.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: "bad_request",
        message: tr("Pedido de atualização inválido.", "Invalid update request."),
      });
    }
    if (!opts.updater?.status()) {
      return reply.code(404).send({
        error: "not_found",
        message: tr(
          "Este Reator não se atualiza por aqui.",
          "This Reator can't be updated from here.",
        ),
      });
    }
    opts.updater.run(parsed.data.command);
    return { ok: true };
  });

  app.get("/api/health", () => ({ app: APP_ID, version: opts.version ?? "0.0.0" }));

  app.get("/api/snapshot", () => supervisor.getSnapshot());

  app.get("/api/metrics", () => opts.metrics?.latest() ?? null);

  app.get("/api/activity", () => opts.activity?.list() ?? []);

  app.get("/api/servers", () => opts.servers?.list() ?? []);

  /** Checks every address now (the Servidores tab calls it when it opens). */
  app.post("/api/servers/refresh", async () => {
    await opts.servers?.refresh();
    return opts.servers?.list() ?? [];
  });

  app.post("/api/servers", async (req, reply) => {
    const url = (req.body as { url?: unknown } | null)?.url;
    if (!opts.servers || typeof url !== "string") {
      return reply.code(400).send({
        error: "bad_request",
        message: tr("Informe o endereço (url).", "Give the address (url)."),
      });
    }
    try {
      return await opts.servers.add(url);
    } catch (err) {
      if (err instanceof InvalidServerUrlError) {
        return reply.code(400).send({ error: "bad_request", message: err.message });
      }
      throw err;
    }
  });

  app.post("/api/servers/remove", async (req, reply) => {
    const url = (req.body as { url?: unknown } | null)?.url;
    if (!opts.servers || typeof url !== "string") {
      return reply.code(400).send({
        error: "bad_request",
        message: tr("Informe o endereço (url).", "Give the address (url)."),
      });
    }
    await opts.servers.remove(url);
    return { ok: true };
  });

  // Finished tests go to the Histórico (cancelled ones are skipped by the log itself).
  const stopRecording = supervisor.subscribe((e) => {
    if (e.type !== "test") return;
    opts.activity?.recordTest({
      runtimeId: e.runtimeId,
      modelId: e.modelId,
      model: e.model,
      result: e.result,
    });
  });
  app.addHook("onClose", (_app, done) => {
    stopRecording();
    done();
  });

  /** Teste de modelo on a Runtime's loaded model. Model ids may contain "/": URL-encode them. */
  app.post(
    "/api/models/:runtimeId/:modelId/test",
    async (req: FastifyRequest<{ Params: { runtimeId: string; modelId: string } }>, reply) => {
      const parsed = ModelTestRequest.safeParse(req.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          error: "bad_request",
          message: firstIssue(parsed.error, tr("Pedido inválido.", "Invalid request.")),
        });
      }
      const { runtimeId, modelId } = req.params;
      return streamTest(reply, (signal) =>
        supervisor.test({ runtimeId, modelId, prompt: parsed.data.prompt }, signal),
      );
    },
  );

  /** Teste de modelo on a listed server; a server that is a Runtime goes through the Supervisor. */
  app.post("/api/servers/test", async (req, reply) => {
    const parsed = ServerTestRequest.safeParse(req.body);
    if (!parsed.success || !opts.servers) {
      return reply.code(400).send({
        error: "bad_request",
        message: parsed.success
          ? tr("Sem servidores.", "No servers.")
          : firstIssue(parsed.error, tr("Pedido inválido.", "Invalid request.")),
      });
    }
    const { url, modelId, prompt } = parsed.data;
    const servers = opts.servers;
    const server = servers.list().find((s) => s.url === (normalizeServerUrl(url) ?? url));
    const runtimeId = server?.runtimeId;
    if (runtimeId && supervisor.getSnapshot().runtimes.some((r) => r.id === runtimeId)) {
      return streamTest(reply, (signal) => supervisor.test({ runtimeId, modelId, prompt }, signal));
    }
    return streamTest(
      reply,
      (signal) => servers.test({ url, modelId, prompt }, signal),
      (result) =>
        opts.activity?.recordTest({
          runtimeId: null,
          server: server ? { url: server.url, name: server.name } : { url, name: url },
          modelId,
          result,
        }),
    );
  });

  app.post("/api/activity/clear", (_req, reply) => {
    if (!opts.activity)
      return reply
        .code(404)
        .send({ error: "not_found", message: tr("Sem histórico.", "No history.") });
    opts.activity.clear();
    return { ok: true };
  });

  app.get("/api/events", (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    const send = (event: string, data: unknown) =>
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    send(SSE_EVENTS.snapshot, supervisor.getSnapshot());
    const unsubscribe = supervisor.subscribe((e) => {
      if (e.type === "snapshot") send(SSE_EVENTS.snapshot, e.snapshot);
      if (e.type === "notice") send(SSE_EVENTS.notice, e.notice);
    });
    const onNotice = (n: Notice) => send(SSE_EVENTS.notice, n);
    noticeListeners.add(onNotice);
    if (opts.activity) send(SSE_EVENTS.activity, opts.activity.list());
    const unsubscribeActivity = opts.activity?.subscribe((list) => send(SSE_EVENTS.activity, list));
    if (opts.servers) send(SSE_EVENTS.servers, opts.servers.list());
    const unsubscribeServers = opts.servers?.subscribe((list) => send(SSE_EVENTS.servers, list));
    send(SSE_EVENTS.settings, settingsView());
    send(SSE_EVENTS.usage, usage.view());
    const unsubscribeUsage = usage.subscribe((v) => send(SSE_EVENTS.usage, v));
    const onSettings = (view: SettingsView) => send(SSE_EVENTS.settings, view);
    settingsListeners.add(onSettings);
    send(SSE_EVENTS.updates, opts.updater?.status() ?? null);
    const unsubscribeUpdates = opts.updater?.subscribe((s) => send(SSE_EVENTS.updates, s));
    const latest = opts.metrics?.latest();
    if (latest) send(SSE_EVENTS.metrics, latest);
    const unsubscribeMetrics = opts.metrics?.subscribe((m) => send(SSE_EVENTS.metrics, m));
    const ping = setInterval(() => res.write(": ping\n\n"), opts.sseHeartbeatMs ?? 15_000);
    req.raw.on("close", () => {
      unsubscribe();
      unsubscribeMetrics?.();
      unsubscribeActivity?.();
      unsubscribeServers?.();
      unsubscribeUsage();
      unsubscribeUpdates?.();
      settingsListeners.delete(onSettings);
      noticeListeners.delete(onNotice);
      clearInterval(ping);
    });
  });

  app.post("/api/actions", async (req, reply) => {
    const parsed = Action.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: "bad_request",
        message: parsed.error.issues[0]?.message ?? tr("Ação inválida.", "Invalid action."),
      });
    }
    try {
      await supervisor.perform(parsed.data);
      return { ok: true };
    } catch (err) {
      if (err instanceof SupervisorError && err.code === "cancelled") {
        // The user cancelled it: not an error, so no failed request in the browser.
        return { ok: false, cancelled: true, message: err.message };
      }
      if (err instanceof SupervisorError) {
        return reply.code(STATUS[err.code]).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  if (opts.webDir && existsSync(opts.webDir)) {
    await app.register(fastifyStatic, { root: opts.webDir });
  } else {
    app.get("/", (_req, reply) =>
      reply
        .type("text/html")
        .send(
          tr(
            "<p>UI não compilada. Rode <code>npm run build</code>.</p>",
            "<p>UI not built. Run <code>npm run build</code>.</p>",
          ),
        ),
    );
  }

  return app;
}

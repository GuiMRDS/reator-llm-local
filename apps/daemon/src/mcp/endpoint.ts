import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import {
  isInitializeRequest,
  type ServerNotification,
  type ServerRequest,
} from "@modelcontextprotocol/sdk/types.js";
import { APP_ID, type McpLevel, type McpSession } from "@reator-llm-local/shared";
import {
  McpActionOutput,
  McpModelInput,
  McpRuntimeInput,
  McpTestOutput,
  McpBenchmarksInput,
  McpBenchmarksOutput,
  McpListModelsInput,
  McpListModelsOutput,
  McpListServersOutput,
  McpNoInput,
  McpRecommendInput,
  McpRecommendOutput,
  McpResourcesOutput,
  McpStatusOutput,
  McpTokenUsageInput,
  McpTokenUsageOutput,
} from "@reator-llm-local/shared/mcp";
import { sanitizeClientName, type ActivityLog } from "@reator-llm-local/core";
import {
  getModelBenchmarks,
  getResources,
  getStatus,
  getTokenUsage,
  listModels,
  listServers,
  recommendModel,
  summaries,
  type ReatorReadView,
} from "./tools.ts";
import {
  describeAction,
  McpToolError,
  runAction,
  runTest,
  type McpAllowedAction,
  type ReatorControl,
} from "./control.ts";

/** Path of the endpoint on the Daemon. */
export const MCP_PATH = "/mcp";

const READ_HELP = `Use get_status and list_models to see what is installed and in memory, get_resources for free CPU, RAM, GPU and VRAM, list_servers for the addresses of every local AI server, get_model_benchmarks for measured speeds, and recommend_model to pick a model that is already loaded.
To use a model, call the Runtime's own API at the addresses list_servers and recommend_model return (Ollama API or OpenAI-compatible).`;

/** What the server tells agents on initialize, by level (ADR-0012). */
const instructions = (level: McpLevel) =>
  level === "control"
    ? `The Reator watches and controls the AI Runtimes (Ollama, LM Studio) on this machine. The user allowed control: start_runtime, stop_runtime, load_model, unload_model, cancel and test_model run the same actions as the Reator's buttons, with the same locks, and the user sees each one on screen. Loading takes up to a minute; if a tool answers "still in progress", follow it with get_status. Mind the user's work: unloading or stopping affects every app using that model.
${READ_HELP}`
    : `The Reator watches the AI Runtimes (Ollama, LM Studio) on this machine. At the level the user chose it is read-only: it never starts, stops, loads, unloads or tests a model.
${READ_HELP} Loading a model is the user's choice, made in the Reator.`;

/** Every MCP tool here only reads (ADR-0011). */
const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/** An agent asked for an Ação or a test (ADR-0012): the Daemon shows it as an Aviso. */
export interface AgentAction {
  client: string;
  tool: string;
  action: string;
  runtimeId: string;
  modelId?: string;
}

export interface McpEndpointOptions {
  view: ReatorReadView;
  /** Where calls are recorded ("consultou via MCP", "pediu: …"). */
  activity?: Pick<ActivityLog, "recordQuery" | "recordAgentAction"> | undefined;
  /** The Supervisor's Ações and test; without it the level can't go past "read". */
  control?: ReatorControl | undefined;
  /** Called for every Ação or test an agent asks for. */
  onAgentAction?: ((action: AgentAction) => void) | undefined;
  port: number;
  level: McpLevel;
  /** Past this, a control tool answers "still in progress" (the Ação keeps running). */
  actionWaitMs?: number;
  /** More than this and the session idle the longest is closed. */
  maxSessions?: number;
  /** A session with no request for this long is closed. */
  idleMs?: number;
  now?: () => number;
}

export interface McpEndpoint {
  readonly level: McpLevel;
  /**
   * Any change closes every open session (ADR-0012): clients reconnect and get the tools of
   * the new level. "off" makes /mcp answer 404.
   */
  setLevel(level: McpLevel): Promise<void>;
  /** Agents connected now, oldest first. */
  sessions(): McpSession[];
  /** Called when a session opens or closes. */
  onSessionsChange(listener: () => void): () => void;
  close(): Promise<void>;
}

interface Session {
  server: McpServer;
  transport: StreamableHTTPServerTransport;
  startedAt: number;
  lastAt: number;
}

/** The text block: a one-line summary for the agent, then the same JSON as structuredContent. */
const answer = <T extends object>(summary: string, data: T) => ({
  content: [{ type: "text" as const, text: `${summary}\n\n${JSON.stringify(data, null, 1)}` }],
  structuredContent: data as T & Record<string, unknown>,
});

/** What a session at the "control" level gets on top of the read tools. */
interface ControlOptions {
  control: ReatorControl;
  /** The level now: a tool refuses if it changed since the session opened. */
  level: () => McpLevel;
  /** Records the request (Histórico + Aviso) before it runs. */
  asked: (
    tool: string,
    action: McpAllowedAction | { kind: "test"; runtimeId: string; modelId: string },
  ) => void;
  waitMs: number | undefined;
}

/** A tool error the agent reads, instead of a protocol error. */
const toolError = (err: unknown) => {
  if (!(err instanceof McpToolError)) throw err;
  return { content: [{ type: "text" as const, text: err.message }], isError: true };
};

/** One MCP server per session: the tools and resources, each call recorded. */
function createMcpServer(
  view: ReatorReadView,
  record: (tool: string) => void,
  ctl?: ControlOptions,
): McpServer {
  const server = new McpServer(
    { name: APP_ID, title: "Reator LLM Local", version: view.version },
    { instructions: instructions(ctl ? "control" : "read") },
  );

  server.registerTool(
    "get_status",
    {
      title: "Reator status",
      description:
        "State of the Daemon and of each local AI Runtime (Ollama, LM Studio): installed, running, version, and the action or model test in progress, if any. Read-only.",
      inputSchema: McpNoInput,
      outputSchema: McpStatusOutput,
      annotations: READ_ONLY,
    },
    () => {
      record("get_status");
      const out = getStatus(view);
      return answer(summaries.get_status(out), out);
    },
  );

  server.registerTool(
    "list_models",
    {
      title: "Local models",
      description:
        "Models of each Runtime with kind (chat or embedding), size on disk, parameters, quantization, and whether each is loaded with the RAM and VRAM it takes. Read-only: never loads anything.",
      inputSchema: McpListModelsInput,
      outputSchema: McpListModelsOutput,
      annotations: READ_ONLY,
    },
    (input) => {
      record("list_models");
      const out = listModels(view, input);
      return answer(summaries.list_models(out), out);
    },
  );

  server.registerTool(
    "get_resources",
    {
      title: "Machine resources",
      description:
        "Latest sample (every ~2.5 s) of CPU, RAM, GPU and VRAM, used and free, and how much the local AI Runtimes' processes use. Bytes and percentages (0-100).",
      inputSchema: McpNoInput,
      outputSchema: McpResourcesOutput,
      annotations: READ_ONLY,
    },
    () => {
      record("get_resources");
      const out = getResources(view);
      return answer(summaries.get_resources(out), out);
    },
  );

  server.registerTool(
    "list_servers",
    {
      title: "Local AI servers",
      description:
        "AI servers answering on this machine's well-known ports and the addresses the user added (maybe other machines), with their Ollama and OpenAI-compatible base URLs and the models they expose. Read-only: returns the Reator's last check (every 15 s).",
      inputSchema: McpNoInput,
      outputSchema: McpListServersOutput,
      annotations: READ_ONLY,
    },
    () => {
      record("list_servers");
      const out = listServers(view);
      return answer(summaries.list_servers(out), out);
    },
  );

  server.registerTool(
    "get_model_benchmarks",
    {
      title: "Model benchmarks",
      description:
        "Latest Teste de modelo results per model from the Reator's history: tokens per second, time to first token, total time, date. The user runs these tests in the Reator; this tool never runs one.",
      inputSchema: McpBenchmarksInput,
      outputSchema: McpBenchmarksOutput,
      annotations: READ_ONLY,
    },
    (input) => {
      record("get_model_benchmarks");
      const out = getModelBenchmarks(view, input);
      return answer(summaries.get_model_benchmarks(out), out);
    },
  );

  server.registerTool(
    "recommend_model",
    {
      title: "Recommend a loaded model",
      description:
        "Suggests the best model that is ALREADY LOADED for a task (chat or embedding), using the latest benchmarks and an optional minimum speed, with the addresses to call it. When none fits it says why. Never loads a model.",
      inputSchema: McpRecommendInput,
      outputSchema: McpRecommendOutput,
      annotations: READ_ONLY,
    },
    (input) => {
      record("recommend_model");
      const out = recommendModel(view, input);
      return answer(summaries.recommend_model(out), out);
    },
  );

  server.registerTool(
    "get_token_usage",
    {
      title: "Tokens spent on local models",
      description:
        "Tokens agents spent on local models through the Reator's Gateway (requests, input and output tokens), by agent and by model, for today or the last 7, 30 or 90 days. Only requests that went through http://127.0.0.1:4317/gateway are counted; cloud APIs are not.",
      inputSchema: McpTokenUsageInput,
      outputSchema: McpTokenUsageOutput,
      annotations: READ_ONLY,
    },
    (input) => {
      record("get_token_usage");
      const out = getTokenUsage(view, input);
      return answer(summaries.get_token_usage(out), out);
    },
  );

  if (ctl) registerControlTools(server, view, ctl);

  const resource = (name: string, uri: string, description: string, read: () => unknown) =>
    server.registerResource(
      name,
      uri,
      { title: name, description, mimeType: "application/json" },
      (u) => {
        record(uri);
        return {
          contents: [
            { uri: u.href, mimeType: "application/json", text: JSON.stringify(read(), null, 1) },
          ],
        };
      },
    );
  resource(
    "snapshot",
    "reator://snapshot",
    "Current Snapshot: Runtimes, their state, models and loaded instances.",
    () => view.snapshot(),
  );
  resource(
    "metrics",
    "reator://metrics",
    "Latest metrics sample of the machine and the Runtimes' processes (null right after start).",
    () => view.metrics(),
  );

  return server;
}

/** The control tools (ADR-0012): the Supervisor's Ações and Teste de modelo, nothing else. */
function registerControlTools(server: McpServer, view: ReatorReadView, ctl: ControlOptions) {
  const act = (tool: string, action: McpAllowedAction) => async (extra: ToolExtra) => {
    if (ctl.level() !== "control") {
      return toolError(
        new McpToolError("not_allowed: the user switched the Reator's MCP to read-only."),
      );
    }
    ctl.asked(tool, action);
    const token = extra._meta?.progressToken;
    try {
      const out = await runAction(view, ctl.control, action, {
        ...(ctl.waitMs !== undefined ? { waitMs: ctl.waitMs } : {}),
        // Clients that support it reset their timeout on progress.
        onProgress: (ms) => {
          if (token === undefined) return;
          void extra
            .sendNotification({
              method: "notifications/progress",
              params: {
                progressToken: token,
                progress: Math.round(ms / 1000),
                message: `${describeAction(view, action)}: ${Math.round(ms / 1000)} s`,
              },
            })
            .catch(() => {});
        },
      });
      return answer(out.message, out);
    } catch (err) {
      return toolError(err);
    }
  };

  server.registerTool(
    "start_runtime",
    {
      title: "Start a Runtime",
      description:
        "Starts a local AI Runtime (Ollama, LM Studio), like the Reator's 'Ligar' button. Ollama's first start can take ~40 s.",
      inputSchema: McpRuntimeInput,
      outputSchema: McpActionOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    ({ runtimeId }, extra) => act("start_runtime", { kind: "start", runtimeId })(extra),
  );
  server.registerTool(
    "stop_runtime",
    {
      title: "Stop a Runtime",
      description:
        "Stops a Runtime, like 'Desligar'. Every model it has in memory goes away, for every app using it.",
      inputSchema: McpRuntimeInput,
      outputSchema: McpActionOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    ({ runtimeId }, extra) => act("stop_runtime", { kind: "stop", runtimeId })(extra),
  );
  server.registerTool(
    "load_model",
    {
      title: "Load a model",
      description:
        "Loads a model into memory (RAM/VRAM) so it answers fast, like 'Carregar'. Takes up to a minute; check get_resources for free VRAM first.",
      inputSchema: McpModelInput,
      outputSchema: McpActionOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    ({ runtimeId, modelId }, extra) =>
      act("load_model", { kind: "load", runtimeId, modelId })(extra),
  );
  server.registerTool(
    "unload_model",
    {
      title: "Unload a model",
      description:
        "Takes a model out of memory, like 'Descarregar'. Never touches the model's files.",
      inputSchema: McpModelInput,
      outputSchema: McpActionOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    ({ runtimeId, modelId }, extra) =>
      act("unload_model", { kind: "unload", runtimeId, modelId })(extra),
  );
  server.registerTool(
    "cancel",
    {
      title: "Cancel a start or a load",
      description:
        "Stops what is starting the Runtime or loading a model on it, and undoes it, like 'Cancelar'. Also stops a model test.",
      inputSchema: McpRuntimeInput,
      outputSchema: McpActionOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    ({ runtimeId }, extra) => act("cancel", { kind: "cancel", runtimeId })(extra),
  );
  server.registerTool(
    "test_model",
    {
      title: "Test a loaded model",
      description:
        "Teste de modelo: one short fixed question (or one embedding) to a model that is already loaded, returning time to first token, tokens per second and total time. Never loads the model; holds the Runtime like an action while it runs.",
      inputSchema: McpModelInput,
      outputSchema: McpTestOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ runtimeId, modelId }, extra) => {
      if (ctl.level() !== "control") {
        return toolError(
          new McpToolError("not_allowed: the user switched the Reator's MCP to read-only."),
        );
      }
      ctl.asked("test_model", { kind: "test", runtimeId, modelId });
      try {
        const out = await runTest(ctl.control, { runtimeId, modelId }, extra.signal);
        const speed =
          out.tokensPerSecond !== null
            ? `${Math.round(out.tokensPerSecond * 10) / 10} tokens/s`
            : "";
        return answer(
          out.outcome === "ok"
            ? `Answered. ${speed}`.trim()
            : `Test ${out.outcome}: ${out.reason ?? ""}`.trim(),
          out,
        );
      } catch (err) {
        return toolError(err);
      }
    },
  );
}

/** What a tool callback receives besides its input. */
type ToolExtra = RequestHandlerExtra<ServerRequest, ServerNotification>;

/**
 * The MCP endpoint of the Daemon (ADR-0011, ADR-0012): Streamable HTTP with sessions kept in
 * memory, off by default, read-only or control by the user's choice. Register its routes with
 * `registerMcpRoutes`.
 */
export function createMcpEndpoint(
  opts: McpEndpointOptions,
): McpEndpoint & { handle(req: FastifyRequest, reply: FastifyReply): Promise<void> } {
  const maxSessions = opts.maxSessions ?? 16;
  const idleMs = opts.idleMs ?? 30 * 60_000;
  const now = opts.now ?? Date.now;
  const sessions = new Map<string, Session>();
  const listeners = new Set<() => void>();
  let level: McpLevel = opts.control || opts.level !== "control" ? opts.level : "read";
  const origins = new Set([`http://127.0.0.1:${opts.port}`, `http://localhost:${opts.port}`]);

  const changed = () => {
    for (const l of listeners) l();
  };

  const clientOf = (s: Session) => sanitizeClientName(s.server.server.getClientVersion()?.name);

  async function drop(id: string) {
    const s = sessions.get(id);
    if (!s) return;
    sessions.delete(id);
    await s.transport.close().catch(() => {});
    await s.server.close().catch(() => {});
    changed();
  }

  // Idle sessions go away on their own; the timer doesn't keep the process alive.
  const sweep = setInterval(
    () => {
      for (const [id, s] of sessions) if (now() - s.lastAt > idleMs) void drop(id);
    },
    Math.min(idleMs, 60_000),
  );
  sweep.unref();

  const fail = (reply: FastifyReply, status: number, message: string) =>
    reply.code(status).send({ jsonrpc: "2.0", error: { code: -32000, message }, id: null });

  async function handle(req: FastifyRequest, reply: FastifyReply) {
    if (level === "off") {
      return reply.code(404).send({ error: "not_found", message: "MCP desligado." });
    }
    // Browsers send Origin: only the Reator's own pages may call. CLI agents send none.
    const origin = req.headers.origin;
    if (origin !== undefined && !origins.has(origin)) {
      return fail(reply, 403, "Origin not allowed.");
    }
    if (req.method === "GET") {
      // Nothing is ever pushed to clients: no server-to-client stream.
      return reply.code(405).header("allow", "POST, DELETE").send();
    }
    if (req.method !== "POST" && req.method !== "DELETE") {
      return reply.code(405).header("allow", "POST, DELETE").send();
    }

    const id = req.headers["mcp-session-id"];
    if (typeof id === "string") {
      const s = sessions.get(id);
      // Unknown or expired: the spec has the client start a new session on 404.
      if (!s) return fail(reply, 404, "Session not found.");
      s.lastAt = now();
      reply.hijack();
      await s.transport.handleRequest(req.raw, reply.raw, req.body);
      return;
    }
    if (req.method !== "POST" || !isInitializeRequest(req.body)) {
      return fail(reply, 400, "No session: send initialize first.");
    }

    // A new session; past the limit, the one idle the longest makes room.
    if (sessions.size >= maxSessions) {
      const oldest = [...sessions].sort((a, b) => a[1].lastAt - b[1].lastAt)[0];
      if (oldest) await drop(oldest[0]);
    }
    // The server's callbacks need the session, which needs the server: a late-bound ref.
    const ref: { session?: Session } = {};
    const record = (tool: string) => {
      const s = ref.session;
      if (!s) return;
      s.lastAt = now();
      opts.activity?.recordQuery({ client: clientOf(s), tool });
    };
    const control = opts.control;
    const server = createMcpServer(
      opts.view,
      record,
      level === "control" && control
        ? {
            control,
            level: () => level,
            waitMs: opts.actionWaitMs,
            asked: (tool, action) => {
              const s = ref.session;
              if (s) s.lastAt = now();
              const request: AgentAction = {
                client: s ? clientOf(s) : sanitizeClientName(undefined),
                tool,
                action: describeAction(opts.view, action),
                runtimeId: action.runtimeId,
                ...("modelId" in action && action.modelId ? { modelId: action.modelId } : {}),
              };
              opts.activity?.recordAgentAction(request);
              opts.onAgentAction?.(request);
            },
          }
        : undefined,
    );
    // POSTs answer as SSE so a long Ação can send progress (ADR-0012).
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (sid) => {
        if (!ref.session) return;
        sessions.set(sid, ref.session);
        changed();
      },
      onsessionclosed: (sid) => {
        void drop(sid);
      },
    });
    ref.session = { server, transport, startedAt: now(), lastAt: now() };
    await server.connect(transport);
    reply.hijack();
    await transport.handleRequest(req.raw, reply.raw, req.body);
    // The client's name is only known once initialize was handled: tell listeners again.
    if (transport.sessionId && sessions.has(transport.sessionId)) changed();
  }

  return {
    get level() {
      return level;
    },
    async setLevel(next) {
      const allowed = next === "control" && !opts.control ? "read" : next;
      if (allowed === level) return;
      level = allowed;
      await Promise.all([...sessions.keys()].map(drop));
    },
    sessions: () =>
      [...sessions.values()]
        .sort((a, b) => a.startedAt - b.startedAt)
        .map((s) => ({
          client: clientOf(s),
          startedAt: new Date(s.startedAt).toISOString(),
          lastAt: new Date(s.lastAt).toISOString(),
        })),
    onSessionsChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async close() {
      clearInterval(sweep);
      await Promise.all([...sessions.keys()].map(drop));
    },
    handle,
  };
}

/** Routes /mcp to the endpoint, for every method (the endpoint answers 404/405 itself). */
export function registerMcpRoutes(
  app: FastifyInstance,
  endpoint: ReturnType<typeof createMcpEndpoint>,
) {
  app.route({
    method: ["GET", "POST", "DELETE"],
    url: MCP_PATH,
    handler: (req, reply) => endpoint.handle(req, reply),
  });
}

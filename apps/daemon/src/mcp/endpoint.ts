import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { APP_ID, type McpSession } from "@reator-llm-local/shared";
import {
  McpBenchmarksInput,
  McpBenchmarksOutput,
  McpListModelsInput,
  McpListModelsOutput,
  McpListServersOutput,
  McpRecommendInput,
  McpRecommendOutput,
  McpResourcesOutput,
  McpStatusOutput,
} from "@reator-llm-local/shared/mcp";
import { sanitizeClientName, type ActivityLog } from "@reator-llm-local/core";
import {
  getModelBenchmarks,
  getResources,
  getStatus,
  listModels,
  listServers,
  recommendModel,
  summaries,
  type ReatorReadView,
} from "./tools.ts";

/** Path of the endpoint on the Daemon. */
export const MCP_PATH = "/mcp";

const INSTRUCTIONS = `The Reator watches the AI Runtimes (Ollama, LM Studio) on this machine. It is read-only: it never starts, stops, loads, unloads or tests a model.
Use get_status and list_models to see what is installed and in memory, get_resources for free CPU, RAM, GPU and VRAM, list_servers for the addresses of every local AI server, get_model_benchmarks for measured speeds, and recommend_model to pick a model that is already loaded.
To use a model, call the Runtime's own API at the addresses list_servers and recommend_model return (Ollama API or OpenAI-compatible). Loading a model is the user's choice, made in the Reator.`;

/** Every MCP tool here only reads (ADR-0011). */
const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

export interface McpEndpointOptions {
  view: ReatorReadView;
  /** Where calls are recorded ("consultou via MCP"). */
  activity?: Pick<ActivityLog, "recordQuery"> | undefined;
  port: number;
  enabled: boolean;
  /** More than this and the session idle the longest is closed. */
  maxSessions?: number;
  /** A session with no request for this long is closed. */
  idleMs?: number;
  now?: () => number;
}

export interface McpEndpoint {
  readonly enabled: boolean;
  /** Turning it off closes every open session; /mcp then answers 404. */
  setEnabled(on: boolean): Promise<void>;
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

/** One MCP server per session: the tools and resources, each call recorded. */
function createMcpServer(view: ReatorReadView, record: (tool: string) => void): McpServer {
  const server = new McpServer(
    { name: APP_ID, title: "Reator LLM Local", version: view.version },
    { instructions: INSTRUCTIONS },
  );

  server.registerTool(
    "get_status",
    {
      title: "Reator status",
      description:
        "State of the Daemon and of each local AI Runtime (Ollama, LM Studio): installed, running, version, and the action or model test in progress, if any. Read-only.",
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

/**
 * The MCP endpoint of the Daemon (ADR-0011): Streamable HTTP with sessions kept in memory,
 * plain JSON answers, off by default. Register its routes with `registerMcpRoutes`.
 */
export function createMcpEndpoint(
  opts: McpEndpointOptions,
): McpEndpoint & { handle(req: FastifyRequest, reply: FastifyReply): Promise<void> } {
  const maxSessions = opts.maxSessions ?? 16;
  const idleMs = opts.idleMs ?? 30 * 60_000;
  const now = opts.now ?? Date.now;
  const sessions = new Map<string, Session>();
  const listeners = new Set<() => void>();
  let enabled = opts.enabled;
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
    if (!enabled) {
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
    const server = createMcpServer(opts.view, record);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      enableJsonResponse: true,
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
    get enabled() {
      return enabled;
    },
    async setEnabled(on) {
      enabled = on;
      if (!on) await Promise.all([...sessions.keys()].map(drop));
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

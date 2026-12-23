import { createServer, type AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createMemorySettingsStore, type ServerDirectory } from "@reator-llm-local/core";
import {
  McpBenchmarksOutput,
  McpListModelsOutput,
  McpListServersOutput,
  McpRecommendOutput,
  McpResourcesOutput,
  McpStatusOutput,
} from "@reator-llm-local/shared/mcp";
import type { McpLevel } from "@reator-llm-local/shared";
import { buildServer } from "../src/server.ts";
import { makeWorld, type World } from "./mcp-fixtures.ts";

/** A free port: the Host guard is bound to the port, so it must be known before building. */
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => resolve(port));
    });
  });

const INIT = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "curl", version: "1" },
  },
};
const MCP_HEADERS = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};

describe("MCP endpoint, end to end (ADR-0011, ADR-0012)", () => {
  let w: World;
  let app: FastifyInstance;
  let port: number;
  let base: string;
  /** Every request the Daemon received: method and URL. */
  let seen: string[];
  let directory: ServerDirectory;
  /** The ServerDirectory's methods that send anything: none may run. */
  let probes: Record<"refresh" | "add" | "remove" | "test", ReturnType<typeof vi.fn>>;
  const clients: Client[] = [];

  const start = async (level: McpLevel) => {
    port = await freePort();
    base = `http://127.0.0.1:${port}`;
    app = await buildServer({
      supervisor: w.supervisor,
      activity: w.activity,
      metrics: {
        start() {},
        stop() {},
        latest: () => w.metrics.latest,
        subscribe: () => () => {},
        diskKindOf: () => Promise.resolve(null),
      },
      servers: directory,
      settings: createMemorySettingsStore({ mcp: { level } }),
      port,
      version: "9.9.9",
    });
    app.addHook("onRequest", async (req) => {
      seen.push(`${req.method} ${req.url}`);
    });
    await app.listen({ host: "127.0.0.1", port });
  };

  const connect = async (name = "Teste E2E") => {
    const client = new Client({ name, version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
    clients.push(client);
    return client;
  };

  beforeEach(async () => {
    w = await makeWorld();
    seen = [];
    probes = { refresh: vi.fn(), add: vi.fn(), remove: vi.fn(), test: vi.fn() };
    directory = {
      ...probes,
      start: vi.fn(),
      stop: vi.fn(),
      list: () => w.servers,
      subscribe: () => () => {},
    } as never;
  });
  afterEach(async () => {
    for (const c of clients.splice(0)) await c.close().catch(() => {});
    await app.close();
    await w.dispose();
  });

  it("answers every tool and resource through the SDK client, and changes nothing", async () => {
    await start("read");
    const perform = vi.spyOn(w.supervisor, "perform");
    const test = vi.spyOn(w.supervisor, "test");
    const snapshotBefore = JSON.stringify(w.supervisor.getSnapshot().runtimes);
    const client = await connect();

    expect(client.getInstructions()).toMatch(/read-only/);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "get_model_benchmarks",
      "get_resources",
      "get_status",
      "get_token_usage",
      "list_models",
      "list_servers",
      "recommend_model",
    ]);
    for (const t of tools) {
      expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      expect(t.outputSchema?.type).toBe("object");
    }
    // The JSON Schema comes from the zod schemas in packages/shared.
    const recommend = tools.find((t) => t.name === "recommend_model")!;
    expect(recommend.inputSchema).toMatchObject({
      properties: { kind: { enum: ["chat", "embedding"] } },
      required: ["kind"],
    });

    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const res = await client.callTool({ name, arguments: args });
      expect(res.isError).toBeFalsy();
      return res;
    };
    McpStatusOutput.parse((await call("get_status")).structuredContent);
    const models = McpListModelsOutput.parse(
      (await call("list_models", { loadedOnly: true })).structuredContent,
    );
    expect(models.models).toHaveLength(3);
    McpResourcesOutput.parse((await call("get_resources")).structuredContent);
    McpListServersOutput.parse((await call("list_servers")).structuredContent);
    McpBenchmarksOutput.parse((await call("get_model_benchmarks", { limit: 2 })).structuredContent);
    const rec = await call("recommend_model", { kind: "chat", minTokensPerSecond: 10 });
    const out = McpRecommendOutput.parse(rec.structuredContent);
    expect(out.recommended?.modelId).toBe("fast:1b");
    // The text block starts with the one-line summary, then the same JSON.
    const text = (rec.content as { type: string; text: string }[])[0]!.text;
    expect(text.split("\n")[0]).toBe(out.reason);

    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri).sort()).toEqual(["reator://metrics", "reator://snapshot"]);
    const snap = await client.readResource({ uri: "reator://snapshot" });
    const first = snap.contents[0] as { text: string };
    expect(JSON.parse(first.text).runtimes[0].id).toBe("ollama");

    // Bad input is refused by the schema, not run.
    const bad = await client.callTool({ name: "recommend_model", arguments: { kind: "image" } });
    expect(bad.isError).toBe(true);

    // Nothing changed: no Action, no test, no server probe, no write route.
    expect(perform).not.toHaveBeenCalled();
    expect(test).not.toHaveBeenCalled();
    expect(w.ollama.calls).toEqual([]);
    expect(w.ollama.prompts).toEqual([]);
    for (const fn of Object.values(probes)) {
      expect(fn).not.toHaveBeenCalled();
    }
    expect(seen.filter((r) => !r.endsWith(" /mcp"))).toEqual([]);
    expect(JSON.stringify(w.supervisor.getSnapshot().runtimes)).toBe(snapshotBefore);

    // The Histórico got one grouped event, with the client's name and no arguments.
    const queried = w.activity.list().filter((e) => e.kind === "queried");
    expect(queried).toHaveLength(1);
    expect(queried[0]!.mcp).toMatchObject({
      client: "Teste E2E",
      // Six tools and one resource; the refused call never ran.
      calls: 7,
      tools: [
        "get_status",
        "list_models",
        "get_resources",
        "list_servers",
        "get_model_benchmarks",
        "recommend_model",
        "reator://snapshot",
      ],
    });
    expect(JSON.stringify(queried[0])).not.toMatch(/minTokensPerSecond|loadedOnly/);
  });

  it("answers 404 while off, and works once switched on in the settings", async () => {
    await start("off");
    const off = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: MCP_HEADERS,
      body: JSON.stringify(INIT),
    });
    expect(off.status).toBe(404);
    await expect(connect()).rejects.toThrow();

    const on = await fetch(`${base}/api/settings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mcp: { level: "read" } }),
    });
    expect(on.status).toBe(200);
    // Listeners hear about the session with the client's name, before any call.
    const views: string[][] = [];
    const sse = await fetch(`${base}/api/events`);
    const reader = sse.body!.pipeThrough(new TextDecoderStream()).getReader();
    const client = await connect("Cursor");
    let buffer = "";
    while (!views.some((v) => v.includes("Cursor"))) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      for (const m of buffer.matchAll(/event: settings\ndata: (.*)\n/g)) {
        const data = JSON.parse(m[1]!) as { mcp: { sessions: { client: string }[] } };
        views.push(data.mcp.sessions.map((s) => s.client));
      }
    }
    await reader.cancel();
    expect(views.at(-1)).toEqual(["Cursor"]);
    await client.callTool({ name: "get_status", arguments: {} });
    const settings = (await (await fetch(`${base}/api/settings`)).json()) as {
      mcp: { sessions: { client: string }[] };
    };
    expect(settings.mcp.sessions.map((s) => s.client)).toEqual(["Cursor"]);
  });

  it("switching off closes the open sessions at once", async () => {
    await start("read");
    const client = await connect();
    await fetch(`${base}/api/settings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mcp: { level: "off" } }),
    });
    await expect(client.callTool({ name: "get_status", arguments: {} })).rejects.toThrow();
    const settings = (await (await fetch(`${base}/api/settings`)).json()) as {
      mcp: { sessions: unknown[] };
    };
    expect(settings.mcp.sessions).toEqual([]);
  });

  it("refuses a foreign Origin and a foreign Host", async () => {
    await start("read");
    const evil = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { ...MCP_HEADERS, origin: "https://evil.example" },
      body: JSON.stringify(INIT),
    });
    expect(evil.status).toBe(403);
    const own = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { ...MCP_HEADERS, origin: base },
      body: JSON.stringify(INIT),
    });
    expect(own.status).toBe(200);
    const host = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: { ...MCP_HEADERS, host: `evil.example:${port}` },
      payload: INIT,
    });
    expect(host.statusCode).toBe(403);
    expect(w.activity.list().some((e) => e.kind === "queried")).toBe(false);
  });

  it("has no server-to-client stream, and needs initialize first", async () => {
    await start("read");
    const get = await fetch(`${base}/mcp`, { headers: { accept: "text/event-stream" } });
    expect(get.status).toBe(405);
    const noSession = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: MCP_HEADERS,
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect(noSession.status).toBe(400);
    const unknown = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { ...MCP_HEADERS, "mcp-session-id": "nope" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect(unknown.status).toBe(404);
  });

  it("keeps at most 16 sessions, dropping the one idle the longest", async () => {
    await start("read");
    const first = await connect("primeiro");
    for (let i = 0; i < 16; i++) await connect(`cliente ${i}`);
    const settings = (await (await fetch(`${base}/api/settings`)).json()) as {
      mcp: { sessions: { client: string }[] };
    };
    expect(settings.mcp.sessions).toHaveLength(16);
    expect(settings.mcp.sessions.map((s) => s.client)).not.toContain("primeiro");
    await expect(first.callTool({ name: "get_status", arguments: {} })).rejects.toThrow();
  });
  const CONTROL_TOOLS = [
    "cancel",
    "load_model",
    "start_runtime",
    "stop_runtime",
    "test_model",
    "unload_model",
  ];

  it("hides the control tools at the read-only level", async () => {
    await start("read");
    const client = await connect();
    const names = (await client.listTools()).tools.map((t) => t.name);
    for (const t of CONTROL_TOOLS) expect(names).not.toContain(t);
  });

  it("declares the four hints and an input schema on every tool", async () => {
    await start("control");
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(13);
    for (const t of tools) {
      expect(t.annotations, t.name).toMatchObject({
        readOnlyHint: expect.any(Boolean),
        destructiveHint: expect.any(Boolean),
        idempotentHint: expect.any(Boolean),
        openWorldHint: expect.any(Boolean),
      });
      expect(t.inputSchema.type, t.name).toBe("object");
    }
  });

  it("at the control level, runs Ações through the Supervisor and shows each one", async () => {
    await start("control");
    const perform = vi.spyOn(w.supervisor, "perform");
    const sse = await fetch(`${base}/api/events`);
    const reader = sse.body!.pipeThrough(new TextDecoderStream()).getReader();
    const client = await connect("Claude Code");
    expect(client.getInstructions()).toMatch(/allowed control/);

    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const t of CONTROL_TOOLS) expect(names).toContain(t);
    expect(tools.find((t) => t.name === "unload_model")!.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
    });

    const res = await client.callTool({
      name: "unload_model",
      arguments: { runtimeId: "ollama", modelId: "slow:8b" },
    });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({ done: true });
    expect(perform).toHaveBeenCalledWith({
      kind: "unload",
      runtimeId: "ollama",
      modelId: "slow:8b",
    });

    // A refusal comes back as a tool error with the Supervisor's message.
    const refused = await client.callTool({
      name: "load_model",
      arguments: { runtimeId: "lmstudio", modelId: "nada" },
    });
    expect(refused.isError).toBe(true);

    const test = await client.callTool({
      name: "test_model",
      arguments: { runtimeId: "ollama", modelId: "fast:1b" },
    });
    expect(test.isError).toBeFalsy();
    expect(test.structuredContent).toMatchObject({ outcome: "ok" });

    // Histórico: one agent_action per request, with the agent's name.
    const asked = w.activity.list().filter((e) => e.kind === "agent_action");
    expect(asked.map((e) => e.text)).toEqual([
      "Claude Code pediu: testar fast:1b",
      "Claude Code pediu: carregar nada",
      "Claude Code pediu: descarregar slow:8b",
    ]);
    expect(asked[2]!.agent).toEqual({
      client: "Claude Code",
      tool: "unload_model",
      action: "descarregar slow:8b",
    });

    // Aviso on every open tab.
    let buffer = "";
    while (!buffer.includes("pediu: descarregar slow:8b")) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
    }
    await reader.cancel();
    expect(buffer).toMatch(/event: notice\ndata: .*Claude Code pediu: descarregar slow:8b/);
  });

  it("changing the level closes the sessions; clients reconnect to the new tools", async () => {
    await start("control");
    const client = await connect();
    await fetch(`${base}/api/settings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mcp: { level: "read" } }),
    });
    await expect(
      client.callTool({ name: "stop_runtime", arguments: { runtimeId: "ollama" } }),
    ).rejects.toThrow();
    const again = await connect();
    const names = (await again.listTools()).tools.map((t) => t.name);
    expect(names).not.toContain("stop_runtime");
    expect(w.supervisor.getSnapshot().runtimes[0]!.state).toBe("running");
  });
});

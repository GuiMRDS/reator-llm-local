import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  createMemorySettingsStore,
  createSupervisor,
  type RuntimeSupervisor,
  type SettingsStore,
} from "@reator-llm-local/core";
import { FakeProvider } from "@reator-llm-local/core/testing";
import { buildServer } from "../src/server.ts";

const PORT = 4317;
const HOST = { host: `127.0.0.1:${PORT}` };
const json = { ...HOST, "content-type": "application/json" };

describe("settings API (ADR-0011)", () => {
  let supervisor: RuntimeSupervisor;
  let store: SettingsStore;
  let app: FastifyInstance;

  beforeEach(async () => {
    supervisor = createSupervisor({
      providers: [new FakeProvider({ id: "ollama", displayName: "Ollama" })],
      systemMemory: () => ({ totalRamBytes: 1, freeRamBytes: 1 }),
    });
    await supervisor.start();
    store = createMemorySettingsStore();
    app = await buildServer({ supervisor, settings: store, port: PORT });
  });
  afterEach(async () => {
    await app.close();
    await supervisor.dispose();
  });

  it("has the MCP off by default and says where it would answer", async () => {
    const res = await app.inject({ url: "/api/settings", headers: HOST });
    expect(res.json()).toEqual({
      mcp: { level: "off", url: "http://127.0.0.1:4317/mcp", sessions: [] },
    });
  });

  it("saves the switch and answers with the new state", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/settings",
      headers: json,
      payload: { mcp: { level: "control" } },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().mcp.level).toBe("control");
    expect(await store.load()).toEqual({ mcp: { level: "control" } });
  });

  it("refuses a bad body and non-JSON posts", async () => {
    const bad = await app.inject({
      method: "POST",
      url: "/api/settings",
      headers: json,
      payload: { mcp: { level: "admin" } },
    });
    expect(bad.statusCode).toBe(400);
    const plain = await app.inject({
      method: "POST",
      url: "/api/settings",
      headers: { ...HOST, "content-type": "text/plain" },
      payload: JSON.stringify({ mcp: { level: "read" } }),
    });
    expect(plain.statusCode).toBe(415);
    expect(await store.load()).toEqual({ mcp: { level: "off" } });
  });

  it("starts from what was saved", async () => {
    await app.close();
    app = await buildServer({
      supervisor,
      settings: createMemorySettingsStore({ mcp: { level: "read" } }),
      port: PORT,
    });
    const res = await app.inject({ url: "/api/settings", headers: HOST });
    expect(res.json().mcp.level).toBe("read");
  });
});

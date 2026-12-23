import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  createMemorySettingsStore,
  createPlatform,
  createSupervisor,
  type RuntimeSupervisor,
  type SettingsStore,
} from "@reator-llm-local/core";
import { FakeProvider } from "@reator-llm-local/core/testing";
import { setLanguage } from "@reator-llm-local/shared";
import { buildServer } from "../src/server.ts";

const PORT = 4317;
const HOST = { host: `127.0.0.1:${PORT}` };
const json = { ...HOST, "content-type": "application/json" };

const GW_OFF = { enabled: false, allowLoad: false };
const LC = { serverPath: null, modelDirs: [] };
const CTX = { ollama: null, lmstudio: null };
const UPD = { check: null, skipped: null };
const EVIL = "C:/x/evil.exe";
const DIR = "D:/Modelos";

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
      gateway: { enabled: false, allowLoad: false, url: "http://127.0.0.1:4317/gateway" },
      llamacpp: LC,
      context: CTX,
      updates: UPD,
      language: { choice: null, current: "pt-BR" },
    });
  });

  it("speaks the system's language until the user picks one (ADR-0023)", async () => {
    const saved = createMemorySettingsStore();
    const english = await buildServer({
      supervisor,
      settings: saved,
      systemLanguage: "en",
      port: PORT,
    });
    try {
      const post = (payload: object) =>
        english.inject({ method: "POST", url: "/api/settings", headers: json, payload });
      const refusal = async () =>
        (await post({ context: { ollama: 1 } })).json<{ message: string }>().message;
      const first = await english.inject({ url: "/api/settings", headers: HOST });
      expect(first.json().language).toEqual({ choice: null, current: "en" });
      expect(await refusal()).toBe("Minimum context: 2,048 tokens.");

      const picked = await post({ language: "pt-BR" });
      expect(picked.json().language).toEqual({ choice: "pt-BR", current: "pt-BR" });
      expect((await saved.load()).language).toBe("pt-BR");
      expect(await refusal()).toBe("Contexto mínimo: 2.048 tokens.");

      // Another setting leaves the language alone; null goes back to the system's.
      expect((await post({ mcp: { level: "read" } })).json().language.choice).toBe("pt-BR");
      expect((await post({ language: null })).json().language).toEqual({
        choice: null,
        current: "en",
      });
      expect((await post({ language: "fr" })).statusCode).toBe(400);
    } finally {
      await english.close();
      setLanguage("pt-BR");
    }
  });

  it("sends the system's words with the settings when it has them (ADR-0019)", async () => {
    const host = createPlatform({
      platform: "darwin",
      env: {},
      home: "/Users/ana",
      tmp: "/tmp",
    }).host;
    const withHost = await buildServer({ supervisor, host, port: PORT });
    const res = await withHost.inject({ url: "/api/settings", headers: HOST });
    expect(res.json().host).toEqual(host);
    expect(res.json().host.trash).toEqual({ name: "Lixo", gender: "m", of: "do macOS" });
    await withHost.close();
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
    expect(await store.load()).toEqual({
      mcp: { level: "control" },
      gateway: GW_OFF,
      llamacpp: LC,
      context: CTX,
      updates: UPD,
      language: null,
    });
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
    expect(await store.load()).toEqual({
      mcp: { level: "off" },
      gateway: GW_OFF,
      llamacpp: LC,
      context: CTX,
      updates: UPD,
      language: null,
    });
  });

  it("a patch changes only what it names (the Gateway, ADR-0013)", async () => {
    await app.inject({
      method: "POST",
      url: "/api/settings",
      headers: json,
      payload: { mcp: { level: "read" } },
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/settings",
      headers: json,
      payload: { gateway: { enabled: true } },
    });
    expect(res.json()).toMatchObject({
      mcp: { level: "read" },
      gateway: { enabled: true, allowLoad: false },
    });
    expect(await store.load()).toEqual({
      mcp: { level: "read" },
      gateway: { enabled: true, allowLoad: false },
      llamacpp: LC,
      context: CTX,
      updates: UPD,
      language: null,
    });
  });

  it("keeps the update choice: unanswered by default, then auto or manual, and a skipped version (ADR-0018)", async () => {
    const post = (payload: Record<string, unknown>) =>
      app.inject({ method: "POST", url: "/api/settings", headers: json, payload });
    expect(
      (await app.inject({ method: "GET", url: "/api/settings", headers: json })).json().updates,
    ).toEqual({ check: null, skipped: null });
    expect((await post({ updates: { check: "auto" } })).json().updates).toEqual({
      check: "auto",
      skipped: null,
    });
    expect((await post({ updates: { skipped: "1.2.0" } })).json().updates).toEqual({
      check: "auto",
      skipped: "1.2.0",
    });
    expect((await store.load()).updates).toEqual({ check: "auto", skipped: "1.2.0" });
    for (const bad of [{ check: "always" }, { skipped: "v1.2" }, { skipped: "../x" }]) {
      expect((await post({ updates: bad })).statusCode).toBe(400);
    }
  });

  it("keeps a context limit per Runtime, none by default (ADR-0017)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/settings",
      headers: json,
      payload: { context: { ollama: 8192 } },
    });
    expect(res.json().context).toEqual({ ollama: 8192, lmstudio: null });
    const back = await app.inject({
      method: "POST",
      url: "/api/settings",
      headers: json,
      payload: { context: { ollama: null } },
    });
    expect(back.json().context).toEqual(CTX);
    for (const bad of [1000, 2_000_000, 8192.5, "8k"]) {
      const r = await app.inject({
        method: "POST",
        url: "/api/settings",
        headers: json,
        payload: { context: { lmstudio: bad } },
      });
      expect(r.statusCode).toBe(400);
    }
  });

  it("saves llama.cpp settings only once they pass the check (ADR-0014)", async () => {
    await app.close();
    const seen: unknown[] = [];
    app = await buildServer({
      supervisor,
      settings: store,
      port: PORT,
      checkLlamaCpp: (s) => Promise.resolve(s.serverPath === EVIL ? "nope" : null),
      onSettings: (s) => seen.push(s.llamacpp),
    });
    const bad = await app.inject({
      method: "POST",
      url: "/api/settings",
      headers: json,
      payload: { llamacpp: { serverPath: EVIL } },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toEqual({ error: "bad_request", message: "nope" });
    expect((await store.load()).llamacpp).toEqual(LC);

    const ok = await app.inject({
      method: "POST",
      url: "/api/settings",
      headers: json,
      payload: { llamacpp: { modelDirs: [DIR] } },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().llamacpp).toEqual({ serverPath: null, modelDirs: [DIR] });
    expect((await store.load()).llamacpp.modelDirs).toEqual([DIR]);
    // Loaded once at start, then after the save that passed; never with the refused one.
    expect(seen).toEqual([LC, { serverPath: null, modelDirs: [DIR] }]);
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

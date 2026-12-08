// GET /api/ollama/load-check (ADR-0017): the estimate before an Ollama load at full context.
import { afterEach, describe, expect, it } from "vitest";
import {
  createActivityLog,
  createMemorySettingsStore,
  createSupervisor,
  createUsageLog,
  type RuntimeSupervisor,
} from "@reator-llm-local/core";
import { FakeProvider } from "@reator-llm-local/core/testing";
import { buildServer } from "../src/server.ts";

describe("Ollama load check route", () => {
  let app: Awaited<ReturnType<typeof buildServer>>;
  let supervisor: RuntimeSupervisor;
  afterEach(async () => {
    await app.close();
    await supervisor.dispose();
  });

  async function start(ollamaLoadCheck?: Parameters<typeof buildServer>[0]["ollamaLoadCheck"]) {
    supervisor = createSupervisor({
      providers: [new FakeProvider({ id: "ollama", displayName: "Ollama" })],
      systemMemory: () => ({ totalRamBytes: 16e9, freeRamBytes: 8e9 }),
    });
    app = await buildServer({
      supervisor,
      activity: createActivityLog(),
      usage: createUsageLog(),
      settings: createMemorySettingsStore(),
      port: 4317,
      ...(ollamaLoadCheck && { ollamaLoadCheck }),
    });
  }
  const get = (url: string) =>
    app.inject({ method: "GET", url, headers: { host: "127.0.0.1:4317" } });

  it("answers the check for a valid model name, or null when it isn't known", async () => {
    const check = {
      contextLength: 131072,
      needBytes: 23e9,
      freeBytes: 15e9,
      fits: false,
      suggestedLimit: 32768,
    };
    const seen: string[] = [];
    await start((id) => {
      seen.push(id);
      return Promise.resolve(id === "big:latest" ? check : null);
    });
    expect((await get("/api/ollama/load-check?modelId=big%3Alatest")).json()).toEqual({ check });
    expect((await get("/api/ollama/load-check?modelId=other")).json()).toEqual({ check: null });
    expect(seen).toEqual(["big:latest", "other"]);
  });

  it("refuses a bad name, and says nothing when not offered", async () => {
    await start(() => Promise.resolve(null));
    expect((await get("/api/ollama/load-check?modelId=..%2F..%2Fx")).statusCode).toBe(400);
    expect((await get("/api/ollama/load-check")).statusCode).toBe(400);
    await app.close();
    await supervisor.dispose();
    await start();
    expect((await get("/api/ollama/load-check?modelId=big")).json()).toEqual({ check: null });
  });
});

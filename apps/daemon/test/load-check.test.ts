// GET /api/load-check (ADR-0017): the estimate before an Ollama or LM Studio load at full context.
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

describe("load check route", () => {
  let app: Awaited<ReturnType<typeof buildServer>>;
  let supervisor: RuntimeSupervisor;
  afterEach(async () => {
    await app.close();
    await supervisor.dispose();
  });

  async function start(loadCheck?: Parameters<typeof buildServer>[0]["loadCheck"]) {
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
      ...(loadCheck && { loadCheck }),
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
    await start((runtimeId, id) => {
      seen.push(`${runtimeId} ${id}`);
      return Promise.resolve(id === "big:latest" || id === "qwen/qwen3-30b" ? check : null);
    });
    expect((await get("/api/load-check?runtimeId=ollama&modelId=big%3Alatest")).json()).toEqual({
      check,
    });
    expect((await get("/api/load-check?runtimeId=ollama&modelId=other")).json()).toEqual({
      check: null,
    });
    expect(
      (await get("/api/load-check?runtimeId=lmstudio&modelId=qwen%2Fqwen3-30b")).json(),
    ).toEqual({ check });
    expect(seen).toEqual(["ollama big:latest", "ollama other", "lmstudio qwen/qwen3-30b"]);
  });

  it("refuses a bad name or another Runtime, and says nothing when not offered", async () => {
    await start(() => Promise.resolve(null));
    expect((await get("/api/load-check?runtimeId=ollama&modelId=..%2F..%2Fx")).statusCode).toBe(
      400,
    );
    expect((await get("/api/load-check?runtimeId=ollama")).statusCode).toBe(400);
    expect((await get("/api/load-check?runtimeId=llamacpp&modelId=a.gguf")).statusCode).toBe(400);
    expect((await get("/api/load-check?modelId=big")).statusCode).toBe(400);
    // The old Ollama-only address is gone.
    expect((await get("/api/ollama/load-check?modelId=big")).statusCode).toBe(404);
    await app.close();
    await supervisor.dispose();
    await start();
    expect((await get("/api/load-check?runtimeId=ollama&modelId=big")).json()).toEqual({
      check: null,
    });
  });
});

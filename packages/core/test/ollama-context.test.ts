// What a load costs at the context Ollama will use (ADR-0017): read from the model's own GGUF blob.
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OllamaProvider } from "../src/adapters/ollama.ts";
import { createRecordingCommandRunner, type RecordingCommandRunner } from "../src/testing/index.ts";
import { startFakeHttp } from "./helpers/fake-http.ts";
import { buildGguf, modelSpec } from "./helpers/gguf-writer.ts";

const EXE = process.execPath;
/** 2 layers × 2 KV heads × (64 + 64) values × 2 bytes = 1024 bytes of KV cache per token. */
const big = modelSpec({
  layers: 2,
  embd: 256,
  heads: 4,
  kvHeads: 2,
  ffn: 256,
  vocab: 256,
  ctx: 131072,
});
const blob = buildGguf(big);

describe("OllamaProvider.contextEstimate", () => {
  let dir: string;
  let http: Awaited<ReturnType<typeof startFakeHttp>>;
  let runner: RecordingCommandRunner;
  let limit: number | null;
  let provider: OllamaProvider;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "ollama-ctx-"));
    const man = path.join(dir, "manifests", "registry.ollama.ai", "library", "big");
    await mkdir(man, { recursive: true });
    await mkdir(path.join(dir, "blobs"));
    await writeFile(path.join(dir, "blobs", "sha256-aaa"), blob);
    await writeFile(
      path.join(man, "latest"),
      JSON.stringify({
        layers: [
          {
            mediaType: "application/vnd.ollama.image.model",
            digest: "sha256:aaa",
            size: blob.length,
          },
          { mediaType: "application/vnd.ollama.image.template", digest: "sha256:bbb", size: 10 },
        ],
      }),
    );
    http = await startFakeHttp({ "GET /api/version": () => ({ json: { version: "0.32.15" } }) });
    http.state.up = false;
    runner = createRecordingCommandRunner();
    // This test's own server: a timer still pending when the test ends must not switch on the next
    // test's one (`http` is another by then).
    const { state } = http;
    runner.onSpawn = () => setTimeout(() => (state.up = true), 10);
    limit = null;
    provider = new OllamaProvider({
      baseUrl: http.baseUrl,
      exeCandidates: [EXE],
      modelsDir: dir,
      runner,
      contextLimit: () => limit,
    });
    await provider.detect();
  });
  afterEach(async () => {
    await http.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("started by the Reator without a limit: the model's own maximum and its cache", async () => {
    await provider.start();
    expect(await provider.contextEstimate("big:latest")).toEqual({
      contextLength: 131072,
      maxContext: 131072,
      weightsBytes: blob.length,
      kvBytes: 134_217_728,
    });
  });

  it("the user's limit, read when Ollama started", async () => {
    limit = 8192;
    await provider.start();
    limit = null; // changed afterwards: applies at the next start only
    expect(await provider.contextEstimate("big")).toMatchObject({
      contextLength: 8192,
      kvBytes: 8_388_608,
    });
  });

  it("unknown when Ollama was started elsewhere, or for a model it doesn't have", async () => {
    http.state.up = true;
    expect(await provider.contextEstimate("big:latest")).toBeNull();
    await provider.start();
    expect(await provider.contextEstimate("missing:latest")).toBeNull();
    // A name that climbs out of the manifests folder reads nothing, even when a file is there.
    await mkdir(path.join(dir, "escape"));
    await writeFile(
      path.join(dir, "escape", "latest"),
      await readFile(path.join(dir, "manifests", "registry.ollama.ai", "library", "big", "latest")),
    );
    expect(await provider.contextEstimate("../escape:latest")).toBeNull();
  });

  it("a restarted Daemon still knows it started Ollama, and stops only that process", async () => {
    const stateFile = path.join(dir, "ollama.json");
    const make = (alive: (pid: number) => boolean) =>
      new OllamaProvider({
        baseUrl: http.baseUrl,
        exeCandidates: [EXE],
        modelsDir: dir,
        runner,
        contextLimit: () => limit,
        stateFile,
        isAlive: alive,
        timeouts: { stopMs: 300 },
        pollIntervalMs: 10,
      });
    limit = 8192;
    const first = make(() => true);
    await first.detect();
    await first.start();
    const pid = 1000; // the recording runner's first pid

    // The Daemon restarts: a new provider, the same Ollama still answering.
    const again = make((p) => p === pid);
    await again.detect();
    expect((await again.status()).externallyStarted).toBe(false);
    expect(await again.contextEstimate("big")).toMatchObject({ contextLength: 8192 });
    runner.onKill = () => (http.state.up = false);
    await again.stop();
    // By the executable's full path: Linux and macOS check what that pid runs (ADR-0019).
    expect(runner.calls.at(-1)).toBe(`killPid ${pid} ${EXE}`);
    expect(runner.calls.some((c) => c.startsWith("killAll"))).toBe(false);

    // Its process is gone (or the pid belongs to someone else now): not ours any more.
    http.state.up = true;
    const later = make(() => false);
    await later.detect();
    expect((await later.status()).externallyStarted).toBe(true);
  });

  it("a state file it can't read right now (locked, half written) is read again later, not forgotten", async () => {
    const stateFile = path.join(dir, "ollama.json");
    const make = () =>
      new OllamaProvider({
        baseUrl: http.baseUrl,
        exeCandidates: [EXE],
        modelsDir: dir,
        runner,
        contextLimit: () => limit,
        stateFile,
        isAlive: (p) => p === 4242,
        pollIntervalMs: 10,
      });
    http.state.up = true;
    // Unreadable for a moment: a folder in its place stands for a file Windows keeps locked.
    await mkdir(stateFile);
    const daemon = make();
    await daemon.detect();
    expect((await daemon.status()).externallyStarted).toBe(true);

    await rm(stateFile, { recursive: true });
    await writeFile(stateFile, JSON.stringify({ pid: 4242, context: 8192 }));
    expect((await daemon.status()).externallyStarted).toBe(false);
    expect(await daemon.contextEstimate("big")).toMatchObject({ contextLength: 8192 });
  });

  it("the state file is replaced whole, never left half written", async () => {
    const stateFile = path.join(dir, "ollama.json");
    const p = new OllamaProvider({
      baseUrl: http.baseUrl,
      exeCandidates: [EXE],
      modelsDir: dir,
      runner,
      contextLimit: () => limit,
      stateFile,
    });
    limit = 8192;
    await p.detect();
    await p.start();
    expect(JSON.parse(await readFile(stateFile, "utf8"))).toEqual({ pid: 1000, context: 8192 });
    // Written next to it and renamed over it: no temporary file stays behind.
    expect((await readdir(dir)).filter((f) => f.startsWith("ollama.json"))).toEqual([
      "ollama.json",
    ]);
  });
});

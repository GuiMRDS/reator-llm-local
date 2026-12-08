import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LmStudioProvider, quantizationFromFileName } from "../src/adapters/lmstudio.ts";
import { createRecordingCommandRunner, type RecordingCommandRunner } from "../src/testing/index.ts";
import { startFakeHttp } from "./helpers/fake-http.ts";

const LMS = process.execPath;

// Hand-written from LM Studio's REST v1 docs: LM Studio on the dev machine couldn't start
// to capture real payloads. Verify with `npm run test:integration` once it works.
const v1Models = {
  models: [
    {
      type: "llm",
      key: "qwen/qwen3-4b",
      architecture: "qwen3",
      params_string: "4B",
      size_bytes: 2_500_000_000,
      max_context_length: 32768,
      quantization: { name: "Q4_K_M", bits_per_weight: 4 },
      loaded_instances: [{ id: "qwen/qwen3-4b" }],
    },
    {
      type: "embedding",
      key: "text-embedding-nomic-embed-text-v1.5",
      architecture: "nomic-bert",
      size_bytes: 84_000_000,
      quantization: { name: "Q4_K_M" },
      loaded_instances: [],
    },
  ],
};

describe("LmStudioProvider", () => {
  let http: Awaited<ReturnType<typeof startFakeHttp>>;
  let runner: RecordingCommandRunner;
  let modelsDir: string;
  let provider: LmStudioProvider;

  beforeEach(async () => {
    http = await startFakeHttp({
      "GET /v1/models": () => ({ json: { data: [] } }),
      "GET /api/v1/models": () => ({ json: v1Models }),
    });
    runner = createRecordingCommandRunner();
    modelsDir = await mkdtemp(path.join(os.tmpdir(), "lms-models-"));
    provider = new LmStudioProvider({
      baseUrl: http.baseUrl,
      lmsCandidates: [LMS],
      modelsDir,
      runner,
      timeouts: { stopMs: 300 },
      pollIntervalMs: 10,
    });
    await provider.detect();
  });
  afterEach(async () => {
    await http.close();
    await rm(modelsDir, { recursive: true, force: true });
  });

  it("observes over HTTP only: status and listing never run `lms`", async () => {
    await provider.status();
    await provider.listModels();
    http.state.up = false;
    await provider.status();
    await provider.listModels();
    expect(runner.calls).toEqual([]);
  });

  it("lists models and loaded instances from REST v1", async () => {
    expect(await provider.listModels()).toEqual([
      {
        id: "qwen/qwen3-4b",
        sizeBytes: 2_500_000_000,
        family: "qwen3",
        parameterSize: "4B",
        quantization: "Q4_K_M",
        kind: "chat",
      },
      {
        id: "text-embedding-nomic-embed-text-v1.5",
        sizeBytes: 84_000_000,
        family: "nomic-bert",
        parameterSize: null,
        quantization: "Q4_K_M",
        kind: "embedding",
      },
    ]);
    const s = await provider.status();
    expect(s).toMatchObject({ running: true, externallyStarted: true });
    expect(s.instances.map((i) => i.modelId)).toEqual(["qwen/qwen3-4b"]);
    expect(s.instances[0]!.totalBytes).toBeNull();
  });

  it("falls back to REST v0 (older LM Studio)", async () => {
    await http.close();
    http = await startFakeHttp({
      "GET /v1/models": () => ({ json: { data: [] } }),
      "GET /api/v0/models": () => ({
        json: {
          data: [
            { id: "m1", type: "llm", arch: "llama", quantization: "Q8_0", state: "loaded" },
            { id: "e1", type: "embeddings", arch: "bert", state: "not-loaded" },
          ],
        },
      }),
    });
    provider = new LmStudioProvider({
      baseUrl: http.baseUrl,
      lmsCandidates: [LMS],
      modelsDir,
      runner,
    });
    const models = await provider.listModels();
    expect(models.map((m) => [m.id, m.kind, m.quantization])).toEqual([
      ["m1", "chat", "Q8_0"],
      ["e1", "embedding", null],
    ]);
    expect((await provider.status()).instances.map((i) => i.modelId)).toEqual(["m1"]);
  });

  it("lists .gguf files from disk when the server is down (skipping mmproj)", async () => {
    const dir = path.join(modelsDir, "lmstudio-community", "Qwen3-8B-GGUF");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "Qwen3-8B-Q4_K_M.gguf"), "1234567890");
    await writeFile(path.join(dir, "mmproj-F16.gguf"), "x");
    http.state.up = false;
    expect(await provider.listModels()).toEqual([
      {
        id: "lmstudio-community/Qwen3-8B-GGUF/Qwen3-8B-Q4_K_M.gguf",
        sizeBytes: 10,
        family: null,
        parameterSize: null,
        quantization: "Q4_K_M",
        kind: "unknown",
      },
    ]);
  });

  it("parses quantization from file names", () => {
    expect(quantizationFromFileName("a-Q4_K_M.gguf")).toBe("Q4_K_M");
    expect(quantizationFromFileName("a.IQ3_XS.gguf")).toBe("IQ3_XS");
    expect(quantizationFromFileName("a-f16.gguf")).toBe("F16");
    expect(quantizationFromFileName("a-Q8_0-00001-of-00002.gguf")).toBe("Q8_0");
    expect(quantizationFromFileName("model.gguf")).toBeNull();
  });

  it("actions run the fixed lms commands", async () => {
    await provider.load("qwen/qwen3-4b");
    await provider.unload("qwen/qwen3-4b");
    const port = new URL(http.baseUrl).port;
    await provider.start();
    runner.onRun("", () => {
      http.state.up = false;
      return {};
    });
    await provider.stop();
    expect(runner.calls).toEqual([
      `run ${LMS} load qwen/qwen3-4b --identifier qwen/qwen3-4b --yes`,
      `run ${LMS} unload qwen/qwen3-4b`,
      `run ${LMS} server start --port ${port}`,
      `run ${LMS} server stop`,
    ]);
  });

  it("loads at each model's maximum context, or the user's limit below it (ADR-0017)", async () => {
    let limit: number | null = null;
    const p = new LmStudioProvider({
      baseUrl: http.baseUrl,
      lmsCandidates: [LMS],
      modelsDir,
      runner,
      contextLimit: () => limit,
    });
    await p.detect();
    // Before any listing the maximum is unknown: LM Studio's own default.
    expect(p.contextArgs("qwen/qwen3-4b")).toEqual([]);
    await p.listModels();
    await p.load("qwen/qwen3-4b");
    expect(runner.calls.at(-1)).toBe(
      `run ${LMS} load qwen/qwen3-4b --identifier qwen/qwen3-4b --context-length 32768 --yes`,
    );
    limit = 8192;
    expect(p.contextArgs("qwen/qwen3-4b")).toEqual(["--context-length", "8192"]);
    limit = 131072;
    expect(p.contextArgs("qwen/qwen3-4b")).toEqual(["--context-length", "32768"]);
    // No maximum in the listing: only the user's limit.
    expect(p.contextArgs("text-embedding-nomic-embed-text-v1.5")).toEqual([
      "--context-length",
      "131072",
    ]);
  });

  it("surfaces lms output when a command fails", async () => {
    runner.onRun(`${LMS} server start`, {
      exitCode: 1,
      stderr:
        "Waking up LM Studio service...\nError: Timed out waiting for LM Studio daemon to start.",
    });
    await expect(provider.start()).rejects.toThrow(/Timed out waiting for LM Studio daemon/);
  });
});

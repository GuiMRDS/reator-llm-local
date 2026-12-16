// What an LM Studio load costs at the context `lms load` will ask for (ADR-0017): the GGUF's
// weights and its KV cache, read from the file in the models folder.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LmStudioProvider } from "../src/adapters/lmstudio.ts";
import { createRecordingCommandRunner } from "../src/testing/index.ts";
import { startFakeHttp } from "./helpers/fake-http.ts";
import { buildGguf, modelSpec } from "./helpers/gguf-writer.ts";

/** 2 layers × 2 KV heads × (64 + 64) values × 2 bytes = 1024 bytes of KV cache per token. */
const spec = (ctx: number) =>
  modelSpec({ layers: 2, embd: 256, heads: 4, kvHeads: 2, ffn: 256, vocab: 256, ctx });
const big = buildGguf(spec(131072));
const KV_PER_TOKEN = 1024;

type ApiModel = { key: string; size_bytes: number; max_context_length: number; format: string };

describe("LmStudioProvider.contextEstimate", () => {
  let dir: string;
  let http: Awaited<ReturnType<typeof startFakeHttp>>;
  let api: ApiModel[];
  let limit: number | null;
  let provider: LmStudioProvider;

  const put = async (rel: string, data: Buffer) => {
    const file = path.join(dir, ...rel.split("/"));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
  };

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "lms-ctx-"));
    api = [];
    limit = null;
    http = await startFakeHttp({
      "GET /v1/models": () => ({ json: { data: [] } }),
      "GET /api/v1/models": () => ({
        json: { models: api.map((m) => ({ type: "llm", loaded_instances: [], ...m })) },
      }),
    });
    provider = new LmStudioProvider({
      baseUrl: http.baseUrl,
      lmsCandidates: [process.execPath],
      modelsDir: dir,
      runner: createRecordingCommandRunner(),
      contextLimit: () => limit,
    });
    await provider.detect();
  });
  afterEach(async () => {
    await http.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("a model LM Studio lists: its GGUF found by exact size, at the model's maximum", async () => {
    await put("lmstudio-community/Big-GGUF/Big-Q4_K_M.gguf", big);
    await put(
      "other/Small-GGUF/Small-Q4_K_M.gguf",
      buildGguf(modelSpec({ layers: 1, embd: 128, heads: 2, kvHeads: 1, ffn: 128, vocab: 128 })),
    );
    api = [{ key: "big", size_bytes: big.length, max_context_length: 131072, format: "gguf" }];
    await provider.listModels();
    expect(await provider.contextEstimate("big")).toEqual({
      contextLength: 131072,
      weightsBytes: big.length,
      kvBytes: 131072 * KV_PER_TOKEN,
    });
  });

  it("the user's limit, as `lms load --context-length` gets it", async () => {
    await put("lmstudio-community/Big-GGUF/Big-Q4_K_M.gguf", big);
    api = [{ key: "big", size_bytes: big.length, max_context_length: 131072, format: "gguf" }];
    limit = 8192;
    await provider.listModels();
    expect(provider.contextArgs("big")).toEqual(["--context-length", "8192"]);
    expect(await provider.contextEstimate("big")).toMatchObject({
      contextLength: 8192,
      kvBytes: 8192 * KV_PER_TOKEN,
    });
  });

  it("a model listed from the disk (LM Studio off) is its own file", async () => {
    await put("lmstudio-community/Big-GGUF/Big-Q4_K_M.gguf", big);
    http.state.up = false;
    limit = 16384;
    expect(
      await provider.contextEstimate("lmstudio-community/Big-GGUF/Big-Q4_K_M.gguf"),
    ).toMatchObject({ contextLength: 16384, weightsBytes: big.length });
  });

  it("unknown, so it loads as before: MLX, no context to ask for, or no single GGUF", async () => {
    await put("a/Big-GGUF/Big-Q4_K_M.gguf", big);
    await put("b/Twin-GGUF/Twin-Q4_K_M.gguf", big); // same size: which one is it?
    api = [
      { key: "twin", size_bytes: big.length, max_context_length: 131072, format: "gguf" },
      { key: "mlx", size_bytes: big.length, max_context_length: 131072, format: "mlx" },
      { key: "none", size_bytes: 123, max_context_length: 131072, format: "gguf" },
    ];
    await provider.listModels();
    expect(await provider.contextEstimate("twin")).toBeNull();
    expect(await provider.contextEstimate("mlx")).toBeNull();
    expect(await provider.contextEstimate("none")).toBeNull();
    // Off and without a limit, `lms load` asks for no context: LM Studio's own default.
    http.state.up = false;
    expect(await provider.contextEstimate("a/Big-GGUF/Big-Q4_K_M.gguf")).toBeNull();
    // Never outside the models folder.
    limit = 8192;
    expect(await provider.contextEstimate("../../etc/x.gguf")).toBeNull();
  });
});

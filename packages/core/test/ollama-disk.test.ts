import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ActionCancelledError } from "../src/errors.ts";
import { OllamaProvider } from "../src/adapters/ollama.ts";
import type { PullProgress } from "../src/provider.ts";
import { createRecordingCommandRunner } from "../src/testing/index.ts";
import { fixtureDir, startFakeHttp, type Route } from "./helpers/fake-http.ts";

const line = (o: unknown) => `${JSON.stringify(o)}\n`;

describe("OllamaProvider: deleting and downloading (ADR-0016)", () => {
  let http: Awaited<ReturnType<typeof startFakeHttp>>;
  let models: string;
  let pull: Route;
  let provider: OllamaProvider;

  beforeEach(async () => {
    models = await mkdtemp(path.join(os.tmpdir(), "ollama-models-"));
    await cp(fixtureDir("ollama", "models"), models, { recursive: true });
    pull = () => ({
      chunks: [
        line({ status: "pulling manifest" }),
        line({
          status: "pulling 970aa74c0a90",
          digest: "sha256:970a",
          total: 1000,
          completed: 400,
        }),
        line({
          status: "pulling 970aa74c0a90",
          digest: "sha256:970a",
          total: 1000,
          completed: 1000,
        }),
        line({ status: "success" }),
      ],
    });
    http = await startFakeHttp({
      "GET /api/version": () => ({ json: { version: "0.14.0" } }),
      "DELETE /api/delete": (b) =>
        b.model === "missing"
          ? { status: 404, json: { error: "model 'missing' not found" } }
          : { json: {} },
      "POST /api/pull": (b, req) => pull(b, req),
    });
    provider = new OllamaProvider({
      baseUrl: http.baseUrl,
      exeCandidates: [process.execPath],
      modelsDir: models,
      runner: createRecordingCommandRunner(),
    });
  });
  afterEach(async () => {
    await http.close();
    await rm(models, { recursive: true, force: true });
  });

  it("says how to get a model back and what deleting frees (blobs nobody else uses)", async () => {
    const d = await provider.modelDisk("nomic-embed-text");
    expect(d).toMatchObject({
      dir: models,
      reinstall: { command: "ollama pull nomic-embed-text", repo: null, guessed: false },
    });
    expect(d!.freedBytes).toBeGreaterThan(274_000_000);
    // A second model sharing its weights: only the rest would be freed.
    await writeFile(
      path.join(models, "manifests", "registry.ollama.ai", "library", "nomic-embed-text", "copy"),
      JSON.stringify({
        layers: [
          {
            digest: "sha256:970aa74c0a90ef7482477cf803618e776e173c007bf957f635f1015bfcfef0e6",
            size: 274290656,
          },
        ],
      }),
    );
    const shared = await provider.modelDisk("nomic-embed-text:latest");
    expect(shared!.freedBytes).toBe(d!.freedBytes! - 274290656);
    expect(provider.modelDirs()).toEqual([models]);
  });

  it("deletes through DELETE /api/delete, with Ollama's own error", async () => {
    await provider.deleteModel("qwen3:8b");
    expect(http.state.requests.at(-1)).toMatchObject({
      method: "DELETE",
      url: "/api/delete",
      body: { model: "qwen3:8b" },
    });
    await expect(provider.deleteModel("missing")).rejects.toThrow(/not found/);
  });

  it("pulls with progress until Ollama says success", async () => {
    const seen: PullProgress[] = [];
    await provider.pullModel("qwen3:8b", new AbortController().signal, (p) => seen.push(p));
    expect(http.state.requests.at(-1)?.body).toEqual({ model: "qwen3:8b", stream: true });
    expect(seen.map((p) => [p.status, p.completed, p.total])).toEqual([
      ["pulling manifest", 0, 0],
      ["pulling 970aa74c0a90", 400, 1000],
      ["pulling 970aa74c0a90", 1000, 1000],
      ["success", 0, 0],
    ]);
  });

  it("an error line or a stream without success fails; Cancelar throws ActionCancelledError", async () => {
    pull = () => ({ chunks: [line({ error: "pull model manifest: file does not exist" })] });
    await expect(
      provider.pullModel("nope", new AbortController().signal, () => {}),
    ).rejects.toThrow(/file does not exist/);
    pull = () => ({ chunks: [line({ status: "pulling manifest" })] });
    await expect(provider.pullModel("x", new AbortController().signal, () => {})).rejects.toThrow(
      /sem confirmação/,
    );
    pull = () => ({ chunks: [line({ status: "pulling manifest" })], hang: true });
    const controller = new AbortController();
    const p = provider.pullModel("x", controller.signal, () => controller.abort());
    await expect(p).rejects.toBeInstanceOf(ActionCancelledError);
  });
});

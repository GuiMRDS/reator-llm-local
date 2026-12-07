import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ModelTestEvent } from "@reator-llm-local/shared";
import { LlamaCppProvider } from "../src/adapters/llamacpp/provider.ts";
import { folderLabels } from "../src/adapters/llamacpp/library.ts";
import { createNodeCommandRunner } from "../src/command-runner.ts";

// Real llama-server on this machine: loads a small model with a profile, tests it, unloads it.
// Run with `npm run test:integration`, giving the executable and a small .gguf:
//   REATOR_LLAMACPP_BIN=...\llama-server.exe REATOR_LLAMACPP_TEST_MODEL=D:\Modelos\gguf\Qwen3-0.6B-Q4_K_M.gguf
const bin = process.env.REATOR_LLAMACPP_BIN;
const model = process.env.REATOR_LLAMACPP_TEST_MODEL;
const enabled = process.env.INTEGRATION === "1" && !!bin && !!model;

describe.skipIf(!enabled)("LlamaCppProvider (real llama-server)", () => {
  it("load with a profile → status → Teste de modelo → unload", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "reator-llamacpp-it-"));
    const modelDir = path.dirname(model!);
    const provider = new LlamaCppProvider({
      config: () => ({ serverPath: bin!, modelDirs: [modelDir] }),
      candidates: [],
      runner: createNodeCommandRunner([bin!]),
      stateFile: path.join(dir, "llamacpp.json"),
    });
    try {
      expect(await provider.detect()).toEqual({ installed: true, path: bin, error: null });
      const id = `${folderLabels([modelDir])[0]}/${path.basename(model!)}`;
      const listed = await provider.listModels();
      expect(listed.find((m) => m.id === id)).toMatchObject({ kind: "chat" });

      await provider.load(id, undefined, {
        profile: { gpuLayers: "all", cpuMoeLayers: 0, contextSize: 2048, kvCache: "f16" },
      });
      const status = await provider.status();
      expect(status).toMatchObject({ running: true, externallyStarted: false });
      expect(status.instances.map((i) => i.modelId)).toEqual([id]);

      const events: ModelTestEvent[] = [];
      for await (const e of provider.testModel(id, {
        prompt: "Responda apenas: OK",
        maxTokens: 16,
      })) {
        events.push(e);
      }
      const last = events.at(-1);
      expect(last?.type === "result" && last.result.outcome).toBe("ok");
      expect(last?.type === "result" && last.result.tokensPerSecond).toBeGreaterThan(0);
    } finally {
      await provider.stop().catch(() => {});
      expect((await provider.status()).running).toBe(false);
      await rm(dir, { recursive: true, force: true });
    }
  });
});

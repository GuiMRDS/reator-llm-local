import { describe, expect, it } from "vitest";
import type { Model, RuntimeView } from "@reator-llm-local/shared";
import { modelDetails, rowView } from "../src/logic/present.ts";

const runtime = (over: Partial<RuntimeView> = {}): RuntimeView => ({
  id: "ollama",
  displayName: "Ollama",
  processPerModel: false,
  state: "running",
  externallyStarted: false,
  installPath: null,
  error: null,
  pendingAction: null,
  models: [],
  ...over,
});
const model = (over: Partial<Model> = {}): Model => ({
  id: "qwen3:8b",
  sizeBytes: 5.2e9,
  family: "qwen3",
  parameterSize: "8.2B",
  quantization: "Q4_K_M",
  kind: "chat",
  loaded: null,
  ...over,
});
const loaded = { totalBytes: 4.3e9, vramBytes: null, ramBytes: null, expiresAt: null };

describe("Biblioteca local: one row", () => {
  it("puts the details on one line, with the decimal comma", () => {
    expect(modelDetails(runtime(), model())).toBe("Ollama · qwen3 · 8,2B · Q4_K_M");
    expect(
      modelDetails(runtime(), model({ family: null, parameterSize: "137M", quantization: null })),
    ).toBe("Ollama · 137M");
  });

  it("offers only what works now", () => {
    // Out of memory, Runtime on: Carregar, and the memory column stays quiet.
    expect(rowView(runtime(), model())).toEqual({ actions: ["load"], hint: null, memory: null });
    // Runtime off: no buttons, what to do instead.
    expect(rowView(runtime({ state: "stopped" }), model())).toMatchObject({
      actions: [],
      hint: "Ligue o Ollama.",
    });
    // llama.cpp loads while "Desligado": each model starts its own process.
    expect(rowView(runtime({ processPerModel: true, state: "stopped" }), model()).actions).toEqual([
      "load",
    ]);
    expect(rowView(runtime({ state: "not_installed" }), model()).hint).toBe(
      "Ollama não encontrado.",
    );
    // In memory: Testar and Descarregar, with the bar.
    expect(rowView(runtime(), model({ loaded }))).toMatchObject({
      actions: ["test", "unload"],
      memory: { text: "4,0 GB", busy: false },
    });
    // Loading: only Cancelar, the bar busy.
    expect(
      rowView(runtime({ pendingAction: { kind: "load", modelId: "qwen3:8b" } }), model()),
    ).toEqual({
      actions: ["cancel"],
      hint: null,
      memory: { text: "carregando…", busy: true, share: 0 },
    });
  });
});

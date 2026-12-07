import { afterEach, describe, expect, it } from "vitest";
import type { ExecutionProfile } from "@reator-llm-local/shared";
import { createSupervisor, type RuntimeSupervisor } from "../src/index.ts";
import { FakeProvider, fakeModel } from "../src/testing/index.ts";

const system = () => ({ totalRamBytes: 16e9, freeRamBytes: 8e9 });
const PROFILE: ExecutionProfile = {
  gpuLayers: 20,
  cpuMoeLayers: 4,
  contextSize: 8192,
  kvCache: "f16",
};

/** llama.cpp in the Supervisor (ADR-0014): one process per model, no "Ligar". */
describe("RuntimeSupervisor with a process-per-model Runtime", () => {
  let sup: RuntimeSupervisor;
  let p: FakeProvider;
  const rt = () => sup.getSnapshot().runtimes[0]!;

  const make = async (over: Partial<FakeProvider> = {}) => {
    p = new FakeProvider({
      id: "llamacpp",
      displayName: "llama.cpp",
      processPerModel: true,
      models: [fakeModel("gguf/a.gguf"), fakeModel("gguf/b.gguf")],
    });
    Object.assign(p, over);
    sup = createSupervisor({ providers: [p], systemMemory: system });
    await sup.start();
  };
  afterEach(async () => {
    await sup?.dispose();
  });

  it("says so in the view, and refuses Ligar", async () => {
    await make();
    expect(rt()).toMatchObject({ processPerModel: true, state: "stopped" });
    await expect(sup.perform({ kind: "start", runtimeId: "llamacpp" })).rejects.toMatchObject({
      code: "not_allowed",
    });
    expect(p.calls).toEqual([]);
  });

  it("loads while stopped, passing the profile, and is on while a model is loaded", async () => {
    await make();
    await sup.perform({
      kind: "load",
      runtimeId: "llamacpp",
      modelId: "gguf/a.gguf",
      profile: PROFILE,
    });
    expect(p.profiles).toEqual([PROFILE]);
    expect(rt().state).toBe("running");
    expect(rt().models.find((m) => m.id === "gguf/a.gguf")?.loaded).not.toBeNull();

    await sup.perform({ kind: "unload", runtimeId: "llamacpp", modelId: "gguf/a.gguf" });
    expect(rt().state).toBe("stopped");
  });

  it("unloading the last model switches it off without an 'unexpected stop' notice", async () => {
    await make();
    const notices: string[] = [];
    sup.subscribe((e) => {
      if (e.type === "notice") notices.push(e.notice.message);
    });
    await sup.perform({ kind: "load", runtimeId: "llamacpp", modelId: "gguf/a.gguf" });
    expect(rt().state).toBe("running");
    await sup.perform({ kind: "unload", runtimeId: "llamacpp", modelId: "gguf/a.gguf" });
    expect(rt().state).toBe("stopped");
    expect(notices.filter((m) => /inesperadamente/.test(m))).toEqual([]);
  });

  it("refuses to load the same model twice and unknown models", async () => {
    await make();
    await sup.perform({ kind: "load", runtimeId: "llamacpp", modelId: "gguf/a.gguf" });
    await expect(
      sup.perform({ kind: "load", runtimeId: "llamacpp", modelId: "gguf/a.gguf" }),
    ).rejects.toMatchObject({ code: "not_allowed" });
    await expect(
      sup.perform({ kind: "load", runtimeId: "llamacpp", modelId: "nope.gguf" }),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("shows a detection problem (a blocked executable) as the Runtime's error", async () => {
    await make();
    p.detect = () =>
      Promise.resolve({ installed: true, path: "C:\\x\\llama-server.exe", error: "bloqueado" });
    await sup.rescan("llamacpp");
    expect(rt()).toMatchObject({ state: "error", error: "bloqueado" });
  });

  it("rescan picks up new models at once", async () => {
    await make();
    p.models = [...p.models, fakeModel("gguf/c.gguf")];
    await sup.rescan("llamacpp");
    expect(rt().models.map((m) => m.id)).toContain("gguf/c.gguf");
  });

  it("an ordinary Runtime still needs Ligar before Carregar", async () => {
    const plain = new FakeProvider({ id: "ollama", displayName: "Ollama" });
    sup = createSupervisor({ providers: [plain], systemMemory: system });
    await sup.start();
    expect(rt().processPerModel).toBe(false);
    await expect(
      sup.perform({ kind: "load", runtimeId: "ollama", modelId: "chat-1" }),
    ).rejects.toMatchObject({ code: "not_allowed" });
  });
});

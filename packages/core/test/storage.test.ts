import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RuntimeView } from "@reator-llm-local/shared";
import {
  createActivityLog,
  createFileRemovedStore,
  createMemoryRemovedStore,
  createRemovedLog,
  createSupervisor,
  diskChange,
  driveOf,
  ggufReinstall,
  guessHfRepo,
  hfDownloadCommand,
  storageView,
  type SupervisorEvent,
} from "../src/index.ts";
import { FAKE_ROOT, FakeProvider, fakeModel } from "../src/testing/index.ts";

const sys = () => ({ totalRamBytes: 1, freeRamBytes: 1 });

async function setup(opts: ConstructorParameters<typeof FakeProvider>[0] = {}) {
  const provider = new FakeProvider({
    id: "ollama",
    displayName: "Ollama",
    running: true,
    ...opts,
  });
  const supervisor = createSupervisor({
    providers: [provider],
    systemMemory: sys,
    intervals: { runningMs: 60_000, idleMs: 60_000, detectMs: 60_000 },
  });
  const events: SupervisorEvent[] = [];
  supervisor.subscribe((e) => events.push(e));
  await supervisor.start();
  return { provider, supervisor, events };
}

describe("delete and pull Ações (ADR-0016)", () => {
  it("deletes a model that isn't loaded, then says what left and how to get it back", async () => {
    const { provider, supervisor, events } = await setup();
    await supervisor.perform({ kind: "delete", runtimeId: "ollama", modelId: "chat-1" });
    expect(provider.deleted).toEqual(["chat-1"]);
    const ids = supervisor.getSnapshot().runtimes[0]!.models.map((m) => m.id);
    expect(ids).toEqual(["embed-1"]);
    const deleted = events.find((e) => e.type === "deleted");
    expect(deleted).toMatchObject({
      modelId: "chat-1",
      model: { sizeBytes: 1000 },
      freedBytes: 1000,
      reinstall: { command: "fake get chat-1" },
    });
    await supervisor.dispose();
  });

  it("the repository the user confirmed goes into the command", async () => {
    const { supervisor, events } = await setup();
    await supervisor.perform({
      kind: "delete",
      runtimeId: "ollama",
      modelId: "chat-1",
      repo: "unsloth/Qwen3-8B-GGUF",
    });
    expect(events.find((e) => e.type === "deleted")).toMatchObject({
      reinstall: { command: "fake get unsloth/Qwen3-8B-GGUF", repo: "unsloth/Qwen3-8B-GGUF" },
    });
    await supervisor.dispose();
  });

  it("refuses a loaded model, an unknown one, and a Runtime that must be on", async () => {
    const { provider, supervisor } = await setup({ diskNeedsRunning: true });
    await supervisor.perform({ kind: "load", runtimeId: "ollama", modelId: "chat-1" });
    await expect(
      supervisor.perform({ kind: "delete", runtimeId: "ollama", modelId: "chat-1" }),
    ).rejects.toMatchObject({ code: "not_allowed", message: /Descarregue chat-1/ });
    await expect(
      supervisor.perform({ kind: "delete", runtimeId: "ollama", modelId: "nope" }),
    ).rejects.toMatchObject({ code: "not_found" });
    await supervisor.perform({ kind: "stop", runtimeId: "ollama" });
    await expect(
      supervisor.perform({ kind: "delete", runtimeId: "ollama", modelId: "embed-1" }),
    ).rejects.toMatchObject({ code: "not_allowed", message: /Ligue o Ollama/ });
    await expect(
      supervisor.perform({ kind: "pull", runtimeId: "ollama", modelId: "qwen3:8b" }),
    ).rejects.toMatchObject({ code: "not_allowed", message: /Ligue o Ollama/ });
    expect(provider.deleted).toEqual([]);
    await supervisor.dispose();
  });

  it("a failed delete is an error notice and no Removidos event", async () => {
    const { provider, supervisor, events } = await setup();
    provider.failNext.delete = "permission denied";
    await expect(
      supervisor.perform({ kind: "delete", runtimeId: "ollama", modelId: "chat-1" }),
    ).rejects.toMatchObject({ code: "action_failed", message: /apagar chat-1.*permission/ });
    expect(events.some((e) => e.type === "deleted")).toBe(false);
    await supervisor.dispose();
  });

  it("pull shows its progress on the model, holds the lock and ends with the model listed", async () => {
    const { provider, supervisor, events } = await setup();
    provider.hold("pull");
    const pulling = supervisor.perform({ kind: "pull", runtimeId: "ollama", modelId: "qwen3:8b" });
    await new Promise((r) => setTimeout(r, 20));
    const pending = supervisor.getSnapshot().runtimes[0]!.pendingAction;
    expect(pending).toMatchObject({
      kind: "pull",
      modelId: "qwen3:8b",
      progress: { status: "pulling manifest" },
    });
    await expect(
      supervisor.perform({ kind: "delete", runtimeId: "ollama", modelId: "chat-1" }),
    ).rejects.toMatchObject({ code: "conflict", message: /baixar/ });
    provider.release("pull");
    await pulling;
    expect(supervisor.getSnapshot().runtimes[0]!.models.map((m) => m.id)).toContain("qwen3:8b");
    expect(events.find((e) => e.type === "pulled")).toMatchObject({ modelId: "qwen3:8b" });
    await supervisor.dispose();
  });

  it("Cancelar stops a pull", async () => {
    const { provider, supervisor, events } = await setup();
    provider.hold("pull");
    const pulling = supervisor.perform({ kind: "pull", runtimeId: "ollama", modelId: "qwen3:8b" });
    await new Promise((r) => setTimeout(r, 20));
    await supervisor.perform({ kind: "cancel", runtimeId: "ollama" });
    await expect(pulling).rejects.toMatchObject({ code: "cancelled" });
    expect(supervisor.getSnapshot().runtimes[0]!.pendingAction).toBeNull();
    expect(events.some((e) => e.type === "pulled")).toBe(false);
    await supervisor.dispose();
  });
});

const runtime = (over: Partial<RuntimeView>): RuntimeView => ({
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
const model = (id: string, sizeBytes = 100) => ({ ...fakeModel(id, { sizeBytes }), loaded: null });
const hint = (id: string) => ({ command: `ollama pull ${id}`, repo: null, guessed: false });

describe("Removidos (ADR-0016)", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
  });

  it("keeps a model that vanished while the others stayed, with its command", async () => {
    const log = createRemovedLog({ hint: async (_r, m) => hint(m) });
    await log.start();
    log.observe([runtime({ models: [model("a:1"), model("b:1", 300)] })]);
    await log.flush();
    log.observe([runtime({ models: [model("a:1")] })]);
    expect(log.list()).toMatchObject([
      { modelId: "b:1", how: "outside", sizeBytes: 300, reinstall: { command: "ollama pull b:1" } },
    ]);
  });

  it("an empty listing or a Runtime switching on/off is not a removal", async () => {
    const log = createRemovedLog();
    await log.start();
    log.observe([runtime({ models: [model("a"), model("b")] })]);
    log.observe([runtime({ models: [] })]);
    // LM Studio lists other ids while off: compared only with what it listed while off.
    log.observe([runtime({ state: "stopped", models: [model("pub/repo/a.gguf")] })]);
    log.observe([runtime({ models: [model("a"), model("b")] })]);
    expect(log.list()).toEqual([]);
  });

  it("a deletion by the Reator replaces the 'outside' guess; a model back on disk leaves", async () => {
    const log = createRemovedLog();
    await log.start();
    log.observe([runtime({ models: [model("a"), model("b")] })]);
    log.observe([runtime({ models: [model("a")] })]);
    log.recordDeleted({ runtimeId: "ollama", modelId: "b", sizeBytes: 100, reinstall: hint("b") });
    expect(log.list()).toMatchObject([{ modelId: "b", how: "reator" }]);
    log.observe([runtime({ models: [model("a"), model("b:latest")] })]);
    expect(log.list()).toEqual([]);
  });

  it("forgets an entry, and survives a restart through removed.json", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "removed-"));
    dirs.push(dir);
    const file = path.join(dir, "removed.json");
    const log = createRemovedLog({ store: createFileRemovedStore(file) });
    await log.start();
    log.recordDeleted({ runtimeId: "ollama", modelId: "x", sizeBytes: 1, reinstall: hint("x") });
    log.recordDeleted({ runtimeId: "ollama", modelId: "y", sizeBytes: 2, reinstall: hint("y") });
    expect(log.forget(log.list()[0]!.id)).toBe(true);
    expect(log.forget(999)).toBe(false);
    await log.flush();
    const again = createRemovedLog({ store: createFileRemovedStore(file) });
    await again.start();
    expect(again.list().map((e) => e.modelId)).toEqual(["x"]);
    again.recordDeleted({ runtimeId: "ollama", modelId: "z", sizeBytes: 1, reinstall: hint("z") });
    expect(again.list()[0]!.id).toBe(3);
    // Let the last write land before afterEach removes the folder (else ENOTEMPTY).
    await again.flush();
  });

  it("remembers models seen before a restart, so one deleted meanwhile still has its command", async () => {
    const store = createMemoryRemovedStore();
    const first = createRemovedLog({ store, hint: async (_r, m) => hint(m) });
    await first.start();
    first.observe([runtime({ models: [model("a"), model("b")] })]);
    await first.flush();
    const second = createRemovedLog({ store });
    await second.start();
    second.observe([runtime({ models: [model("a")] })]);
    expect(second.list()).toMatchObject([
      { modelId: "b", reinstall: { command: "ollama pull b" } },
    ]);
  });
});

describe("Armazenamento (ADR-0016)", () => {
  it("drives, models largest first with why they can't go, and what can be pulled", async () => {
    const ollama = new FakeProvider({
      id: "ollama",
      displayName: "Ollama",
      diskNeedsRunning: true,
    });
    const llama = new FakeProvider({ id: "llamacpp", displayName: "llama.cpp" });
    const view = await storageView({
      providers: [ollama, llama],
      snapshot: () => ({
        runtimes: [
          runtime({
            state: "stopped",
            models: [model("chat-1", 5e9)],
          }),
          runtime({
            id: "llamacpp",
            displayName: "llama.cpp",
            models: [
              {
                ...model("chat-1", 18e9),
                loaded: { totalBytes: 1, vramBytes: 1, ramBytes: 0, expiresAt: null },
              },
              model("embed-1", 3e8),
            ],
          }),
        ],
      }),
      removed: () => [],
      space: async () => ({ totalBytes: 250e9, freeBytes: 13e9 }),
    });
    expect(view.models.map((m) => [m.runtimeId, m.modelId, m.blocked])).toEqual([
      ["llamacpp", "chat-1", "Descarregue antes de apagar."],
      ["ollama", "chat-1", "Ligue o Ollama para apagar."],
      ["llamacpp", "embed-1", null],
    ]);
    expect(view.drives).toEqual([
      {
        root: FAKE_ROOT,
        totalBytes: 250e9,
        freeBytes: 13e9,
        modelsBytes: 18e9 + 5e9 + 3e8,
        low: true,
      },
    ]);
    expect(view.pullable).toEqual(["ollama", "llamacpp"]);
  });

  it("says how Recuperar would bring each removed model back, read now", async () => {
    const ollama = new FakeProvider({ id: "ollama", diskNeedsRunning: true });
    const llama = new FakeProvider({ id: "llamacpp", recovers: true, models: [fakeModel("a")] });
    await llama.deleteModel("a"); // in the fake Recycle Bin
    const entry = (modelId: string, runtimeId: string, repo: string | null, id: number) => ({
      id,
      runtimeId,
      modelId,
      sizeBytes: 1,
      removedAt: "2026-12-07T00:00:00.000Z",
      how: "reator" as const,
      reinstall: { command: null, repo, guessed: false },
    });
    const view = await storageView({
      providers: [ollama, llama],
      snapshot: () => ({ runtimes: [] }),
      removed: () => [
        entry("a", "llamacpp", null, 1),
        entry("b", "llamacpp", "u/B-GGUF", 2),
        entry("c", "llamacpp", null, 3),
        entry("q:8b", "ollama", null, 4),
      ],
      space: async () => null,
    });
    expect(view.removed.map((e) => [e.modelId, e.recovery])).toEqual([
      ["a", "recycle"],
      ["b", "download"],
      ["c", "command"],
      ["q:8b", "pull"],
    ]);
    expect(view.recoverable).toEqual(["ollama", "llamacpp"]);
  });
});

describe("the way back (ADR-0016)", () => {
  it("guesses the Hugging Face repo from the quantizer and base name, and says it guessed", () => {
    expect(
      guessHfRepo({
        repoUrl: "https://huggingface.co/unsloth",
        baseName: "Qwen3-8B",
        quantizedBy: "Unsloth",
      }),
    ).toEqual({ repo: "unsloth/Qwen3-8B-GGUF", guessed: true });
    expect(
      guessHfRepo({
        repoUrl: "https://huggingface.co/bartowski/Qwen_Qwen3-8B-GGUF",
        baseName: null,
        quantizedBy: null,
      }),
    ).toEqual({ repo: "bartowski/Qwen_Qwen3-8B-GGUF", guessed: false });
    expect(guessHfRepo({ repoUrl: null, baseName: "X", quantizedBy: "Some One" })).toEqual({
      repo: "some-one/X-GGUF",
      guessed: true,
    });
    expect(guessHfRepo(null)).toEqual({ repo: null, guessed: false });
  });

  it("builds hf download for one file or every part, into the model's folder", () => {
    // Folders of this machine's kind (D:\Modelos\gguf on Windows, /Modelos/gguf elsewhere).
    const gguf = path.join(FAKE_ROOT, "Modelos", "gguf");
    const spaced = path.join(FAKE_ROOT, "My Models");
    const m = path.join(FAKE_ROOT, "m");
    expect(
      hfDownloadCommand("unsloth/Qwen3-8B-GGUF", [path.join(gguf, "Qwen3-8B-Q4_K_M.gguf")]),
    ).toBe(`hf download unsloth/Qwen3-8B-GGUF Qwen3-8B-Q4_K_M.gguf --local-dir ${gguf}`);
    expect(
      hfDownloadCommand("o/r", [
        path.join(spaced, "Big-00001-of-00002.gguf"),
        path.join(spaced, "Big-00002-of-00002.gguf"),
      ]),
    ).toBe(`hf download o/r --include "Big-*-of-00002.gguf" --local-dir "${spaced}"`);
    expect(hfDownloadCommand(null, ["a.gguf"])).toBeNull();
    expect(hfDownloadCommand("not a repo", ["a.gguf"])).toBeNull();
    expect(ggufReinstall([path.join(m, "a.gguf")], null, "x/y")).toEqual({
      command: `hf download x/y a.gguf --local-dir ${m}`,
      repo: "x/y",
      guessed: false,
    });
  });

  it("deleted and pulled become Histórico events with the size", () => {
    expect(
      diskChange({
        kind: "deleted",
        runtimeId: "ollama",
        modelId: "qwen3:8b",
        sizeBytes: 5225388164,
      }),
    ).toMatchObject({
      kind: "deleted",
      text: "qwen3:8b apagado do disco · 4,9 GB",
      sizeBytes: 5225388164,
    });
    const log = createActivityLog();
    log.recordDisk({ kind: "pulled", runtimeId: "ollama", modelId: "a", sizeBytes: null });
    expect(log.list()).toMatchObject([{ kind: "pulled", text: "a baixado de novo" }]);
  });
});

describe("driveOf (ADR-0018)", () => {
  // A Linux machine: "/" on device 1, a second disk mounted at /mnt/dados (device 2).
  const devices: Record<string, number> = {
    "/": 1,
    "/home": 1,
    "/home/ana": 1,
    "/home/ana/.ollama": 1,
    "/mnt": 1,
    "/mnt/dados": 2,
    "/mnt/dados/modelos": 2,
  };
  const deviceOf = async (p: string) => devices[p] ?? null;

  it("is the drive letter on Windows", async () => {
    expect(await driveOf("D:\\Modelos\\gguf", "win32")).toBe("D:\\");
  });

  it("is the mount point elsewhere, not just /", async () => {
    expect(await driveOf("/home/ana/.ollama", "linux", deviceOf)).toBe("/");
    expect(await driveOf("/mnt/dados/modelos", "linux", deviceOf)).toBe("/mnt/dados");
    expect(await driveOf("/mnt/dados", "darwin", deviceOf)).toBe("/mnt/dados");
  });

  it("climbs from the nearest folder that exists (a folder whose models are gone)", async () => {
    expect(await driveOf("/mnt/dados/modelos/sumiu/x", "linux", deviceOf)).toBe("/mnt/dados");
    expect(await driveOf("/nada/aqui", "linux", async () => null)).toBe("/");
  });

  it("finds a real folder's drive on this machine", async () => {
    const root = await driveOf(os.tmpdir());
    expect(path.isAbsolute(root)).toBe(true);
    expect(path.resolve(os.tmpdir()).startsWith(root.replace(/[\\/]$/, ""))).toBe(true);
  });
});

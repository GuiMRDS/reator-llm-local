import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Notice, Snapshot } from "@reator-llm-local/shared";
import { createSupervisor, type RuntimeSupervisor, type ModelCache } from "../src/index.ts";
import { FakeProvider, fakeModel } from "../src/testing/index.ts";

const system = () => ({ totalRamBytes: 16e9, freeRamBytes: 8e9 });

function setup(providers: FakeProvider[], cache?: ModelCache) {
  const sup = createSupervisor({ providers, systemMemory: system, modelCache: cache });
  const snapshots: Snapshot[] = [];
  const notices: Notice[] = [];
  sup.subscribe((e) => {
    if (e.type === "snapshot") snapshots.push(e.snapshot);
    if (e.type === "notice") notices.push(e.notice);
  });
  return { sup, snapshots, notices };
}

const rt = (sup: RuntimeSupervisor, id = "fake") =>
  sup.getSnapshot().runtimes.find((r) => r.id === id)!;

describe("RuntimeSupervisor", () => {
  let sup: RuntimeSupervisor | undefined;
  beforeEach(() => vi.useFakeTimers());
  afterEach(async () => {
    await sup?.dispose();
    vi.useRealTimers();
  });

  it("reports a missing Runtime as not_installed without models", async () => {
    const p = new FakeProvider({ installed: false });
    ({ sup } = setup([p]));
    await sup.start();
    expect(rt(sup)).toMatchObject({ state: "not_installed", models: [], installPath: null });
  });

  it("lists models of a stopped Runtime and of a running one", async () => {
    const stopped = new FakeProvider({ id: "a" });
    const running = new FakeProvider({ id: "b", running: true });
    running.externallyStarted = true;
    ({ sup } = setup([stopped, running]));
    await sup.start();
    expect(rt(sup, "a").state).toBe("stopped");
    expect(rt(sup, "a").models.map((m) => m.id)).toEqual(["chat-1", "embed-1"]);
    expect(rt(sup, "b")).toMatchObject({ state: "running", externallyStarted: true });
  });

  it("picks up a Runtime installed later, on the next detection cycle", async () => {
    const p = new FakeProvider({ installed: false });
    ({ sup } = setup([p]));
    await sup.start();
    p.installed = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(rt(sup).state).toBe("stopped");
    expect(rt(sup).models).toHaveLength(2);
  });

  it("start → starting → running, emitting snapshots along the way", async () => {
    const p = new FakeProvider();
    let snapshots: Snapshot[];
    ({ sup, snapshots } = setup([p]));
    await sup.start();
    p.hold("start");
    const done = sup.perform({ kind: "start", runtimeId: "fake" });
    await vi.advanceTimersByTimeAsync(0);
    expect(rt(sup)).toMatchObject({ state: "starting", pendingAction: { kind: "start" } });
    p.release("start");
    await done;
    expect(rt(sup)).toMatchObject({
      state: "running",
      pendingAction: null,
      externallyStarted: false,
    });
    expect(snapshots.map((s) => s.runtimes[0]!.state)).toEqual(["stopped", "starting", "running"]);
  });

  it("rejects a second Action on the same Runtime while one is pending (conflict)", async () => {
    const p = new FakeProvider();
    ({ sup } = setup([p]));
    await sup.start();
    p.hold("start");
    const first = sup.perform({ kind: "start", runtimeId: "fake" });
    await expect(sup.perform({ kind: "stop", runtimeId: "fake" })).rejects.toMatchObject({
      code: "conflict",
    });
    p.release("start");
    await first;
    expect(p.calls).toEqual(["start"]);
  });

  it("refuses load while stopped, and actions on unknown runtimes/models", async () => {
    const p = new FakeProvider();
    ({ sup } = setup([p]));
    await sup.start();
    await expect(
      sup.perform({ kind: "load", runtimeId: "fake", modelId: "chat-1" }),
    ).rejects.toMatchObject({ code: "not_allowed" });
    await expect(sup.perform({ kind: "start", runtimeId: "nope" })).rejects.toMatchObject({
      code: "not_found",
    });
    await sup.perform({ kind: "start", runtimeId: "fake" });
    await expect(
      sup.perform({ kind: "load", runtimeId: "fake", modelId: "ghost" }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(p.calls).toEqual(["start"]);
  });

  it("shows a Runtime run by a system service and never switches it off (ADR-0019)", async () => {
    const p = new FakeProvider({ running: true });
    p.externallyStarted = true;
    p.service = { manager: "launchd", name: "homebrew.mxcl.ollama" };
    ({ sup } = setup([p]));
    await sup.start();
    expect(rt(sup)).toMatchObject({
      state: "running",
      externallyStarted: true,
      service: { manager: "launchd", name: "homebrew.mxcl.ollama" },
    });
    await expect(sup.perform({ kind: "stop", runtimeId: "fake" })).rejects.toMatchObject({
      code: "not_allowed",
    });
    expect(p.calls).not.toContain("stop");
    await sup.perform({ kind: "load", runtimeId: "fake", modelId: "chat-1" });
    expect(p.calls).toContain("load:chat-1");
  });

  it("load/unload show the Loaded instance with memory usage", async () => {
    const p = new FakeProvider({ running: true });
    ({ sup } = setup([p]));
    await sup.start();
    await sup.perform({ kind: "load", runtimeId: "fake", modelId: "chat-1" });
    const loaded = rt(sup).models.find((m) => m.id === "chat-1")!.loaded;
    expect(loaded).toEqual({
      totalBytes: 2000,
      vramBytes: 1500,
      ramBytes: 500,
      expiresAt: null,
      contextLength: null,
    });
    await sup.perform({ kind: "unload", runtimeId: "fake", modelId: "chat-1" });
    expect(rt(sup).models.find((m) => m.id === "chat-1")!.loaded).toBeNull();
  });

  it("stop clears loaded instances and does not warn", async () => {
    const p = new FakeProvider({ running: true });
    let notices: Notice[];
    ({ sup, notices } = setup([p]));
    await sup.start();
    await sup.perform({ kind: "load", runtimeId: "fake", modelId: "chat-1" });
    await sup.perform({ kind: "stop", runtimeId: "fake" });
    expect(rt(sup).state).toBe("stopped");
    expect(rt(sup).models.every((m) => m.loaded === null)).toBe(true);
    expect(notices).toEqual([]);
  });

  it("a failed Action becomes an error notice and an action_failed error; state is unchanged", async () => {
    const p = new FakeProvider({ running: true });
    let notices: Notice[];
    ({ sup, notices } = setup([p]));
    await sup.start();
    p.failNext.load = "out of memory";
    await expect(
      sup.perform({ kind: "load", runtimeId: "fake", modelId: "chat-1" }),
    ).rejects.toMatchObject({ code: "action_failed" });
    expect(rt(sup).state).toBe("running");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ level: "error", runtimeId: "fake" });
    expect(notices[0]!.message).toContain("out of memory");
  });

  it("a failed start leaves the Runtime in error with the reason, until it runs", async () => {
    const p = new FakeProvider();
    ({ sup } = setup([p]));
    await sup.start();
    p.failNext.start = "timeout";
    await expect(sup.perform({ kind: "start", runtimeId: "fake" })).rejects.toThrow();
    expect(rt(sup)).toMatchObject({ state: "error", error: "timeout" });
    await sup.perform({ kind: "start", runtimeId: "fake" });
    expect(rt(sup)).toMatchObject({ state: "running", error: null });
  });

  it("an unexpected stop becomes stopped + warning; no auto-restart", async () => {
    const p = new FakeProvider({ running: true });
    let notices: Notice[];
    ({ sup, notices } = setup([p]));
    await sup.start();
    p.die();
    await vi.advanceTimersByTimeAsync(2000);
    expect(rt(sup).state).toBe("stopped");
    expect(notices.map((n) => n.level)).toEqual(["warning"]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(p.calls).toEqual([]);
    expect(notices).toHaveLength(1);
  });

  it("a crash of a process we started becomes error with the reason, notified once", async () => {
    const p = new FakeProvider({ running: true });
    let notices: Notice[];
    ({ sup, notices } = setup([p]));
    await sup.start();
    p.die("exit code 3: bind failed");
    await vi.advanceTimersByTimeAsync(2000);
    expect(rt(sup)).toMatchObject({ state: "error", error: "exit code 3: bind failed" });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(notices).toHaveLength(1);
  });

  it("a throwing Provider becomes error state instead of crashing the Supervisor", async () => {
    const p = new FakeProvider();
    p.status = async () => {
      throw new Error("boom");
    };
    const ok = new FakeProvider({ id: "ok", running: true });
    ({ sup } = setup([p, ok]));
    await sup.start();
    expect(rt(sup)).toMatchObject({ state: "error", error: "boom" });
    expect(rt(sup, "ok").state).toBe("running");
  });

  it("does not re-emit identical snapshots on every poll", async () => {
    const p = new FakeProvider({ running: true });
    let snapshots: Snapshot[];
    ({ sup, snapshots } = setup([p]));
    await sup.start();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(snapshots).toHaveLength(1);
  });

  it("fills offline gaps in the model list from the last full listing (cache)", async () => {
    let saved: Record<string, unknown> = {};
    const cache: ModelCache = {
      load: async () => ({}),
      save: async (d) => void (saved = d),
    };
    const p = new FakeProvider({ running: true, models: [fakeModel("m", { kind: "embedding" })] });
    p.offlineHides = ["kind", "family"];
    ({ sup } = setup([p], cache));
    await sup.start();
    expect(saved).toHaveProperty("fake");
    await sup.perform({ kind: "stop", runtimeId: "fake" });
    expect(rt(sup).models[0]).toMatchObject({ kind: "embedding", family: "fake" });

    // A fresh Daemon that starts with the Runtime stopped uses the persisted cache.
    await sup.dispose();
    const p2 = new FakeProvider({ models: [fakeModel("m", { kind: "embedding" })] });
    p2.offlineHides = ["kind"];
    ({ sup } = setup([p2], { load: async () => saved as never, save: async () => {} }));
    await sup.start();
    expect(rt(sup).models[0]!.kind).toBe("embedding");
  });

  it("Cancelar while starting: the start is undone, the Runtime stays off, no error", async () => {
    const p = new FakeProvider();
    let notices: Notice[];
    ({ sup, notices } = setup([p]));
    await sup.start();
    p.hold("start");
    const starting = sup.perform({ kind: "start", runtimeId: "fake" });
    await vi.advanceTimersByTimeAsync(0);
    expect(rt(sup)).toMatchObject({ state: "starting", pendingAction: { kind: "start" } });

    await sup.perform({ kind: "cancel", runtimeId: "fake" });
    await expect(starting).rejects.toMatchObject({ code: "cancelled" });
    expect(rt(sup)).toMatchObject({ state: "stopped", pendingAction: null, error: null });
    expect(p.running).toBe(false);
    expect(p.calls).toContain("cancelled:start");
    expect(notices.map((n) => [n.level, n.message])).toEqual([
      ["info", "Cancelado: ligar (Fake)."],
    ]);
  });

  it("Cancelar while loading: the model ends out of memory and the Runtime keeps running", async () => {
    const p = new FakeProvider({ running: true });
    ({ sup } = setup([p]));
    await sup.start();
    p.hold("load");
    const loading = sup.perform({ kind: "load", runtimeId: "fake", modelId: "chat-1" });
    await vi.advanceTimersByTimeAsync(0);
    expect(rt(sup).pendingAction).toEqual({ kind: "load", modelId: "chat-1" });

    await sup.perform({ kind: "cancel", runtimeId: "fake" });
    await expect(loading).rejects.toMatchObject({ code: "cancelled" });
    expect(rt(sup)).toMatchObject({ state: "running", pendingAction: null });
    expect(rt(sup).models.find((m) => m.id === "chat-1")!.loaded).toBeNull();
  });

  it("Cancelar only applies to a start or a load in progress", async () => {
    const p = new FakeProvider({ running: true });
    ({ sup } = setup([p]));
    await sup.start();
    await expect(sup.perform({ kind: "cancel", runtimeId: "fake" })).rejects.toMatchObject({
      code: "not_allowed",
    });
    p.hold("stop");
    const stopping = sup.perform({ kind: "stop", runtimeId: "fake" });
    await vi.advanceTimersByTimeAsync(0);
    await expect(sup.perform({ kind: "cancel", runtimeId: "fake" })).rejects.toMatchObject({
      code: "not_allowed",
    });
    p.release("stop");
    await stopping;
  });
});

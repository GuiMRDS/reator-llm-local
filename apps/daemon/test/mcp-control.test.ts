import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describeAction, McpToolError, runAction, runTest } from "../src/mcp/control.ts";
import { makeWorld, type World } from "./mcp-fixtures.ts";

describe("MCP control (ADR-0012)", () => {
  let w: World;
  const control = () => ({
    perform: w.supervisor.perform.bind(w.supervisor),
    test: w.supervisor.test.bind(w.supervisor),
  });
  beforeEach(async () => {
    w = await makeWorld();
  });
  afterEach(async () => {
    vi.useRealTimers();
    await w.dispose();
  });

  it("describes what the agent asked for in the user's words", () => {
    expect(describeAction(w.view, { kind: "start", runtimeId: "lmstudio" })).toBe(
      "ligar LM Studio",
    );
    expect(describeAction(w.view, { kind: "load", runtimeId: "ollama", modelId: "idle:3b" })).toBe(
      "carregar idle:3b",
    );
    expect(describeAction(w.view, { kind: "test", runtimeId: "ollama", modelId: "fast:1b" })).toBe(
      "testar fast:1b",
    );
  });

  it("runs an Ação through the Supervisor and returns the Runtime after it", async () => {
    const out = await runAction(w.view, control(), {
      kind: "unload",
      runtimeId: "ollama",
      modelId: "slow:8b",
    });
    expect(out.done).toBe(true);
    expect(out.message).toBe("Model unloaded.");
    expect(out.runtime?.loadedModels).not.toContain("slow:8b");
    expect(w.ollama.calls).toContain("unload:slow:8b");
  });

  it("turns the Supervisor's refusals into a tool error with its code", async () => {
    const err = await runAction(w.view, control(), {
      kind: "load",
      runtimeId: "lmstudio",
      modelId: "x",
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(McpToolError);
    expect((err as Error).message).toMatch(/^\w+: /);
  });

  it("answers 'still in progress' past the wait, sends progress, and never cancels", async () => {
    w.ollama.hold("load");
    const progress: number[] = [];
    const out = await runAction(
      w.view,
      control(),
      { kind: "load", runtimeId: "ollama", modelId: "idle:3b" },
      { waitMs: 120, progressEveryMs: 30, onProgress: (ms) => progress.push(ms) },
    );
    expect(out.done).toBe(false);
    expect(out.message).toMatch(/Still in progress.*get_status.*cancel/);
    expect(progress.length).toBeGreaterThanOrEqual(2);
    expect(w.supervisor.getSnapshot().runtimes[0]!.pendingAction).toMatchObject({ kind: "load" });
    expect(w.ollama.calls).not.toContain("cancelled:load:idle:3b");
    w.ollama.release("load");
    await vi.waitFor(() =>
      expect(w.supervisor.getSnapshot().runtimes[0]!.pendingAction).toBeNull(),
    );
  });

  it("a test returns only numbers, never the answer's text", async () => {
    w.ollama.testScript = { tokens: ["segredo", " da resposta"] };
    const out = await runTest(control(), { runtimeId: "ollama", modelId: "fast:1b" });
    expect(out.outcome).toBe("ok");
    expect(JSON.stringify(out)).not.toMatch(/segredo/);
  });
});

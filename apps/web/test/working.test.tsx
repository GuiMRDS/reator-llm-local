// Motion means work: what counts as a Runtime working, and that only those move on screen.
import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LiveRequest, Metrics, RuntimeView, Snapshot } from "@reator-llm-local/shared";
import { RuntimeCard } from "../src/components/RuntimeCard.tsx";
import { workingRuntimes } from "../src/logic/working.ts";

const runtime = (over: Partial<RuntimeView> = {}): RuntimeView => ({
  id: "ollama",
  displayName: "Ollama",
  processPerModel: false,
  state: "running",
  externallyStarted: false,
  installPath: "C:/Ollama/ollama.exe",
  error: null,
  pendingAction: null,
  models: [],
  ...over,
});
const snapshot = (...runtimes: RuntimeView[]): Snapshot => ({
  runtimes,
  system: { totalRamBytes: 16e9, freeRamBytes: 8e9 },
  updatedAt: "now",
});
const sample = (cpuPercent: number, gpuPercent: number | null) =>
  ({
    runtimes: [
      { runtimeId: "ollama", processes: 1, cpuPercent, gpuPercent, memoryBytes: 1, vramBytes: 1 },
    ],
  }) as Metrics;
const request = { runtimeId: "lmstudio", modelId: "m", agent: "opencode" } as LiveRequest;

describe("workingRuntimes", () => {
  it("a Runtime that is only on isn't working", () => {
    expect(workingRuntimes(snapshot(runtime()), [sample(3, 2)], []).size).toBe(0);
    expect(workingRuntimes(null, [], []).size).toBe(0);
  });
  it("an Ação in progress, a Gateway request and measured use are work", () => {
    const loading = runtime({ pendingAction: { kind: "load", modelId: "m" } });
    expect([...workingRuntimes(snapshot(loading), [], [])]).toEqual(["ollama"]);
    expect([...workingRuntimes(snapshot(runtime()), [], [request])]).toEqual(["lmstudio"]);
    expect([...workingRuntimes(snapshot(runtime()), [sample(0, 10)], [])]).toEqual(["ollama"]);
    expect([...workingRuntimes(snapshot(runtime()), [sample(20, null)], [])]).toEqual(["ollama"]);
  });
  it("a short dip keeps it working; three quiet samples end it", () => {
    const busy = sample(0, 80);
    const quiet = sample(0, 0);
    expect(workingRuntimes(null, [busy, quiet, quiet], []).size).toBe(1);
    expect(workingRuntimes(null, [busy, quiet, quiet, quiet], []).size).toBe(0);
  });
});

describe("motion", () => {
  afterEach(cleanup);

  it("the Runtime's card moves only while it works", () => {
    const card = (working: boolean) => (
      <RuntimeCard
        runtime={runtime()}
        totalRamBytes={16e9}
        index={0}
        working={working}
        onAction={vi.fn()}
      />
    );
    const { rerender } = render(card(false));
    const article = screen.getByRole("article", { name: "Ollama" });
    expect(article.hasAttribute("data-working")).toBe(false);
    rerender(card(true));
    expect(article.hasAttribute("data-working")).toBe(true);
  });

  // A smooth endless animation redraws the window at the monitor's rate while it is on screen.
  it("endless animations in styles.css belong to something in progress and use steps()", () => {
    const css = readFileSync(path.resolve(import.meta.dirname, "../src/styles.css"), "utf8");
    const lines = css.split("\n").filter((l) => /\binfinite\b/.test(l));
    expect(lines.filter((l) => !l.includes("steps("))).toEqual([]);
    const endless = [...css.matchAll(/([^{}]+)\{[^{}]*\binfinite\b[^{}]*\}/g)].flatMap((m) =>
      m[1]!
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .split(",")
        .map((s) => s.trim()),
    );
    const inProgress =
      /\[data-working\]|\[data-s="(starting|stopping)"\]|\.busy|\.mtest-running|\.perf-serving|\.agu-live/;
    expect(endless.length).toBeGreaterThan(0);
    expect(endless.filter((s) => !inProgress.test(s))).toEqual([]);
  });
});

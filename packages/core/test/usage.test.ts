import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createFileUsageStore,
  createMemoryUsageStore,
  createUsageLog,
  localDay,
  type UsageStart,
} from "../src/usage.ts";

const START: UsageStart = {
  agent: "opencode",
  runtimeId: "ollama",
  modelId: "qwen3:8b",
  api: "openai",
  kind: "chat",
};

describe("usage log (ADR-0013)", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
  });

  it("follows a request live, then keeps its numbers and adds them to the day", async () => {
    let t = Date.parse("2026-12-05T12:00:00");
    const log = createUsageLog({ now: () => t, throttleMs: 0 });
    await log.start();
    const h = log.begin(START);
    expect(log.view().live).toMatchObject([{ agent: "opencode", modelId: "qwen3:8b" }]);
    t += 300;
    h.firstToken();
    t += 1000;
    h.progress(20);
    expect(log.view().live[0]).toMatchObject({
      firstTokenMs: 300,
      outputTokens: 20,
      tokensPerSecond: 20,
    });
    t += 1000;
    const r = h.finish({
      outcome: "ok",
      status: 200,
      inputTokens: 100,
      outputTokens: 40,
      estimated: false,
    });
    expect(r).toMatchObject({ firstTokenMs: 300, tokensPerSecond: 20, durationMs: 2300 });
    expect(log.view().live).toEqual([]);
    expect(log.view().recent).toEqual([r]);
    expect(log.days()).toEqual([
      {
        day: "2026-12-05",
        agent: "opencode",
        runtimeId: "ollama",
        modelId: "qwen3:8b",
        requests: 1,
        inputTokens: 100,
        outputTokens: 40,
        durationMs: 2300,
      },
    ]);
    // The Runtime's own generation time wins over the wall clock.
    const h2 = log.begin(START);
    h2.firstToken();
    t += 5000;
    expect(
      h2.finish({
        outcome: "ok",
        status: 200,
        inputTokens: 1,
        outputTokens: 50,
        estimated: false,
        generationMs: 1000,
      }).tokensPerSecond,
    ).toBe(50);
    expect(log.days()[0]).toMatchObject({ requests: 2, outputTokens: 90 });
  });

  it("keeps records 7 days (at most the limit) and daily totals 90 days", async () => {
    let t = Date.parse("2026-12-05T12:00:00");
    const log = createUsageLog({ now: () => t, maxRecords: 3 });
    await log.start();
    const end = {
      outcome: "ok" as const,
      status: 200,
      inputTokens: 1,
      outputTokens: 1,
      estimated: false,
    };
    for (let i = 0; i < 5; i++) log.begin(START).finish(end);
    expect(log.records()).toHaveLength(3);
    t += 8 * 24 * 3600_000;
    log.begin(START).finish(end);
    expect(log.records()).toHaveLength(1);
    expect(log.days().map((d) => d.day)).toEqual(["2026-12-05", localDay(t)]);
    t += 90 * 24 * 3600_000;
    log.begin(START).finish(end);
    expect(log.days().map((d) => d.day)).toEqual([localDay(t)]);
  });

  it("the view's days are every kept day (90), so the Histórico can pick a period", async () => {
    let t = Date.parse("2026-12-01T12:00:00");
    const log = createUsageLog({ now: () => t });
    await log.start();
    const end = {
      outcome: "ok" as const,
      status: 200,
      inputTokens: 1,
      outputTokens: 1,
      estimated: false,
    };
    log.begin(START).finish(end);
    t += 7 * 24 * 3600_000;
    log.begin(START).finish(end);
    expect(log.view().days.map((d) => d.day)).toEqual(["2026-12-01", "2026-12-08"]);
    expect(log.days()).toHaveLength(2);
  });

  it("clearing forgets records and totals, saves, and tells listeners", async () => {
    const store = createMemoryUsageStore();
    const log = createUsageLog({ store });
    await log.start();
    const seen: number[] = [];
    log.subscribe((v) => seen.push(v.days.length));
    log
      .begin(START)
      .finish({ outcome: "ok", status: 200, inputTokens: 5, outputTokens: 5, estimated: false });
    await log.clear();
    expect(log.records()).toEqual([]);
    expect(log.days()).toEqual([]);
    expect(store.saved).toMatchObject({ records: [], days: [] });
    expect(seen.at(-1)).toBe(0);
    // Ids keep growing: a cleared log never reuses one.
    expect(log.begin(START).id).toBe(2);
  });

  it("survives a restart through the file, and never holds text", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "usage-"));
    dirs.push(dir);
    const file = path.join(dir, "usage.json");
    const log = createUsageLog({ store: createFileUsageStore(file), saveDelayMs: 0 });
    await log.start();
    const h = log.begin(START);
    h.finish({
      outcome: "cancelled",
      status: null,
      inputTokens: null,
      outputTokens: 3,
      estimated: true,
    });
    await log.flush();
    await new Promise((r) => setTimeout(r, 20));
    await log.flush();
    const again = createUsageLog({ store: createFileUsageStore(file) });
    await again.start();
    expect(again.records()).toMatchObject([{ outcome: "cancelled", estimated: true }]);
    expect(again.begin(START).id).toBe(2);
    const raw = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    expect(Object.keys(raw).sort()).toEqual(["days", "lastId", "records"]);
    await writeFile(file, "{broken");
    const empty = createUsageLog({ store: createFileUsageStore(file) });
    await empty.start();
    expect(empty.records()).toEqual([]);
  });

  it("publishes begin and end at once, progress throttled", async () => {
    const store = createMemoryUsageStore();
    const log = createUsageLog({ store, throttleMs: 50 });
    await log.start();
    const seen: number[] = [];
    log.subscribe((v) => seen.push(v.live.length));
    const h = log.begin(START);
    h.progress(1);
    h.progress(2);
    expect(seen).toEqual([1]);
    await new Promise((r) => setTimeout(r, 80));
    expect(seen).toEqual([1, 1]);
    h.finish({ outcome: "ok", status: 200, inputTokens: 1, outputTokens: 2, estimated: false });
    expect(seen.at(-1)).toBe(0);
  });
});

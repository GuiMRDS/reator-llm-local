import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActivityEvent, UsageDay, UsageView } from "@reator-llm-local/shared";
import { HistoryView } from "../src/components/HistoryView.tsx";
import { localDay } from "../src/logic/agents.ts";
import { niceMax, periodStart, tokenUsage } from "../src/logic/token-usage.ts";

const NOW = Date.parse("2026-12-07T15:00:00");
const DAY = 24 * 3600_000;
const dayAgo = (n: number) => localDay(NOW - n * DAY);

const usageDay = (over: Partial<UsageDay>): UsageDay => ({
  day: dayAgo(0),
  agent: "opencode",
  runtimeId: "ollama",
  modelId: "qwen3:8b",
  requests: 1,
  inputTokens: 100,
  outputTokens: 50,
  durationMs: 10_000,
  ...over,
});

const tested = (over: Partial<ActivityEvent> = {}): ActivityEvent => ({
  id: 1,
  at: new Date(NOW - 3600_000).toISOString(),
  kind: "tested",
  runtimeId: "ollama",
  text: "Teste de modelo",
  modelId: "qwen3:8b",
  test: {
    testKind: "chat",
    outcome: "ok",
    reason: null,
    firstTokenMs: 200,
    tokensPerSecond: 40,
    tokens: 12,
    totalMs: 900,
    estimated: false,
    dimensions: null,
  },
  ...over,
});

const runtimes = [
  {
    id: "ollama",
    displayName: "Ollama",
    processPerModel: false,
    state: "running" as const,
    externallyStarted: false,
    installPath: null,
    error: null,
    pendingAction: null,
    models: [],
  },
];

describe("token usage (Histórico › Tokens)", () => {
  it("sums each model per Runtime over the period, most tokens first", () => {
    const days = [
      usageDay({}),
      usageDay({ day: dayAgo(1), agent: "aider", inputTokens: 1000, outputTokens: 500 }),
      usageDay({ day: dayAgo(3), runtimeId: "lmstudio", modelId: "gemma" }),
      // Outside 7 days: only in 30 and 90.
      usageDay({ day: dayAgo(10), modelId: "old", inputTokens: 9 }),
    ];
    const week = tokenUsage(days, [], runtimes, "7d", NOW);
    expect(week.rows.map((r) => `${r.whereName}/${r.modelId}`)).toEqual([
      "Ollama/qwen3:8b",
      "lmstudio/gemma",
    ]);
    expect(week.rows[0]).toMatchObject({
      requests: 2,
      inputTokens: 1100,
      outputTokens: 550,
      durationMs: 20_000,
      outputPerSecond: 27.5,
      topAgent: "aider",
    });
    expect(week.totals).toMatchObject({ requests: 3, inputTokens: 1200, outputTokens: 600 });
    expect(week.daily).toHaveLength(7);
    expect(week.daily.at(-1)).toMatchObject({ day: dayAgo(0), inputTokens: 100 });
    expect(week.daily.filter((d) => d.requests === 0)).toHaveLength(4);

    expect(tokenUsage(days, [], runtimes, "today", NOW).totals.requests).toBe(1);
    expect(tokenUsage(days, [], runtimes, "30d", NOW).rows.map((r) => r.modelId)).toContain("old");
  });

  it("counts Testes de modelo apart, servers included, never in the Gateway's totals", () => {
    const events = [
      tested(),
      tested({ id: 2, at: new Date(NOW - 20 * DAY).toISOString() }),
      tested({
        id: 3,
        runtimeId: null,
        server: { url: "http://10.0.0.2:11434", name: "Servidor da sala" },
        modelId: "llama3",
      }),
    ];
    const r = tokenUsage([], events, runtimes, "7d", NOW);
    expect(r.rows).toMatchObject([
      // Same test tokens: by name.
      { whereName: "Servidor da sala", modelId: "llama3", tests: 1 },
      { whereName: "Ollama", modelId: "qwen3:8b", tests: 1, testTokens: 12, requests: 0 },
    ]);
    expect(r.totals).toMatchObject({ tests: 2, testTokens: 24, inputTokens: 0 });
  });

  it("picks the period's first day and a round axis top", () => {
    expect(periodStart("today", NOW)).toBe(dayAgo(0));
    expect(periodStart("90d", NOW)).toBe(dayAgo(89));
    expect([0, 7, 11, 180, 2001, 50_000].map(niceMax)).toEqual([10, 10, 20, 200, 5000, 50_000]);
  });
});

describe("Histórico › Tokens (screen)", () => {
  afterEach(cleanup);
  const usage: UsageView = {
    live: [],
    recent: [],
    days: [usageDay({ day: localDay(Date.now()) })],
  };

  it("shows tokens per model, per day as a table too, and clears only after confirming", () => {
    const onClearUsage = vi.fn();
    const onClear = vi.fn();
    render(
      <HistoryView
        events={[]}
        snapshot={null}
        onClear={onClear}
        tokenUsage={usage}
        onClearUsage={onClearUsage}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Tokens" }));
    const table = screen.getByRole("table", { name: "Tokens por modelo" });
    expect(within(table).getByRole("rowheader").textContent).toContain("qwen3:8b");
    expect(within(table).getByText("150")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Tabela" }));
    expect(screen.getByRole("region", { name: "Tokens por dia em tabela" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Hoje" }));
    expect(screen.queryByRole("button", { name: "Tabela" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Limpar uso/ }));
    expect(onClearUsage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Apagar o uso de tokens/ }));
    expect(onClearUsage).toHaveBeenCalledOnce();
    expect(onClear).not.toHaveBeenCalled();
  });

  it("has nothing to clear without counts", () => {
    render(<HistoryView events={[]} snapshot={null} onClear={vi.fn()} tokenUsage={null} />);
    fireEvent.click(screen.getByRole("button", { name: "Tokens" }));
    expect(screen.getByText(/Nenhum token neste período/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Limpar uso/ }).hasAttribute("disabled")).toBe(true);
  });
});

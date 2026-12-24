/**
 * Pure rules for the "Tokens" view of the Histórico: what the Gateway counted (ADR-0013) per
 * model and per day over a period, beside the Testes de modelo the Histórico kept (ADR-0010).
 * Numbers only, as the Daemon keeps them.
 */
import { tr, type ActivityEvent, type RuntimeView, type UsageDay } from "@reator-llm-local/shared";
import { localDay } from "./agents.ts";

export type UsagePeriod = "today" | "7d" | "30d" | "90d";

/** The periods the user picks from, and how many local days each covers (today included). */
export const USAGE_PERIODS: { id: UsagePeriod; label: string; days: number }[] = [
  {
    id: "today",
    get label() {
      return tr("Hoje", "Today");
    },
    days: 1,
  },
  {
    id: "7d",
    get label() {
      return tr("7 dias", "7 days");
    },
    days: 7,
  },
  {
    id: "30d",
    get label() {
      return tr("30 dias", "30 days");
    },
    days: 30,
  },
  {
    id: "90d",
    get label() {
      return tr("90 dias", "90 days");
    },
    days: 90,
  },
];

const DAY_MS = 24 * 3600_000;
const daysOf = (p: UsagePeriod) => USAGE_PERIODS.find((x) => x.id === p)!.days;

/** First local day (YYYY-MM-DD) inside the period. */
export function periodStart(p: UsagePeriod, now: number): string {
  return localDay(now - (daysOf(p) - 1) * DAY_MS);
}

export interface ModelTokenRow {
  /** Runtime id, or the server's address for a test on a server that isn't a Runtime. */
  where: string;
  whereName: string;
  modelId: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  /** Time the Gateway's requests took, start to end. */
  durationMs: number;
  /** Output tokens per second of request (prompt reading included); null with no time. */
  outputPerSecond: number | null;
  /** The agent that spent the most tokens on this model in the period. */
  topAgent: string | null;
  /** Testes de modelo in the period, and the answer tokens they produced. */
  tests: number;
  testTokens: number;
}

export interface TokenTotalsRow {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  tests: number;
  testTokens: number;
}

export interface DailyTokens {
  day: string;
  /** "07/12". */
  label: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
}

export interface TokenUsageReport {
  rows: ModelTokenRow[];
  totals: TokenTotalsRow;
  /** Every day of the period, oldest first, empty days included. */
  daily: DailyTokens[];
}

const shortDay = (day: string) =>
  tr(`${day.slice(8, 10)}/${day.slice(5, 7)}`, `${day.slice(5, 7)}/${day.slice(8, 10)}`);

/**
 * One row per model and Runtime (their names don't match across Runtimes), most tokens first,
 * the period's totals, and the tokens of each day.
 */
export function tokenUsage(
  days: UsageDay[],
  events: ActivityEvent[],
  runtimes: RuntimeView[],
  period: UsagePeriod,
  now: number,
): TokenUsageReport {
  const start = periodStart(period, now);
  const nameOf = (id: string) => runtimes.find((r) => r.id === id)?.displayName ?? id;
  const rows = new Map<string, ModelTokenRow>();
  const agentTokens = new Map<string, Map<string, number>>();
  const row = (where: string, whereName: string, modelId: string) => {
    const k = `${where}\n${modelId}`;
    let r = rows.get(k);
    if (!r) {
      r = {
        where,
        whereName,
        modelId,
        requests: 0,
        inputTokens: 0,
        outputTokens: 0,
        durationMs: 0,
        outputPerSecond: null,
        topAgent: null,
        tests: 0,
        testTokens: 0,
      };
      rows.set(k, r);
    }
    return { k, r };
  };

  const daily = new Map<string, DailyTokens>();
  for (let i = daysOf(period) - 1; i >= 0; i--) {
    const day = localDay(now - i * DAY_MS);
    daily.set(day, { day, label: shortDay(day), requests: 0, inputTokens: 0, outputTokens: 0 });
  }

  for (const d of days) {
    if (d.day < start) continue;
    const { k, r } = row(d.runtimeId, nameOf(d.runtimeId), d.modelId);
    r.requests += d.requests;
    r.inputTokens += d.inputTokens;
    r.outputTokens += d.outputTokens;
    r.durationMs += d.durationMs;
    const agents = agentTokens.get(k) ?? new Map<string, number>();
    agents.set(d.agent, (agents.get(d.agent) ?? 0) + d.inputTokens + d.outputTokens);
    agentTokens.set(k, agents);
    const day = daily.get(d.day);
    if (day) {
      day.requests += d.requests;
      day.inputTokens += d.inputTokens;
      day.outputTokens += d.outputTokens;
    }
  }

  for (const e of events) {
    if (e.kind !== "tested" || !e.modelId || !e.test) continue;
    if (localDay(Date.parse(e.at)) < start) continue;
    const where = e.runtimeId ?? e.server?.url;
    if (!where) continue;
    const { r } = row(where, e.runtimeId ? nameOf(e.runtimeId) : e.server!.name, e.modelId);
    r.tests += 1;
    r.testTokens += e.test.tokens ?? 0;
  }

  for (const [k, r] of rows) {
    if (r.durationMs > 0 && r.outputTokens > 0) {
      r.outputPerSecond = Math.round((r.outputTokens / (r.durationMs / 1000)) * 10) / 10;
    }
    const agents = [...(agentTokens.get(k) ?? new Map<string, number>())];
    agents.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    r.topAgent = agents[0]?.[0] ?? null;
  }

  const list = [...rows.values()].sort(
    (a, b) =>
      b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens) ||
      b.testTokens - a.testTokens ||
      a.modelId.localeCompare(b.modelId),
  );
  const totals: TokenTotalsRow = {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    durationMs: 0,
    tests: 0,
    testTokens: 0,
  };
  for (const r of list) {
    totals.requests += r.requests;
    totals.inputTokens += r.inputTokens;
    totals.outputTokens += r.outputTokens;
    totals.durationMs += r.durationMs;
    totals.tests += r.tests;
    totals.testTokens += r.testTokens;
  }
  return { rows: list, totals, daily: [...daily.values()] };
}

/** A round top for the chart's axis: 1, 2 or 5 times a power of ten, at least 10. */
export function niceMax(v: number): number {
  if (v <= 10) return 10;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

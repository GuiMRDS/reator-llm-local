import { tr, type ActivityEvent, type RuntimeView } from "@reator-llm-local/shared";
import { fmtMs, fmtSpeed } from "./model-test.ts";
import { fmtNum, kindLabel } from "./present.ts";
import { clockText, dayText } from "./dates.ts";

/** Pure rules for the "Histórico" tab and the activity details. */

/** "8 s", "12 min", "1 h 05 min", "2 d 3 h". */
export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "—";
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ${String(m % 60).padStart(2, "0")} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

const clock = (iso: string) => clockText(iso);

/** The top-bar Atividade is about what changed: MCP queries change nothing (ADR-0011). */
export const isChange = (e: ActivityEvent) => e.kind !== "queried";

/** "8.2B · Q4_K_M · Chat": what the model is, from what the Runtime reported. */
export function modelSpec(model: ActivityEvent["model"]): string | null {
  if (!model) return null;
  const parts = [model.parameterSize, model.quantization, kindLabel[model.kind]].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/** The small facts under an event: what model, how big, how long. */
export function eventDetails(e: ActivityEvent): string[] {
  const out: string[] = [];
  const spec = modelSpec(e.model);
  if (spec) out.push(spec);
  switch (e.kind) {
    case "loaded":
      if (e.durationMs != null)
        out.push(
          tr(
            `carregou em ${formatDuration(e.durationMs)}`,
            `loaded in ${formatDuration(e.durationMs)}`,
          ),
        );
      break;
    case "unloaded":
      if (e.durationMs != null)
        out.push(
          tr(
            `ficou ${formatDuration(e.durationMs)} na memória`,
            `${formatDuration(e.durationMs)} in memory`,
          ),
        );
      if (e.activeMs != null)
        out.push(
          tr(`em uso ${formatDuration(e.activeMs)}`, `in use ${formatDuration(e.activeMs)}`),
        );
      break;
    case "running":
      if (e.durationMs != null)
        out.push(
          tr(
            `ligou em ${formatDuration(e.durationMs)}`,
            `started in ${formatDuration(e.durationMs)}`,
          ),
        );
      break;
    case "stopped":
    case "error":
      if (e.durationMs != null)
        out.push(
          tr(
            `ficou ligado ${formatDuration(e.durationMs)}`,
            `was on for ${formatDuration(e.durationMs)}`,
          ),
        );
      break;
    case "queried":
      // The text already says who and which tools; how long the group lasted is the detail.
      if (e.mcp && clock(e.mcp.since) !== clock(e.at)) {
        out.push(
          tr(
            `de ${clock(e.mcp.since)} a ${clock(e.at)}`,
            `from ${clock(e.mcp.since)} to ${clock(e.at)}`,
          ),
        );
      }
      break;
    case "agent_action":
      if (e.agent) out.push(`via ${e.agent.tool}`);
      break;
    case "tested": {
      const t = e.test;
      if (!t) break;
      if (t.outcome === "failed") {
        if (t.reason) out.push(t.reason);
        break;
      }
      if (t.firstTokenMs !== null)
        out.push(
          tr(`1º token em ${fmtMs(t.firstTokenMs)}`, `1st token in ${fmtMs(t.firstTokenMs)}`),
        );
      if (t.tokens !== null) out.push(`${fmtNum(t.tokens)} tokens`);
      if (t.dimensions !== null)
        out.push(tr(`${fmtNum(t.dimensions)} dimensões`, `${fmtNum(t.dimensions)} dimensions`));
      if (t.totalMs > 0) out.push(`total ${fmtMs(t.totalMs)}`);
      break;
    }
  }
  return out;
}

export interface ModelUsageRow {
  runtimeId: string;
  runtimeName: string;
  modelId: string;
  spec: string | null;
  bytes: number | null;
  loads: number;
  /** Closed sessions plus the open one (if loaded now). */
  inMemoryMs: number;
  /** Closed sessions only: busy time is only known once the model leaves memory. */
  activeMs: number;
  lastAt: string;
  /** Loaded right now, since when (null if not loaded). */
  loadedSince: string | null;
  /** Speed of the last Teste de modelo that answered ("42,5 tokens/s"), if any. */
  lastSpeed: string | null;
}

/**
 * One row per model seen in the history: how often it was loaded, how long it stayed,
 * how long the Runtime was busy with it. Most recently used first.
 */
export function modelUsage(
  events: ActivityEvent[],
  runtimes: RuntimeView[],
  nowMs: number,
): ModelUsageRow[] {
  const rows = new Map<string, ModelUsageRow>();
  // Oldest first, so the latest "loaded" wins as the open session.
  for (const e of [...events].reverse()) {
    const counts = e.kind === "loaded" || e.kind === "unloaded" || e.kind === "tested";
    if (!e.modelId || !e.runtimeId || !counts) continue;
    const k = `${e.runtimeId}/${e.modelId}`;
    const row =
      rows.get(k) ??
      ({
        runtimeId: e.runtimeId,
        runtimeName: runtimes.find((r) => r.id === e.runtimeId)?.displayName ?? e.runtimeId,
        modelId: e.modelId,
        spec: null,
        bytes: null,
        loads: 0,
        inMemoryMs: 0,
        activeMs: 0,
        lastAt: e.at,
        loadedSince: null,
        lastSpeed: null,
      } satisfies ModelUsageRow);
    row.spec = modelSpec(e.model) ?? row.spec;
    row.lastAt = e.at;
    if (e.kind === "tested") {
      const t = e.test;
      if (t?.outcome === "ok" && t.tokensPerSecond !== null) {
        row.lastSpeed = fmtSpeed(t.tokensPerSecond, t.estimated);
      }
    } else if (e.kind === "loaded") {
      row.loads += 1;
      row.bytes = e.bytes ?? row.bytes;
      row.loadedSince = e.at;
    } else {
      row.inMemoryMs += e.durationMs ?? 0;
      row.activeMs += e.activeMs ?? 0;
      row.loadedSince = null;
    }
    rows.set(k, row);
  }
  for (const row of rows.values()) {
    const live = runtimes
      .find((r) => r.id === row.runtimeId)
      ?.models.find((m) => m.id === row.modelId)?.loaded;
    if (row.loadedSince && live) row.inMemoryMs += nowMs - Date.parse(row.loadedSince);
    else row.loadedSince = null;
  }
  return [...rows.values()].sort((a, b) =>
    a.loadedSince && !b.loadedSince
      ? -1
      : b.loadedSince && !a.loadedSince
        ? 1
        : Date.parse(b.lastAt) - Date.parse(a.lastAt),
  );
}

/** Events grouped by local day, newest day first ("Hoje", "Ontem", "28/11"). */
export function groupByDay(
  events: ActivityEvent[],
  nowMs: number,
): { label: string; events: ActivityEvent[] }[] {
  const dayKey = (ms: number) => new Date(ms).toDateString();
  const today = dayKey(nowMs);
  const yesterday = dayKey(nowMs - 86_400_000);
  const groups: { label: string; events: ActivityEvent[] }[] = [];
  let current = "";
  for (const e of events) {
    const ms = Date.parse(e.at);
    const k = dayKey(ms);
    if (k !== current) {
      current = k;
      const label =
        k === today
          ? tr("Hoje", "Today")
          : k === yesterday
            ? tr("Ontem", "Yesterday")
            : dayText(ms, true);
      groups.push({ label, events: [] });
    }
    groups[groups.length - 1]!.events.push(e);
  }
  return groups;
}

/** Dot color per event kind (same in the top-bar menu and the Histórico tab). */
export const activityColor: Record<ActivityEvent["kind"], string> = {
  running: "var(--ok)",
  loaded: "var(--yellow)",
  error: "var(--err)",
  starting: "var(--warn)",
  stopping: "var(--warn)",
  loading: "var(--warn)",
  stopped: "var(--muted)",
  unloaded: "var(--muted)",
  tested: "var(--yellow)",
  /** An agent only read (ADR-0011): the machine's color, not the AI's. */
  queried: "var(--coolant)",
  /** An agent asked for an Ação (ADR-0012): the AI acting. */
  agent_action: "var(--yellow)",
  /** Deleted from the disk (ADR-0016): something lost, in the error's color. */
  deleted: "var(--err)",
  /** Downloaded again: the machine's disk, the machine's color. */
  pulled: "var(--coolant)",
  /** Back on the disk (ADR-0016): the machine's color, like a download. */
  recovered: "var(--coolant)",
};

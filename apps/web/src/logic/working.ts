import type { LiveRequest, Metrics, Snapshot } from "@reator-llm-local/shared";

/** A Runtime counts as busy from here on: the same limits the Histórico uses (activity.ts). */
const BUSY_GPU = 10;
const BUSY_CPU = 20;
/** Samples looked back, so a short dip between two tokens doesn't stop the motion. */
const SAMPLES = 3;

/**
 * The Runtimes doing something now: an Ação or a Teste de modelo in progress, a request through
 * the Gateway, or measured use (an agent talking straight to the Runtime). On, or with a model
 * in memory, isn't working: only these ones move on screen.
 */
export function workingRuntimes(
  snapshot: Snapshot | null,
  metrics: Metrics[],
  live: LiveRequest[],
): Set<string> {
  const working = new Set(live.map((l) => l.runtimeId));
  for (const r of snapshot?.runtimes ?? []) if (r.pendingAction) working.add(r.id);
  for (const m of metrics.slice(-SAMPLES)) {
    for (const u of m.runtimes) {
      if ((u.gpuPercent ?? 0) >= BUSY_GPU || u.cpuPercent >= BUSY_CPU) working.add(u.runtimeId);
    }
  }
  return working;
}

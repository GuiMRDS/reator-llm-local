import type { AssistantView, ExecutionProfile, KvCacheType } from "@reator-llm-local/shared";
import type { GgufSummary } from "../gguf/summary.ts";
import { plan, type Machine } from "./plan.ts";
import type { ProfileLog } from "./profile-log.ts";

/** Context assumed when the GGUF doesn't say its maximum. */
const DEFAULT_CONTEXT = 8192;
const STEP = 1024;

/**
 * The largest context (a multiple of 1024, at least 2048) below `ctx` at which the whole model
 * fits on the GPU; null when not even 2048 does. The KV cache grows with the context, so the
 * fit is monotonic and a binary search finds the edge.
 */
function largestGpuFit(at: (ctx: number) => ReturnType<typeof plan>, ctx: number): number | null {
  const fits = (c: number) => at(c).profiles.some((x) => x.kind === "gpu");
  let lo = 2;
  let hi = Math.floor((ctx - 1) / STEP);
  if (hi < lo || !fits(lo * STEP)) return null;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid * STEP)) lo = mid;
    else hi = mid - 1;
  }
  return lo * STEP;
}

export interface AssistantInput {
  modelId: string;
  summary: GgufSummary;
  machine: Machine;
  /** Requested context, clamped to the model's own maximum; left out: that maximum (ADR-0017). */
  contextSize?: number | undefined;
  kvCache: KvCacheType;
  fileKey: string;
  machineKey: string;
  log: ProfileLog;
  command: (profile: ExecutionProfile) => Promise<string>;
}

/** Everything the Assistente de memória shows for one model (ADR-0015). */
export async function buildAssistantView(i: AssistantInput): Promise<AssistantView> {
  const s = i.summary;
  const wanted = i.contextSize ?? s.contextLength ?? DEFAULT_CONTEXT;
  const contextSize = Math.max(512, s.contextLength ? Math.min(wanted, s.contextLength) : wanted);
  const factor = i.log.speedFactor(i.machineKey);
  const at = (ctx: number) =>
    plan(s, i.machine, {
      contextSize: ctx,
      kvCache: i.kvCache,
      ...(factor !== null && { speedFactor: factor }),
    });
  const p = at(contextSize);
  const profiles = await Promise.all(
    p.profiles.map(async (x) => ({
      ...x,
      calibrated: factor !== null,
      command: await i.command(x.profile),
      measured: i.log.measured(i.fileKey, i.machineKey, x.profile),
    })),
  );
  return {
    modelId: i.modelId,
    model: {
      name: s.name,
      architecture: s.architecture,
      parameters: s.parameters,
      layers: s.layers,
      contextLength: s.contextLength,
      quantization: s.quantization,
      moe: s.moe ? { experts: s.moe.experts, activeExperts: s.moe.activeExperts } : null,
      totalBytes: s.bytes.total,
      expertBytes: s.bytes.experts,
      kvBytes: p.kvBytes,
    },
    machine: {
      ...i.machine,
      vramBudgetBytes: p.vramBudgetBytes,
      ramBudgetBytes: p.ramBudgetBytes,
    },
    contextSize,
    kvCache: i.kvCache,
    profiles,
    verdict: p.verdict,
    lastWorking: i.log.lastWorking(i.fileKey, i.machineKey),
    lastChosen: i.log.lastChosen(i.fileKey, i.machineKey),
    largestFit: p.profiles.some((x) => x.kind === "gpu") ? null : largestGpuFit(at, contextSize),
  };
}

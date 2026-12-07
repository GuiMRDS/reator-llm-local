import type { AssistantView, ExecutionProfile, KvCacheType } from "@reator-llm-local/shared";
import type { GgufSummary } from "../gguf/summary.ts";
import { plan, type Machine } from "./plan.ts";
import type { ProfileLog } from "./profile-log.ts";

export interface AssistantInput {
  modelId: string;
  summary: GgufSummary;
  machine: Machine;
  /** Requested context; clamped to the model's own maximum. */
  contextSize: number;
  kvCache: KvCacheType;
  fileKey: string;
  machineKey: string;
  log: ProfileLog;
  command: (profile: ExecutionProfile) => Promise<string>;
}

/** Everything the Assistente de memória shows for one model (ADR-0015). */
export async function buildAssistantView(i: AssistantInput): Promise<AssistantView> {
  const s = i.summary;
  const contextSize = Math.max(
    512,
    s.contextLength ? Math.min(i.contextSize, s.contextLength) : i.contextSize,
  );
  const factor = i.log.speedFactor(i.machineKey);
  const p = plan(s, i.machine, {
    contextSize,
    kvCache: i.kvCache,
    ...(factor !== null && { speedFactor: factor }),
  });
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
  };
}

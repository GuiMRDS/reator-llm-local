import {
  ASSISTANT_CONTEXTS,
  type AssistantProfile,
  type AssistantView,
  type DiskKind,
  type Snapshot,
  type SpeedClass,
} from "@reator-llm-local/shared";
import { fmtNum, formatBytes, modelControls } from "./present.ts";

/** Words for the Assistente de memória (ADR-0015). Pure: unit-tested, no React. */

export const SPEED_LABEL: Record<SpeedClass, string> = {
  alta: "Velocidade alta",
  media: "Velocidade média",
  baixa: "Velocidade baixa",
};

export const DISK_LABEL: Record<DiskKind, string> = { nvme: "SSD NVMe", ssd: "SSD", hdd: "HD" };

export interface ContextChoice {
  value: number;
  label: string;
}

/**
 * "Padrão do modelo" first (no limit of the Reator: the context the model was trained with,
 * read from the GGUF, so the memory estimate still holds), then 4k, 8k, 16k, 32k below it.
 */
export function contextChoices(max: number | null): ContextChoice[] {
  const fixed = ASSISTANT_CONTEXTS.filter((c) => max === null || c < max).map((c) => ({
    value: c,
    label: `${fmtNum(c)} tokens`,
  }));
  return max === null
    ? fixed
    : [{ value: max, label: `Padrão do modelo (${fmtNum(max)} tokens)` }, ...fixed];
}

/** "VRAM 4,6 GB · RAM 1,0 GB · 13 GB no disco". */
export function memoryLine(p: AssistantProfile): string {
  const parts = [`VRAM ${formatBytes(p.vramBytes)}`, `RAM ${formatBytes(p.ramBytes)}`];
  if (p.diskBytes > 0) parts.push(`${formatBytes(p.diskBytes)} lidos do disco`);
  return parts.join(" · ");
}

/** "≈ 45 tok/s estimados" (corrected by measurements when there are any). */
export function estimateLine(p: AssistantProfile): string {
  const tps = fmtNum(p.tokensPerSecond, p.tokensPerSecond >= 10 ? 0 : 1);
  return `≈ ${tps} tok/s ${p.calibrated ? "estimados (ajustados pelos seus testes)" : "estimados"}`;
}

/** What happened the last time, in words; null when it never ran here. */
export function measuredLine(p: AssistantProfile): string | null {
  const m = p.measured;
  if (!m) return null;
  if (m.outcome === "failed") return `Falhou aqui: ${m.error ?? "sem detalhe"}`;
  return m.tokensPerSecond !== null
    ? `Medido aqui: ${fmtNum(m.tokensPerSecond, 1)} tok/s`
    : "Já carregou aqui; rode o teste para medir";
}

/** The confirmation a heavy profile asks for before loading. */
export function confirmText(p: AssistantProfile, view: AssistantView): string {
  return `Entendo que este perfil vai usar ${formatBytes(p.ramBytes)} de RAM (de ${formatBytes(
    view.machine.ramFreeBytes,
  )} livres)${p.diskBytes > 0 ? " e ler parte do modelo do disco" : ""}.`;
}

/** The machine in one line: free memory, what may be used, the disk. */
export function machineLine(view: AssistantView): string {
  const m = view.machine;
  const vram =
    m.vramFreeBytes === null || m.vramTotalBytes === null
      ? "sem GPU dedicada"
      : `VRAM livre ${formatBytes(m.vramFreeBytes)} de ${formatBytes(m.vramTotalBytes)}`;
  const disk = m.disk ? ` · disco ${DISK_LABEL[m.disk]}` : "";
  return `${vram} · RAM livre ${formatBytes(m.ramFreeBytes)} de ${formatBytes(m.ramTotalBytes)}${disk}`;
}

export function budgetLine(view: AssistantView): string {
  return `Com a margem de segurança, o Assistente usa no máximo ${formatBytes(
    view.machine.vramBudgetBytes,
  )} de VRAM e ${formatBytes(view.machine.ramBudgetBytes)} de RAM.`;
}

/** "Qwen3-30B-A3B · qwen3moe · 30,5 bilhões · Q4_K_M · MoE: 8 de 128 experts por token". */
export function modelLine(view: AssistantView): string {
  const m = view.model;
  const parts = [
    m.architecture,
    `${fmtNum(m.parameters / 1e9, 1)} bi de parâmetros`,
    m.quantization ?? "—",
    `${m.layers} camadas`,
    formatBytes(m.totalBytes),
  ];
  if (m.moe) {
    parts.push(
      `MoE: ${m.moe.activeExperts ?? "?"} de ${m.moe.experts ?? "?"} experts por token (${formatBytes(
        m.expertBytes,
      )} de experts)`,
    );
  }
  return parts.join(" · ");
}

/** The profile chosen at first: the one that worked here, else the fastest. */
export function initialChoice(view: AssistantView): number {
  const last = view.lastWorking;
  if (last) {
    const i = view.profiles.findIndex(
      (p) =>
        p.profile.gpuLayers === last.gpuLayers &&
        p.profile.cpuMoeLayers === last.cpuMoeLayers &&
        p.profile.contextSize === last.contextSize &&
        p.profile.kvCache === last.kvCache,
    );
    if (i >= 0) return i;
  }
  return 0;
}

/** Where the model of an open Assistente is now, from the live snapshot. */
export function assistantStatus(
  snapshot: Snapshot,
  target: { runtimeId: string; modelId: string },
): { status: "idle" | "loading" | "loaded"; busy: boolean } {
  const r = snapshot.runtimes.find((x) => x.id === target.runtimeId);
  const m = r?.models.find((x) => x.id === target.modelId);
  if (!r || !m) return { status: "idle", busy: true };
  const c = modelControls(r, m);
  return {
    status: c.pending === "loading" ? "loading" : c.loaded ? "loaded" : "idle",
    busy: !c.canLoad && !c.loaded && c.pending !== "loading",
  };
}

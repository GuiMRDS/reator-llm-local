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
 * "Máximo do modelo" first (no limit of the Reator, ADR-0017: the context the model was trained
 * with, read from the GGUF), then, largest first, 32k, 16k, 8k, 4k below it and the largest
 * context that fits on the GPU when the maximum doesn't.
 */
export function contextChoices(
  max: number | null,
  largestFit: number | null = null,
): ContextChoice[] {
  const fixed = [...ASSISTANT_CONTEXTS]
    .reverse()
    .filter((c) => (max === null || c < max) && c !== largestFit)
    .map((c) => ({ value: c, label: `${fmtNum(c)} tokens` }));
  const fit =
    largestFit !== null && (max === null || largestFit < max)
      ? [{ value: largestFit, label: `Maior que cabe na GPU (${fmtNum(largestFit)} tokens)` }]
      : [];
  return [
    ...(max === null ? [] : [{ value: max, label: `Máximo do modelo (${fmtNum(max)} tokens)` }]),
    ...[...fit, ...fixed].sort((a, b) => b.value - a.value),
  ];
}

/**
 * Plain "Carregar" loads right away with the user's own last choice, or at the model's maximum
 * context when the whole model fits on the GPU there; otherwise the Assistente opens (ADR-0017).
 */
export function loadsWithoutAssistant(view: AssistantView): boolean {
  return view.lastChosen !== null || view.profiles.some((p) => p.kind === "gpu");
}

/** Why the Assistente opened on a context that doesn't fit, and what does; null when it fits. */
export function fitLine(view: AssistantView): string | null {
  if (view.largestFit === null) return null;
  const at = fmtNum(view.contextSize);
  return `Com ${at} tokens de contexto o modelo não cabe inteiro na GPU: o cache do contexto ocupa ${formatBytes(
    view.model.kvBytes,
  )}. O maior contexto que cabe é ${fmtNum(view.largestFit)} tokens${
    view.profiles.length === 0
      ? ""
      : view.machine.unified
        ? "; ou escolha abaixo o perfil que lê parte do modelo do disco"
        : "; ou escolha abaixo um perfil que usa a RAM"
  }.`;
}

/**
 * "VRAM 4,6 GB · RAM 1,0 GB · 13 GB lidos do disco"; "Memória unificada 5,6 GB" where CPU and
 * GPU share one memory (ADR-0020).
 */
export function memoryLine(p: AssistantProfile, unified = false): string {
  const parts = unified
    ? [`Memória unificada ${formatBytes(p.vramBytes + p.ramBytes)}`]
    : [`VRAM ${formatBytes(p.vramBytes)}`, `RAM ${formatBytes(p.ramBytes)}`];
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
  return `Entendo que este perfil vai usar ${formatBytes(p.ramBytes)} de ${
    view.machine.unified ? "memória" : "RAM"
  } (de ${formatBytes(
    view.machine.ramFreeBytes,
  )} livres)${p.diskBytes > 0 ? " e ler parte do modelo do disco" : ""}.`;
}

/** The machine in one line: free memory, what may be used, the disk. */
export function machineLine(view: AssistantView): string {
  const m = view.machine;
  const disk = m.disk ? ` · disco ${DISK_LABEL[m.disk]}` : "";
  if (m.unified) {
    const limit =
      m.vramTotalBytes === null ? "" : ` · a GPU usa até ${formatBytes(m.vramTotalBytes)}`;
    return `Memória unificada livre ${formatBytes(m.ramFreeBytes)} de ${formatBytes(m.ramTotalBytes)}${limit}${disk}`;
  }
  const vram =
    m.vramFreeBytes === null || m.vramTotalBytes === null
      ? "sem GPU dedicada"
      : `VRAM livre ${formatBytes(m.vramFreeBytes)} de ${formatBytes(m.vramTotalBytes)}`;
  return `${vram} · RAM livre ${formatBytes(m.ramFreeBytes)} de ${formatBytes(m.ramTotalBytes)}${disk}`;
}

export function budgetLine(view: AssistantView): string {
  if (view.machine.unified)
    return `Com a margem de segurança, o Assistente usa no máximo ${formatBytes(
      view.machine.ramBudgetBytes,
    )}: a CPU e a GPU dividem a mesma memória.`;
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

/** The profile chosen at first: the user's last choice, else the one that worked here, else the fastest. */
export function initialChoice(view: AssistantView): number {
  const last = view.lastChosen ?? view.lastWorking;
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

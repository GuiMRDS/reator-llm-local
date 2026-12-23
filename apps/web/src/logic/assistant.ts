import {
  tr,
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
  get alta() {
    return tr("Velocidade alta", "High speed");
  },
  get media() {
    return tr("Velocidade média", "Medium speed");
  },
  get baixa() {
    return tr("Velocidade baixa", "Low speed");
  },
};

export const DISK_LABEL: Record<DiskKind, string> = {
  get nvme() {
    return tr("SSD NVMe", "NVMe SSD");
  },
  ssd: "SSD",
  get hdd() {
    return tr("HD", "HDD");
  },
};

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
      ? [
          {
            value: largestFit,
            label: tr(
              `Maior que cabe na GPU (${fmtNum(largestFit)} tokens)`,
              `Largest that fits on the GPU (${fmtNum(largestFit)} tokens)`,
            ),
          },
        ]
      : [];
  return [
    ...(max === null
      ? []
      : [
          {
            value: max,
            label: tr(
              `Máximo do modelo (${fmtNum(max)} tokens)`,
              `The model's maximum (${fmtNum(max)} tokens)`,
            ),
          },
        ]),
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
  return tr(
    `Com ${at} tokens de contexto o modelo não cabe inteiro na GPU: o cache do contexto ocupa ${formatBytes(
      view.model.kvBytes,
    )}. O maior contexto que cabe é ${fmtNum(view.largestFit)} tokens${
      view.profiles.length === 0
        ? ""
        : view.machine.unified
          ? "; ou escolha abaixo o perfil que lê parte do modelo do disco"
          : "; ou escolha abaixo um perfil que usa a RAM"
    }.`,
    `With ${at} tokens of context the model doesn't fit entirely on the GPU: the context's cache takes ${formatBytes(view.model.kvBytes)}. The largest context that fits is ${fmtNum(view.largestFit)} tokens${view.profiles.length === 0 ? "" : view.machine.unified ? "; or choose below the profile that reads part of the model from disk" : "; or choose below a profile that uses RAM"}.`,
  );
}

/**
 * "VRAM 4,6 GB · RAM 1,0 GB · 13 GB lidos do disco"; "Memória unificada 5,6 GB" where CPU and
 * GPU share one memory (ADR-0020).
 */
export function memoryLine(p: AssistantProfile, unified = false): string {
  const parts = unified
    ? [
        tr(
          `Memória unificada ${formatBytes(p.vramBytes + p.ramBytes)}`,
          `Unified memory ${formatBytes(p.vramBytes + p.ramBytes)}`,
        ),
      ]
    : [`VRAM ${formatBytes(p.vramBytes)}`, `RAM ${formatBytes(p.ramBytes)}`];
  if (p.diskBytes > 0)
    parts.push(
      tr(
        `${formatBytes(p.diskBytes)} lidos do disco`,
        `${formatBytes(p.diskBytes)} read from disk`,
      ),
    );
  return parts.join(" · ");
}

/** "≈ 45 tok/s estimados" (corrected by measurements when there are any). */
export function estimateLine(p: AssistantProfile): string {
  const tps = fmtNum(p.tokensPerSecond, p.tokensPerSecond >= 10 ? 0 : 1);
  return tr(
    `≈ ${tps} tok/s ${p.calibrated ? "estimados (ajustados pelos seus testes)" : "estimados"}`,
    `≈ ${tps} tok/s ${p.calibrated ? "estimated (adjusted by your tests)" : "estimated"}`,
  );
}

/** What happened the last time, in words; null when it never ran here. */
export function measuredLine(p: AssistantProfile): string | null {
  const m = p.measured;
  if (!m) return null;
  if (m.outcome === "failed")
    return tr(
      `Falhou aqui: ${m.error ?? "sem detalhe"}`,
      `Failed here: ${m.error ?? "no details"}`,
    );
  return m.tokensPerSecond !== null
    ? tr(
        `Medido aqui: ${fmtNum(m.tokensPerSecond, 1)} tok/s`,
        `Measured here: ${fmtNum(m.tokensPerSecond, 1)} tok/s`,
      )
    : tr(
        "Já carregou aqui; rode o teste para medir",
        "Has loaded here; run the test to measure it",
      );
}

/** The confirmation a heavy profile asks for before loading. */
export function confirmText(p: AssistantProfile, view: AssistantView): string {
  return tr(
    `Entendo que este perfil vai usar ${formatBytes(p.ramBytes)} de ${
      view.machine.unified ? "memória" : "RAM"
    } (de ${formatBytes(
      view.machine.ramFreeBytes,
    )} livres)${p.diskBytes > 0 ? " e ler parte do modelo do disco" : ""}.`,
    `I understand that this profile will use ${formatBytes(p.ramBytes)} of ${view.machine.unified ? "memory" : "RAM"} (of ${formatBytes(view.machine.ramFreeBytes)} free)${p.diskBytes > 0 ? " and read part of the model from disk" : ""}.`,
  );
}

/** The machine in one line: free memory, what may be used, the disk. */
export function machineLine(view: AssistantView): string {
  const m = view.machine;
  const disk = m.disk ? tr(` · disco ${DISK_LABEL[m.disk]}`, ` · disk ${DISK_LABEL[m.disk]}`) : "";
  if (m.unified) {
    const limit =
      m.vramTotalBytes === null
        ? ""
        : tr(
            ` · a GPU usa até ${formatBytes(m.vramTotalBytes)}`,
            ` · the GPU uses up to ${formatBytes(m.vramTotalBytes)}`,
          );
    return tr(
      `Memória unificada livre ${formatBytes(m.ramFreeBytes)} de ${formatBytes(m.ramTotalBytes)}${limit}${disk}`,
      `Free unified memory ${formatBytes(m.ramFreeBytes)} of ${formatBytes(m.ramTotalBytes)}${limit}${disk}`,
    );
  }
  const vram =
    m.vramFreeBytes === null || m.vramTotalBytes === null
      ? tr("sem GPU dedicada", "no dedicated GPU")
      : tr(
          `VRAM livre ${formatBytes(m.vramFreeBytes)} de ${formatBytes(m.vramTotalBytes)}`,
          `Free VRAM ${formatBytes(m.vramFreeBytes)} of ${formatBytes(m.vramTotalBytes)}`,
        );
  return tr(
    `${vram} · RAM livre ${formatBytes(m.ramFreeBytes)} de ${formatBytes(m.ramTotalBytes)}${disk}`,
    `${vram} · Free RAM ${formatBytes(m.ramFreeBytes)} of ${formatBytes(m.ramTotalBytes)}${disk}`,
  );
}

export function budgetLine(view: AssistantView): string {
  if (view.machine.unified)
    return tr(
      `Com a margem de segurança, o Assistente usa no máximo ${formatBytes(
        view.machine.ramBudgetBytes,
      )}: a CPU e a GPU dividem a mesma memória.`,
      `With the safety margin, the assistant uses at most ${formatBytes(view.machine.ramBudgetBytes)}: the CPU and the GPU share the same memory.`,
    );
  return tr(
    `Com a margem de segurança, o Assistente usa no máximo ${formatBytes(
      view.machine.vramBudgetBytes,
    )} de VRAM e ${formatBytes(view.machine.ramBudgetBytes)} de RAM.`,
    `With the safety margin, the assistant uses at most ${formatBytes(view.machine.vramBudgetBytes)} of VRAM and ${formatBytes(view.machine.ramBudgetBytes)} of RAM.`,
  );
}

/** "Qwen3-30B-A3B · qwen3moe · 30,5 bilhões · Q4_K_M · MoE: 8 de 128 experts por token". */
export function modelLine(view: AssistantView): string {
  const m = view.model;
  const parts = [
    m.architecture,
    tr(
      `${fmtNum(m.parameters / 1e9, 1)} bi de parâmetros`,
      `${fmtNum(m.parameters / 1e9, 1)}B parameters`,
    ),
    m.quantization ?? "—",
    tr(`${m.layers} camadas`, `${m.layers} layers`),
    formatBytes(m.totalBytes),
  ];
  if (m.moe) {
    parts.push(
      tr(
        `MoE: ${m.moe.activeExperts ?? "?"} de ${m.moe.experts ?? "?"} experts por token (${formatBytes(
          m.expertBytes,
        )} de experts)`,
        `MoE: ${m.moe.activeExperts ?? "?"} of ${m.moe.experts ?? "?"} experts per token (${formatBytes(m.expertBytes)} of experts)`,
      ),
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

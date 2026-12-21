import {
  CONTEXT_LIMITS,
  LoadCheckRuntime,
  type Action,
  type LoadCheck,
  type RuntimeView,
  type SettingsPatch,
} from "@reator-llm-local/shared";
import { fmtNum, formatBytes } from "./present.ts";

/** Words for the context limit of Ollama and LM Studio (ADR-0017). Pure: unit-tested. */

export interface LimitChoice {
  /** null = no limit: each model its own maximum. */
  value: number | null;
  label: string;
}

export const LIMIT_CHOICES: LimitChoice[] = [
  { value: null, label: "Máximo do modelo (padrão)" },
  ...CONTEXT_LIMITS.map((c) => ({ value: c, label: `Até ${fmtNum(c)} tokens` })),
];

/** When the choice takes effect, for this Runtime as it is now. */
export function limitNote(r: RuntimeView): string {
  if (r.id === "lmstudio") {
    return "Vale para os próximos modelos carregados pelo Reator. Um modelo já na memória continua com o contexto que tem.";
  }
  const base =
    "Vale quando o Reator liga o Ollama (OLLAMA_CONTEXT_LENGTH). Sem limite, cada modelo usa o contexto máximo dele; um contexto grande ocupa mais memória e pode deixar parte do modelo na CPU.";
  if (r.state === "running" && r.externallyStarted) {
    return `${base} Este Ollama já estava ligado quando o Reator abriu e segue a configuração com que foi ligado: desligue e ligue pelo Reator para aplicar.`;
  }
  if (r.state === "running" || r.state === "starting") {
    return `${base} Desligue e ligue o Ollama para aplicar.`;
  }
  return base;
}

/** "Máximo do modelo" or "até 8.192 tokens", for the Runtime card. */
export function limitLabel(limit: number | null): string {
  return limit === null ? "Contexto: máximo do modelo" : `Contexto: até ${fmtNum(limit)} tokens`;
}

/** The Runtimes whose loads are checked against the free memory first (ADR-0017). */
export const isLoadChecked = (id: string): id is LoadCheckRuntime =>
  LoadCheckRuntime.safeParse(id).success;

/**
 * "Limitar a N tokens" (ADR-0017): the limit is saved in Configurar for the Runtime, then the
 * model loads. Ollama reads it only when it starts, so it is switched off and on first; LM Studio
 * takes it on the load itself (`lms load --context-length`).
 */
export function limitSteps(
  runtimeId: LoadCheckRuntime,
  limit: number,
  modelId: string,
): { settings: SettingsPatch; actions: Action[] } {
  const load: Action = { kind: "load", runtimeId, modelId };
  return runtimeId === "ollama"
    ? {
        settings: { context: { ollama: limit } },
        actions: [{ kind: "stop", runtimeId }, { kind: "start", runtimeId }, load],
      }
    : { settings: { context: { lmstudio: limit } }, actions: [load] };
}

/** What "Limitar" does to this Runtime, said before the click. */
export function limitHint(runtimeId: LoadCheckRuntime, limit: number): string {
  return runtimeId === "ollama"
    ? `Com ${fmtNum(limit)} tokens ele cabe. Reiniciar desliga o Ollama e tira da memória os modelos dele que estiverem carregados; o limite fica em Configurar.`
    : `Com ${fmtNum(limit)} tokens ele cabe. Nada é desligado: o LM Studio carrega o modelo com esse limite, que fica em Configurar para as próximas cargas.`;
}

/** The button that limits and loads. */
export function limitButton(runtimeId: LoadCheckRuntime, limit: number): string {
  return runtimeId === "ollama"
    ? `Limitar a ${fmtNum(limit)} tokens e reiniciar o Ollama`
    : `Limitar a ${fmtNum(limit)} tokens e carregar`;
}

/** Why a load at full context asks first (ADR-0017). */
export function loadRiskText(check: LoadCheck, modelId: string): string {
  return `Com ${fmtNum(check.contextLength)} tokens de contexto, ${modelId} deve ocupar cerca de ${formatBytes(
    check.needBytes,
  )}; há ${formatBytes(check.freeBytes)} livres (${
    check.unified ? "memória unificada" : "VRAM + RAM"
  }, já descontada a margem). Carregar assim pode deixar o computador lento, usando a memória virtual.`;
}

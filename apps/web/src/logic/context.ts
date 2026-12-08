import { CONTEXT_LIMITS, type OllamaLoadCheck, type RuntimeView } from "@reator-llm-local/shared";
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

/** Why an Ollama load at full context asks first (ADR-0017). */
export function loadRiskText(check: OllamaLoadCheck, modelId: string): string {
  return `Com ${fmtNum(check.contextLength)} tokens de contexto, ${modelId} deve ocupar cerca de ${formatBytes(
    check.needBytes,
  )}; há ${formatBytes(check.freeBytes)} livres (VRAM + RAM, já descontada a margem). Carregar assim pode deixar o computador lento, usando a memória virtual.`;
}

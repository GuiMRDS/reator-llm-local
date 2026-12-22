import { CONTEXT_LIMITS, type LoadCheck } from "@reator-llm-local/shared";
import { budgets, COMPUTE_BYTES, type Machine } from "./plan.ts";

/** The cost of a load at a context, as the Runtime will run it (ADR-0017). */
export interface ContextCost {
  contextLength: number;
  weightsBytes: number;
  /** KV cache at `contextLength`; it grows in proportion to the context. */
  kvBytes: number;
}

/**
 * Whether a load fits the free VRAM + RAM (less the Assistente's margins), and, when it doesn't,
 * the largest limit of "Configurar" that would. A Runtime that spills to the CPU still runs, so
 * the budget is both memories together; beyond it the machine starts paging.
 */
export function loadCheck(c: ContextCost, m: Machine): LoadCheck {
  const freeBytes = budgets(m).total;
  const need = (ctx: number) =>
    c.weightsBytes + (c.kvBytes * ctx) / c.contextLength + COMPUTE_BYTES;
  const needBytes = need(c.contextLength);
  const fits = needBytes <= freeBytes;
  const suggestedLimit = fits
    ? null
    : (CONTEXT_LIMITS.find((l) => l < c.contextLength && need(l) <= freeBytes) ?? null);
  return {
    contextLength: c.contextLength,
    needBytes,
    freeBytes,
    fits,
    suggestedLimit,
    ...(m.unified && { unified: true }),
  };
}

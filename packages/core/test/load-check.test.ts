// Before an Ollama load at full context (ADR-0017): does it fit the free memory, and what limit would.
import { describe, expect, it } from "vitest";
import { loadCheck } from "../src/assistant/load-check.ts";
import type { Machine } from "../src/assistant/plan.ts";

const GB = 2 ** 30;
/** Budgets: VRAM 7.5 − (0.5 + 5 % of 8) = 6.6 GB; RAM 10 − 2 = 8 GB; 14.6 GB in all. */
const machine: Machine = {
  gpuName: "GPU",
  vramFreeBytes: 7.5 * GB,
  vramTotalBytes: 8 * GB,
  ramFreeBytes: 10 * GB,
  ramTotalBytes: 16 * GB,
  disk: "nvme",
};
/** 5 GB of weights; 16 GB of cache at 131.072 tokens (128 KB per token). */
const est = { contextLength: 131072, maxContext: 131072, weightsBytes: 5 * GB, kvBytes: 16 * GB };

describe("loadCheck", () => {
  it("too big at the model's maximum: says what it needs and the largest limit that fits", () => {
    // Needs 5 + 16 + 0.5 (compute) = 21.5 GB. At 32.768 tokens: 5 + 4 + 0.5 = 9.5 GB, fits.
    expect(loadCheck(est, machine)).toEqual({
      contextLength: 131072,
      needBytes: 21.5 * GB,
      freeBytes: 14.6 * GB,
      fits: false,
      suggestedLimit: 32768,
    });
  });

  it("fits: nothing to ask", () => {
    expect(loadCheck({ ...est, kvBytes: 4 * GB }, machine)).toMatchObject({
      fits: true,
      suggestedLimit: null,
    });
  });

  it("no limit is offered when not even 4.096 tokens fit", () => {
    expect(loadCheck({ ...est, weightsBytes: 15 * GB }, machine)).toMatchObject({
      fits: false,
      suggestedLimit: null,
    });
  });

  it("unified memory: the pool counts once, not VRAM + RAM (ADR-0020)", () => {
    // RAM 10 − 2 = 8 GB; the GPU could take 7.5: 7.5 GB, never 15.5.
    expect(loadCheck(est, { ...machine, unified: true })).toMatchObject({
      freeBytes: 7.5 * GB,
      fits: false,
      suggestedLimit: 16384,
      unified: true,
    });
  });

  it("without a GPU only the RAM counts", () => {
    const cpu = { ...machine, vramFreeBytes: null, vramTotalBytes: null };
    // 8 GB of RAM: at 16.384 tokens 5 + 2 + 0.5 = 7.5 GB fits; at 32.768, 9.5 doesn't.
    expect(loadCheck(est, cpu)).toMatchObject({ freeBytes: 8 * GB, suggestedLimit: 16384 });
  });
});

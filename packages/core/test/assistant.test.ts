import { describe, expect, it } from "vitest";
import type { ExecutionProfile } from "@reator-llm-local/shared";
import {
  buildAssistantView,
  budgets,
  createMemoryProfileStore,
  createProfileLog,
  kvBytes,
  plan,
  SLOW_WARNING,
  speedClass,
  type Machine,
} from "../src/assistant/index.ts";
import type { GgufSummary } from "../src/gguf/summary.ts";

const GB = 1024 ** 3;

/** A model described by bytes per layer (what the GGUF reader returns). */
function model(o: {
  layers: number;
  attn: number;
  experts?: number;
  dense?: number;
  embeddings: number;
  output: number;
  heads: number;
  kvHeads: number;
  headDim?: number;
  moe?: { experts: number; active: number };
  ctx?: number;
}): GgufSummary {
  const layer = {
    attention: o.attn * GB,
    experts: (o.experts ?? 0) * GB,
    denseFfn: (o.dense ?? 0) * GB,
    other: 0,
  };
  const layerBytes = Array.from({ length: o.layers }, () => ({ ...layer }));
  const sum = (k: keyof typeof layer) => layer[k] * o.layers;
  const embeddings = o.embeddings * GB;
  const output = o.output * GB;
  const total = sum("attention") + sum("experts") + sum("denseFfn") + embeddings + output;
  const headDim = o.headDim ?? 128;
  return {
    files: ["m.gguf"],
    architecture: o.moe ? "qwen3moe" : "qwen3",
    name: null,
    parameters: 0,
    layers: o.layers,
    contextLength: o.ctx ?? 40960,
    embeddingLength: o.heads * headDim,
    attention: {
      heads: o.heads,
      kvHeadsPerLayer: [o.kvHeads],
      keyLength: headDim,
      valueLength: headDim,
      slidingWindow: null,
    },
    moe: o.moe
      ? { experts: o.moe.experts, activeExperts: o.moe.active, sharedExperts: null }
      : null,
    embedding: false,
    quantization: "Q4_K_M",
    bytes: {
      attention: sum("attention"),
      experts: sum("experts"),
      denseFfn: sum("denseFfn"),
      other: 0,
      embeddings,
      output,
      total,
    },
    layerBytes,
  };
}

/** Shaped like Qwen3-8B Q4_K_M: 36 layers, ~5 GB. */
const dense8b = model({
  layers: 36,
  attn: 0.024,
  dense: 0.1,
  embeddings: 0.3,
  output: 0.3,
  heads: 32,
  kvHeads: 8,
});
/** Shaped like Qwen3-30B-A3B Q4_K_M: 48 layers, 17.5 GB of experts, 8 of 128 active. */
const moe30b = model({
  layers: 48,
  attn: 0.011,
  experts: 0.365,
  dense: 0.001,
  embeddings: 0.18,
  output: 0.26,
  heads: 32,
  kvHeads: 4,
  moe: { experts: 128, active: 8 },
});

const machine = (vramFreeGb: number | null, ramFreeGb: number, vramTotalGb = 8): Machine => ({
  gpuName: vramFreeGb === null ? null : "AMD Radeon RX 7600",
  vramFreeBytes: vramFreeGb === null ? null : vramFreeGb * GB,
  vramTotalBytes: vramFreeGb === null ? null : vramTotalGb * GB,
  ramFreeBytes: ramFreeGb * GB,
  ramTotalBytes: 32 * GB,
  disk: "nvme",
});

const opts = { contextSize: 8192, kvCache: "f16" } as const;

/** No profile may take more than the free memory minus the margin. */
function withinBudget(p: ReturnType<typeof plan>) {
  for (const x of p.profiles) {
    expect(x.vramBytes).toBeLessThanOrEqual(p.vramBudgetBytes);
    expect(x.ramBytes).toBeLessThanOrEqual(p.ramBudgetBytes);
  }
}

describe("Assistente de memória: plan", () => {
  it("keeps the margins: VRAM free − (0.5 GB + 5 %), RAM free − 2 GB", () => {
    const b = budgets(machine(7.5, 10));
    expect(b.vram / GB).toBeCloseTo(7.5 - 0.5 - 0.4);
    expect(b.ram / GB).toBeCloseTo(8);
    expect(budgets(machine(null, 1)).vram).toBe(0);
    expect(budgets(machine(null, 1)).ram).toBe(0);
  });

  it("everything fits: only Tudo na GPU, fast", () => {
    const p = plan(dense8b, machine(7.5, 10), opts);
    expect(p.verdict).toBeNull();
    expect(p.profiles.map((x) => x.kind)).toEqual(["gpu"]);
    expect(p.profiles[0]!.profile).toEqual({ ...opts, gpuLayers: "all", cpuMoeLayers: 0 });
    expect(p.profiles[0]!.speed).toBe("alta");
    withinBudget(p);
  });

  it("MoE that only fits with experts in RAM: the fewest layers of experts leave the GPU", () => {
    const m = machine(7.5, 28);
    const p = plan(moe30b, m, opts);
    const kinds = p.profiles.map((x) => x.kind);
    expect(kinds).not.toContain("gpu");
    expect(kinds[0]).toBe("experts_ram");
    const e = p.profiles[0]!;
    expect(e.profile.gpuLayers).toBe("all");
    const n = e.profile.cpuMoeLayers;
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThanOrEqual(48);
    // One layer fewer would not fit in VRAM.
    expect(e.vramBytes + 0.365 * GB).toBeGreaterThan(p.vramBudgetBytes);
    expect(e.placement).toMatch(/experts de \d+ de 48 camadas na RAM/);
    withinBudget(p);
  });

  it("dense model on a small card: only Parcial, with the most layers that fit", () => {
    const p = plan(dense8b, machine(3.8, 14, 4), opts);
    expect(p.profiles.map((x) => x.kind)).toEqual(["partial"]);
    const k = p.profiles[0]!.profile.gpuLayers;
    expect(typeof k).toBe("number");
    expect(k).toBeGreaterThan(0);
    expect(k).toBeLessThan(36);
    expect(p.profiles[0]!.placement).toBe(`${k as number} de 36 camadas na GPU; o resto na RAM.`);
    withinBudget(p);
  });

  it("MoE larger than the RAM: only Experts no disco, marked very slow and confirmed", () => {
    const p = plan(moe30b, machine(7.5, 10), opts);
    expect(p.profiles.map((x) => x.kind)).toEqual(["experts_disk"]);
    const d = p.profiles[0]!;
    expect(d.warnings).toContain(SLOW_WARNING);
    expect(d.needsConfirm).toBe(true);
    expect(d.diskBytes).toBeGreaterThan(0);
    expect(d.speed).not.toBe("alta");
    withinBudget(p);
  });

  it("nothing fits: no profile, and says why", () => {
    const p = plan(moe30b, machine(null, 2.5), opts);
    expect(p.profiles).toEqual([]);
    expect(p.verdict).toMatch(/^Não cabe nesta máquina/);
    expect(plan(moe30b, machine(7.5, 3), opts).verdict).toMatch(
      /Com 3,7 GB de RAM livre ele rodaria com os experts no disco/,
    );
    expect(plan(dense8b, machine(1, 2.2), opts).verdict).toMatch(/quantização menor/);
  });

  it("the q8_0 cache takes about half of f16", () => {
    const f16 = kvBytes(dense8b, 8192, "f16");
    const q8 = kvBytes(dense8b, 8192, "q8_0");
    // 36 layers × 8 heads × (128 + 128) × 8192 tokens × 2 bytes.
    expect(f16).toBe(36 * 8 * 256 * 8192 * 2);
    expect(q8 / f16).toBeCloseTo(34 / 64);
  });

  it("asks for confirmation above half of the free RAM", () => {
    const p = plan(dense8b, machine(3.8, 14, 4), opts);
    const ram = p.profiles[0]!.ramBytes;
    expect(p.profiles[0]!.needsConfirm).toBe(ram > 7 * GB);
    const tight = plan(dense8b, machine(2, 9, 4), opts);
    expect(tight.profiles[0]?.needsConfirm).toBe(true);
  });

  it("orders profiles fastest first and corrects speed by what was measured", () => {
    const p = plan(moe30b, machine(7.5, 28), opts);
    const tps = p.profiles.map((x) => x.tokensPerSecond);
    expect([...tps].sort((a, b) => b - a)).toEqual(tps);
    const slower = plan(moe30b, machine(7.5, 28), { ...opts, speedFactor: 0.5 });
    expect(slower.profiles[0]!.tokensPerSecond).toBeCloseTo(tps[0]! / 2, 0);
  });

  it("speed classes: alta ≥ 15, média 4–15, baixa < 4 tok/s", () => {
    expect([speedClass(15), speedClass(14.9), speedClass(4), speedClass(3.9)]).toEqual([
      "alta",
      "media",
      "media",
      "baixa",
    ]);
  });
});

describe("Assistente de memória: profile log", () => {
  const p: ExecutionProfile = {
    gpuLayers: "all",
    cpuMoeLayers: 30,
    contextSize: 8192,
    kvCache: "f16",
  };

  it("keeps what each profile did per model file and machine, and survives a restart", async () => {
    const store = createMemoryProfileStore();
    const log = createProfileLog(store);
    await log.start();
    await log.recordLoad("a|1|2", "gpu|8|32", p, { ok: true, estimatedTps: 20 });
    await log.recordSpeed("a|1|2", "gpu|8|32", p, 10);
    await log.recordLoad(
      "a|1|2",
      "gpu|8|32",
      { ...p, cpuMoeLayers: 10 },
      { ok: false, error: "Sem memória" },
    );

    const again = createProfileLog(store);
    await again.start();
    expect(again.measured("a|1|2", "gpu|8|32", p)).toMatchObject({
      outcome: "ok",
      tokensPerSecond: 10,
    });
    expect(again.measured("a|1|2", "gpu|8|32", { ...p, cpuMoeLayers: 10 })).toMatchObject({
      outcome: "failed",
      error: "Sem memória",
    });
    expect(again.measured("a|1|2", "other|8|32", p)).toBeNull();
    expect(again.lastWorking("a|1|2", "gpu|8|32")).toEqual(p);
    // Measured 10 where 20 was estimated: later estimates on this machine are halved.
    expect(again.speedFactor("gpu|8|32")).toBe(0.5);
    expect(again.speedFactor("other|8|32")).toBeNull();
  });

  it("an unreadable file starts empty", async () => {
    const log = createProfileLog(createMemoryProfileStore({ nope: true }));
    await log.start();
    expect(log.lastWorking("a", "b")).toBeNull();
  });
});

describe("Assistente de memória: view", () => {
  it("clamps the context to the model's, adds commands and what was measured", async () => {
    const log = createProfileLog(createMemoryProfileStore());
    await log.start();
    const small = { ...dense8b, contextLength: 4096 };
    const first = await buildAssistantView({
      modelId: "gguf/m.gguf",
      summary: small,
      machine: machine(7.5, 10),
      contextSize: 32768,
      kvCache: "q8_0",
      fileKey: "f",
      machineKey: "m",
      log,
      command: (x) => Promise.resolve(`llama-server -c ${x.contextSize}`),
    });
    expect(first.contextSize).toBe(4096);
    expect(first.profiles[0]).toMatchObject({
      kind: "gpu",
      command: "llama-server -c 4096",
      measured: null,
      calibrated: false,
    });
    await log.recordLoad("f", "m", first.profiles[0]!.profile, { ok: true, estimatedTps: 40 });
    await log.recordSpeed("f", "m", first.profiles[0]!.profile, 30);
    const again = await buildAssistantView({
      modelId: "gguf/m.gguf",
      summary: small,
      machine: machine(7.5, 10),
      contextSize: 32768,
      kvCache: "q8_0",
      fileKey: "f",
      machineKey: "m",
      log,
      command: () => Promise.resolve("x"),
    });
    expect(again.profiles[0]!.measured).toMatchObject({ outcome: "ok", tokensPerSecond: 30 });
    expect(again.profiles[0]!.calibrated).toBe(true);
    expect(again.lastWorking).toEqual(first.profiles[0]!.profile);
  });
});

describe("disk type (no benchmark)", () => {
  it("reads Windows' bus and media type", async () => {
    const { diskKindFrom } = await import("../src/metrics.ts");
    expect(diskKindFrom("NVMe", "SSD")).toBe("nvme");
    expect(diskKindFrom("SATA", "SSD")).toBe("ssd");
    expect(diskKindFrom("SATA", "HDD")).toBe("hdd");
    expect(diskKindFrom("USB", "Unspecified")).toBeNull();
  });
});

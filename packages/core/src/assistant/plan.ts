import type {
  DiskKind,
  ExecutionProfile,
  KvCacheType,
  ProfileKind,
  SpeedClass,
} from "@reator-llm-local/shared";
import type { GgufSummary } from "../gguf/summary.ts";
import { formatNumber, tr } from "@reator-llm-local/shared";

/**
 * The Assistente de memória's estimate (ADR-0015): pure numbers from a GGUF summary and the
 * machine's free memory. No I/O, so every scenario is a unit test.
 */

const GB = 1024 ** 3;

/** What the machine has free now (from the Daemon's metrics). */
export interface Machine {
  gpuName: string | null;
  vramFreeBytes: number | null;
  vramTotalBytes: number | null;
  ramFreeBytes: number;
  ramTotalBytes: number;
  disk: DiskKind | null;
  /**
   * CPU and GPU share the RAM (Apple Silicon, ADR-0020): the VRAM figures are the part of the
   * RAM the GPU may take, and a model's bytes are spent once.
   */
  unified?: boolean;
}

export interface PlanOptions {
  contextSize: number;
  kvCache: KvCacheType;
  /**
   * Measured / estimated tokens/s of this machine's earlier tests: corrects the speed model.
   * 1 (or absent) = no correction.
   */
  speedFactor?: number;
}

export interface PlannedProfile {
  kind: ProfileKind;
  title: string;
  placement: string;
  profile: ExecutionProfile;
  vramBytes: number;
  ramBytes: number;
  diskBytes: number;
  tokensPerSecond: number;
  speed: SpeedClass;
  warnings: string[];
  needsConfirm: boolean;
}

export interface Plan {
  vramBudgetBytes: number;
  ramBudgetBytes: number;
  kvBytes: number;
  profiles: PlannedProfile[];
  verdict: string | null;
}

/** Margins (decided in the plan): VRAM keeps 0.5 GB + 5 % of the card, RAM keeps 2 GB. */
export const VRAM_MARGIN_BYTES = 0.5 * GB;
export const VRAM_MARGIN_SHARE = 0.05;
export const RAM_MARGIN_BYTES = 2 * GB;
/** A profile taking more than this share of the free RAM asks for confirmation. */
export const CONFIRM_RAM_SHARE = 0.5;

/** Approximate bandwidth of each place, bytes/s (what a token has to read). */
export const BANDWIDTH = {
  vram: 250e9,
  ram: 40e9,
  disk: { nvme: 2e9, ssd: 0.5e9, hdd: 0.1e9 } satisfies Record<DiskKind, number>,
};

/** Published memory bandwidth of each Apple chip, GB/s; where a chip has two, the lower one. */
const APPLE_GBPS: Record<string, number> = {
  M1: 68,
  "M1 Pro": 200,
  "M1 Max": 400,
  "M1 Ultra": 800,
  M2: 100,
  "M2 Pro": 200,
  "M2 Max": 400,
  "M2 Ultra": 800,
  M3: 100,
  "M3 Pro": 150,
  "M3 Max": 300,
  "M3 Ultra": 800,
  M4: 120,
  "M4 Pro": 273,
  "M4 Max": 410,
};
const UNKNOWN_APPLE_GBPS = 100;

/** Unified memory bandwidth in bytes/s, by the GPU's name; 100 GB/s for a chip not listed. */
export function unifiedBandwidth(gpuName: string | null): number {
  const chip = /\bM\d+(?: (?:Pro|Max|Ultra))?\b/.exec(gpuName ?? "")?.[0];
  return ((chip && APPLE_GBPS[chip]) || UNKNOWN_APPLE_GBPS) * 1e9;
}

/** Fixed cost of each token besides reading weights (kernel launches, sampling). */
const PER_TOKEN_OVERHEAD_S = 0.0025;

/** Speed classes in tokens/s. */
export function speedClass(tps: number): SpeedClass {
  return tps >= 15 ? "alta" : tps >= 4 ? "media" : "baixa";
}

/** Process overhead outside the weights: runtime, host buffers, the CPU compute buffer. */
const RAM_OVERHEAD = 0.5 * GB;
/** The least RAM the disk profile needs for what it keeps resident besides the experts. */
const DISK_MIN_RAM = 1 * GB;

export const slowWarning = () =>
  tr("Muito lento: pode levar segundos por palavra.", "Very slow: it can take seconds per word.");

/**
 * What a load may take. `total` is what both places hold together: their sum, except on
 * unified memory, where both are the same bytes: the smaller of the free RAM less its margin and
 * what the GPU may still take.
 */
export function budgets(m: Machine): { vram: number; ram: number; total: number } {
  const ram = Math.max(0, m.ramFreeBytes - RAM_MARGIN_BYTES);
  if (m.unified) {
    const pool = Math.max(0, Math.min(ram, m.vramFreeBytes ?? Infinity));
    return { vram: pool, ram: pool, total: pool };
  }
  const vram =
    m.vramFreeBytes === null || m.vramTotalBytes === null
      ? 0
      : Math.max(0, m.vramFreeBytes - (VRAM_MARGIN_BYTES + VRAM_MARGIN_SHARE * m.vramTotalBytes));
  return { vram, ram, total: vram + ram };
}

/** KV cache bytes of one layer for `ctx` tokens. */
function kvLayerBytes(s: GgufSummary, layer: number, ctx: number, kv: KvCacheType): number {
  const per = s.attention.kvHeadsPerLayer;
  const heads = per.length === s.layers ? (per[layer] ?? 0) : (per[0] ?? 0);
  const headDim =
    s.attention.heads && s.embeddingLength ? s.embeddingLength / s.attention.heads : 0;
  const k = s.attention.keyLength ?? headDim;
  const v = s.attention.valueLength ?? headDim;
  // q8_0 stores 32 values in 34 bytes.
  const bytesPerValue = kv === "q8_0" ? 34 / 32 : 2;
  return ctx * heads * (k + v) * bytesPerValue;
}

export function kvBytes(s: GgufSummary, ctx: number, kv: KvCacheType, from = 0, to = s.layers) {
  let sum = 0;
  for (let l = from; l < to; l++) sum += kvLayerBytes(s, l, ctx, kv);
  return sum;
}

/**
 * The GPU's compute buffer (logits, scratch). llama-server turns flash attention on by itself
 * (`-fa auto`) where the backend has it, so there is no context-sized score matrix: measured
 * on the reference machine (Qwen3-8B, 8,192 tokens, Vulkan), weights + KV + this came within
 * 0.2 GB of what the process held.
 */
export const COMPUTE_BYTES = 0.5 * GB;

const layerTotal = (s: GgufSummary, l: number) => {
  const g = s.layerBytes[l];
  return g ? g.attention + g.experts + g.denseFfn + g.other : 0;
};
const sumLayers = (s: GgufSummary, from: number, to: number, pick = layerTotal) => {
  let sum = 0;
  for (let l = from; l < to; l++) sum += pick(s, l);
  return sum;
};
const expertsOf = (s: GgufSummary, l: number) => s.layerBytes[l]?.experts ?? 0;

/** Share of the experts a token reads (8 of 128 → 1/16); 1 when unknown. */
function activeShare(s: GgufSummary): number {
  const e = s.moe?.experts;
  const a = s.moe?.activeExperts;
  return e && a ? Math.min(1, a / e) : 1;
}

/**
 * Tokens/s from what one token reads in each place. `expertsRam` / `expertsDisk` are expert
 * bytes kept in RAM / left on disk; experts are read at their active share.
 */
function estimateTps(
  s: GgufSummary,
  m: Machine,
  place: {
    gpuDense: number;
    ramDense: number;
    expertsGpu: number;
    expertsRam: number;
    expertsDisk: number;
  },
  factor: number,
): number {
  const share = activeShare(s);
  const disk = BANDWIDTH.disk[m.disk ?? "ssd"];
  const shared = m.unified ? unifiedBandwidth(m.gpuName) : null;
  const seconds =
    PER_TOKEN_OVERHEAD_S +
    (place.gpuDense + place.expertsGpu * share) / (shared ?? BANDWIDTH.vram) +
    (place.ramDense + place.expertsRam * share) / (shared ?? BANDWIDTH.ram) +
    (place.expertsDisk * share) / disk;
  if (seconds <= 0) return 0;
  return Math.round((factor / seconds) * 10) / 10;
}

const gb = (b: number) => `${formatNumber(b / GB, 1)} GB`;

/**
 * Unified memory (ADR-0020): one pool, so moving layers or experts between "VRAM" and "RAM"
 * frees nothing. Two profiles are left: everything on the GPU, or (MoE) the experts read from
 * the file. `ramBytes` holds the whole cost and `vramBytes` is 0: the bytes are spent once.
 */
function unifiedPlan(s: GgufSummary, m: Machine, opts: PlanOptions): Plan {
  const { contextSize, kvCache } = opts;
  const factor = opts.speedFactor && opts.speedFactor > 0 ? opts.speedFactor : 1;
  const pool = budgets(m).total;
  const kv = kvBytes(s, contextSize, kvCache);
  const base = { contextSize, kvCache, gpuLayers: "all" as const };
  const fixed = kv + COMPUTE_BYTES + RAM_OVERHEAD;
  const all = s.bytes.total + fixed;
  /** Everything but the experts, which mmap can leave in the file. */
  const resident = all - s.bytes.experts;
  const dense = s.bytes.total - s.bytes.embeddings - s.bytes.experts;
  const moe = s.bytes.experts > 0;
  const profiles: PlannedProfile[] = [];

  if (all <= pool) {
    const tps = estimateTps(
      s,
      m,
      { gpuDense: dense, ramDense: 0, expertsGpu: s.bytes.experts, expertsRam: 0, expertsDisk: 0 },
      factor,
    );
    profiles.push({
      kind: "gpu",
      title: tr("Tudo na GPU", "All on the GPU"),
      placement: tr(
        `As ${s.layers} camadas e o cache na memória unificada, calculados pela GPU.`,
        `All ${s.layers} layers and the cache in unified memory, computed by the GPU.`,
      ),
      profile: { ...base, cpuMoeLayers: 0 },
      vramBytes: 0,
      ramBytes: all,
      diskBytes: 0,
      tokensPerSecond: tps,
      speed: speedClass(tps),
      warnings: [],
      // Plain "Carregar" loads this one without asking (ADR-0017); the budget kept its margin.
      needsConfirm: false,
    });
  } else if (moe && resident + DISK_MIN_RAM <= pool) {
    const inRam = Math.min(s.bytes.experts, pool - resident);
    const onDisk = s.bytes.experts - inRam;
    const tps = estimateTps(
      s,
      m,
      { gpuDense: dense, ramDense: 0, expertsGpu: 0, expertsRam: inRam, expertsDisk: onDisk },
      factor,
    );
    profiles.push({
      kind: "experts_disk",
      title: tr("Experts no disco", "Experts on disk"),
      placement: tr(
        `Atenção na GPU; experts lidos do disco quando a memória não basta (${gb(onDisk)} no disco).`,
        `Attention on the GPU; experts read from disk when memory isn't enough (${gb(onDisk)} on disk).`,
      ),
      // The CPU reads the experts from the mapped file; the GPU would need them all resident.
      profile: { ...base, cpuMoeLayers: s.layers },
      vramBytes: 0,
      ramBytes: resident + inRam,
      diskBytes: onDisk,
      tokensPerSecond: tps,
      speed: speedClass(tps),
      warnings: [slowWarning()],
      needsConfirm: true,
    });
  }

  const verdict =
    profiles.length > 0
      ? null
      : tr(
          `Não cabe nesta máquina: o modelo precisa de ${gb(all)} e há ${gb(pool)} de memória unificada para ele (já descontada a margem e o limite da GPU). `,
          `It doesn't fit this machine: the model needs ${gb(all)} and there are ${gb(pool)} of unified memory for it (margin and GPU limit already taken off). `,
        ) +
        (moe
          ? tr(
              "Feche outros programas ou escolha um contexto menor.",
              "Close other programs or choose a smaller context.",
            )
          : tr(
              "Escolha uma quantização menor, um contexto menor ou feche outros programas.",
              "Choose a smaller quantization, a smaller context, or close other programs.",
            ));
  return { vramBudgetBytes: pool, ramBudgetBytes: pool, kvBytes: kv, profiles, verdict };
}

export function plan(s: GgufSummary, m: Machine, opts: PlanOptions): Plan {
  if (m.unified) return unifiedPlan(s, m, opts);
  const { contextSize: ctx, kvCache } = opts;
  const factor = opts.speedFactor && opts.speedFactor > 0 ? opts.speedFactor : 1;
  const b = budgets(m);
  const L = s.layers;
  const kvAll = kvBytes(s, ctx, kvCache);
  const compute = COMPUTE_BYTES;
  const hasGpu = b.vram > 0;
  const moe = s.bytes.experts > 0;
  const profiles: PlannedProfile[] = [];
  const base = { contextSize: ctx, kvCache } as const;
  const confirm = (ram: number) => ram > CONFIRM_RAM_SHARE * m.ramFreeBytes;
  // Token embeddings always stay in RAM (llama.cpp keeps them on the host).
  const hostFixed = s.bytes.embeddings + RAM_OVERHEAD;

  const push = (p: Omit<PlannedProfile, "speed" | "needsConfirm"> & { needsConfirm?: boolean }) =>
    profiles.push({
      ...p,
      speed: speedClass(p.tokensPerSecond),
      needsConfirm: p.needsConfirm ?? confirm(p.ramBytes),
    });

  // 1. Tudo na GPU. When it fits, nothing slower is worth offering.
  const gpuAll = s.bytes.total - s.bytes.embeddings + kvAll + compute;
  const gpuFits = hasGpu && gpuAll <= b.vram && hostFixed <= b.ram;
  if (gpuFits) {
    push({
      kind: "gpu",
      title: tr("Tudo na GPU", "All on the GPU"),
      placement: `As ${L} camadas e o cache na VRAM.`,
      profile: { ...base, gpuLayers: "all", cpuMoeLayers: 0 },
      vramBytes: gpuAll,
      ramBytes: hostFixed,
      diskBytes: 0,
      tokensPerSecond: estimateTps(
        s,
        m,
        {
          gpuDense: s.bytes.total - s.bytes.embeddings - s.bytes.experts,
          ramDense: 0,
          expertsGpu: s.bytes.experts,
          expertsRam: 0,
          expertsDisk: 0,
        },
        factor,
      ),
      warnings: [],
    });
  }

  // 2. Experts na RAM: the fewest layers whose experts must leave the GPU.
  let expertsPlan: { n: number; vram: number; moved: number } | null = null;
  if (moe && hasGpu && !gpuFits) {
    let moved = 0;
    for (let n = 1; n <= L; n++) {
      moved += expertsOf(s, n - 1);
      const vram = gpuAll - moved;
      if (vram <= b.vram) {
        expertsPlan = { n, vram, moved };
        break;
      }
    }
  }
  if (expertsPlan) {
    const ram = hostFixed + expertsPlan.moved;
    const p = {
      ...base,
      gpuLayers: "all" as const,
      cpuMoeLayers: expertsPlan.n,
    };
    const placement =
      expertsPlan.n === L
        ? tr(
            "Atenção e partes densas na GPU; todos os experts na RAM.",
            "Attention and dense parts on the GPU; every expert in RAM.",
          )
        : tr(
            `Atenção e partes densas na GPU; experts de ${expertsPlan.n} de ${L} camadas na RAM.`,
            `Attention and dense parts on the GPU; the experts of ${expertsPlan.n} of ${L} layers in RAM.`,
          );
    const place = {
      gpuDense: s.bytes.total - s.bytes.embeddings - s.bytes.experts,
      ramDense: 0,
      expertsGpu: s.bytes.experts - expertsPlan.moved,
      expertsRam: expertsPlan.moved,
      expertsDisk: 0,
    };
    if (ram <= b.ram) {
      push({
        kind: "experts_ram",
        title: tr("Experts na RAM", "Experts in RAM"),
        placement,
        profile: p,
        vramBytes: expertsPlan.vram,
        ramBytes: ram,
        diskBytes: 0,
        tokensPerSecond: estimateTps(s, m, place, factor),
        warnings: [],
      });
    }
  }

  // 3. Parcial: the most layers that fit in VRAM (llama.cpp offloads the last ones).
  if (!gpuFits) {
    let best: { k: number; vram: number } | null = null;
    for (let k = hasGpu ? L : 0; k >= 0; k--) {
      const vram =
        k === 0 ? 0 : sumLayers(s, L - k, L) + kvBytes(s, ctx, kvCache, L - k, L) + compute;
      if (vram <= b.vram) {
        best = { k, vram };
        break;
      }
    }
    if (best) {
      const cpuLayers = L - best.k;
      const ramLayers = sumLayers(s, 0, cpuLayers);
      const ram = hostFixed + ramLayers + s.bytes.output + kvBytes(s, ctx, kvCache, 0, cpuLayers);
      const expertsRam = sumLayers(s, 0, cpuLayers, expertsOf);
      const place = {
        gpuDense: sumLayers(s, L - best.k, L) - sumLayers(s, L - best.k, L, expertsOf),
        ramDense: ramLayers - expertsRam + s.bytes.output,
        expertsGpu: sumLayers(s, L - best.k, L, expertsOf),
        expertsRam,
        expertsDisk: 0,
      };
      if (ram <= b.ram) {
        push({
          kind: "partial",
          title: tr("Parcial", "Partial"),
          placement:
            best.k === 0
              ? tr(
                  `Nenhuma camada coube na VRAM: as ${L} rodam na CPU.`,
                  `No layer fit in VRAM: all ${L} run on the CPU.`,
                )
              : tr(
                  `${best.k} de ${L} camadas na GPU; o resto na RAM.`,
                  `${best.k} of ${L} layers on the GPU; the rest in RAM.`,
                ),
          profile: { ...base, gpuLayers: best.k, cpuMoeLayers: 0 },
          vramBytes: best.vram,
          ramBytes: ram,
          diskBytes: 0,
          tokensPerSecond: estimateTps(s, m, place, factor),
          warnings:
            best.k === 0
              ? [tr("Sem GPU: só a CPU calcula.", "No GPU: only the CPU computes.")]
              : [],
        });
      }
    }
  }

  // 4. Experts no disco: mmap keeps the experts in the file and reads them as needed.
  /** Free RAM (after the margin) the disk profile would need; null when not computed. */
  let diskNeedsRam: number | null = null;
  // Only when no profile keeps the experts in RAM.
  if (moe && !gpuFits && !profiles.some((p) => p.kind === "experts_ram")) {
    const n = expertsPlan?.n ?? L;
    // GPU holds everything but the moved experts (all of them when no plan was found).
    const gpuOk = expertsPlan !== null;
    // Without a GPU, the dense weights and the cache live in RAM too.
    const denseOnHost = s.bytes.total - s.bytes.embeddings - s.bytes.experts + kvAll;
    const residentRam = hostFixed + (gpuOk ? 0 : denseOnHost);
    diskNeedsRam = residentRam + DISK_MIN_RAM;
    if (b.ram >= residentRam + DISK_MIN_RAM) {
      const movedExperts = gpuOk ? expertsPlan!.moved : s.bytes.experts;
      const inRam = Math.min(movedExperts, b.ram - residentRam);
      const onDisk = movedExperts - inRam;
      const gpuDense = gpuOk ? s.bytes.total - s.bytes.embeddings - s.bytes.experts : 0;
      push({
        kind: "experts_disk",
        title: tr("Experts no disco", "Experts on disk"),
        placement: gpuOk
          ? tr(
              `Atenção na GPU; experts lidos do disco quando a RAM não basta (${gb(onDisk)} no disco).`,
              `Attention on the GPU; experts read from disk when RAM isn't enough (${gb(onDisk)} on disk).`,
            )
          : tr(
              `Tudo na CPU; experts lidos do disco quando a RAM não basta (${gb(onDisk)} no disco).`,
              `Everything on the CPU; experts read from disk when RAM isn't enough (${gb(onDisk)} on disk).`,
            ),
        profile: gpuOk
          ? { ...base, gpuLayers: "all", cpuMoeLayers: n }
          : { ...base, gpuLayers: 0, cpuMoeLayers: 0 },
        vramBytes: gpuOk ? expertsPlan!.vram : 0,
        ramBytes: residentRam + inRam,
        diskBytes: onDisk,
        tokensPerSecond: estimateTps(
          s,
          m,
          {
            gpuDense,
            ramDense: gpuOk ? 0 : s.bytes.total - s.bytes.experts,
            expertsGpu: 0,
            expertsRam: inRam,
            expertsDisk: onDisk,
          },
          factor,
        ),
        warnings: [slowWarning()],
        needsConfirm: true,
      });
    }
  }

  // Fastest first.
  profiles.sort((a, b2) => b2.tokensPerSecond - a.tokensPerSecond);

  let verdict: string | null = null;
  if (profiles.length === 0) {
    verdict =
      tr(
        `Não cabe nesta máquina: o modelo precisa de ${gb(s.bytes.total + kvAll)} e há ${gb(b.vram)} de VRAM e ${gb(b.ram)} de RAM livres (já descontada a margem). `,
        `It doesn't fit this machine: the model needs ${gb(s.bytes.total + kvAll)} and there are ${gb(b.vram)} of VRAM and ${gb(b.ram)} of RAM free (margin already taken off). `,
      ) +
      (moe && diskNeedsRam !== null
        ? tr(
            `Com ${gb(diskNeedsRam + RAM_MARGIN_BYTES)} de RAM livre ele rodaria com os experts no disco (lento). Feche outros programas e abra o Assistente de novo.`,
            `With ${gb(diskNeedsRam + RAM_MARGIN_BYTES)} of free RAM it would run with the experts on disk (slow). Close other programs and open the assistant again.`,
          )
        : moe
          ? tr(
              "Feche outros programas ou escolha um contexto menor.",
              "Close other programs or choose a smaller context.",
            )
          : tr(
              "Escolha uma quantização menor, um contexto menor ou feche outros programas.",
              "Choose a smaller quantization, a smaller context, or close other programs.",
            ));
  }
  return { vramBudgetBytes: b.vram, ramBudgetBytes: b.ram, kvBytes: kvAll, profiles, verdict };
}

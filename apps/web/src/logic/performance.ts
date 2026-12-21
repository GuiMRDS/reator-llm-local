import type { Metrics, RuntimeView } from "@reator-llm-local/shared";
import { fmtNum, formatBytes, loadedBytes, stateLabel } from "./present.ts";

/** Pure rules for the "Desempenho" view (Windows Task Manager layout). */

export interface Point {
  /** Epoch ms. */
  t: number;
  v: number | null;
}
export interface PerfSeries {
  label: string;
  points: Point[];
  /** Second series of a graph (e.g. "Enviar") is drawn dashed, same color. */
  dashed?: boolean;
}
export interface PerfGraph {
  /** Top-left caption, e.g. "% de utilização". */
  title: string;
  /** Top-right caption: what the top edge of the plot means, e.g. "100%". */
  maxLabel: string;
  max: number;
  series: PerfSeries[];
  format: (v: number) => string;
}
export interface PerfBarPart {
  label: string;
  value: number;
  tone: "used" | "cached" | "free";
}
export interface PerfResource {
  key: string;
  group: "machine" | "agent";
  name: string;
  /** Right side of the header: the hardware or the Runtime's state. */
  device: string;
  /** Second line in the left list. */
  summary: string;
  graph: PerfGraph;
  extra: PerfGraph | null;
  bar: { label: string; parts: PerfBarPart[] } | null;
  stats: { label: string; value: string }[];
  specs: [string, string][];
  /** 0..100 fill of the resource's ring in the list (null = no reading). */
  level: number | null;
  /** The big number next to the title, and what it means. */
  readout: { value: string; caption: string };
}

/** Graphs span the last 60 s, like Task Manager. */
export const WINDOW_MS = 60_000;

const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v)}%`);

export function formatRate(bytesPerSec: number | null): string {
  if (bytesPerSec === null) return "—";
  const bits = bytesPerSec * 8;
  if (bits >= 1e9) return `${fmtNum(bits / 1e9, 1)} Gbps`;
  if (bits >= 1e6) return `${fmtNum(bits / 1e6, 1)} Mbps`;
  return `${fmtNum(bits / 1e3, bits >= 1e5 ? 0 : 1)} Kbps`;
}

export function formatThroughput(bytesPerSec: number | null): string {
  return bytesPerSec === null ? "—" : `${formatBytes(bytesPerSec)}/s`;
}

/** Task Manager's "Tempo ativo": d:hh:mm:ss. */
export function formatUptime(seconds: number | null): string {
  if (seconds === null) return "—";
  const s = Math.floor(seconds);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${Math.floor(s / 86400)}:${p(Math.floor((s % 86400) / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
}

const count = (n: number | null) => (n === null ? "—" : fmtNum(n));
const ghz = (n: number | null) => (n === null ? "—" : `${fmtNum(n, 2)} GHz`);

/** Rounds a peak up to 1/2/5 × 10ⁿ so the scale label reads well (never below `floor`). */
export function niceMax(peak: number, floor: number): number {
  const v = Math.max(peak, floor);
  const mag = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 5, 10].map((k) => k * mag).find((x) => x >= v) ?? 10 * mag;
}

/** Only the samples inside the 60 s window that ends at the newest one. */
function windowed(metrics: Metrics[]): Metrics[] {
  const last = metrics[metrics.length - 1];
  if (!last) return [];
  const end = Date.parse(last.at);
  return metrics.filter((m) => Date.parse(m.at) >= end - WINDOW_MS);
}

const line = (
  ms: Metrics[],
  label: string,
  pick: (m: Metrics) => number | null,
  dashed = false,
): PerfSeries => ({
  label,
  points: ms.map((m) => ({ t: Date.parse(m.at), v: pick(m) })),
  dashed,
});

const percentGraph = (title: string, series: PerfSeries[]): PerfGraph => ({
  title,
  maxLabel: "100%",
  max: 100,
  series,
  format: (v) => `${Math.round(v)}%`,
});

const peak = (series: PerfSeries[]) =>
  Math.max(0, ...series.flatMap((s) => s.points.map((p) => p.v ?? 0)));

function rateGraph(title: string, series: PerfSeries[], fmt: (v: number) => string): PerfGraph {
  // Scale in bits like Task Manager; floor at 100 Kbps so idle doesn't zoom into noise.
  const max = niceMax(peak(series) * 8, 1e5) / 8;
  return { title, maxLabel: fmt(max), max, series, format: fmt };
}

/** Everything the "Desempenho" view lists: machine resources, then each Runtime (the agent). */
export function perfResources(metrics: Metrics[], runtimes: RuntimeView[]): PerfResource[] {
  const ms = windowed(metrics);
  const m = ms[ms.length - 1];
  if (!m) return [];
  const out: PerfResource[] = [];

  out.push({
    key: "cpu",
    group: "machine",
    name: "CPU",
    device: m.cpu.name ?? `${m.cpu.cores} processadores lógicos`,
    summary: `${pct(m.cpu.percent)}  ${m.cpu.speedGhz === null ? "" : ghz(m.cpu.speedGhz)}`.trim(),
    level: m.cpu.percent,
    readout: { value: pct(m.cpu.percent), caption: `utilização · ${ghz(m.cpu.speedGhz)}` },
    graph: percentGraph("% de utilização", [line(ms, "CPU", (x) => x.cpu.percent)]),
    extra: null,
    bar: null,
    stats: [
      { label: "Utilização", value: pct(m.cpu.percent) },
      { label: "Velocidade", value: ghz(m.cpu.speedGhz) },
      { label: "Processos", value: count(m.system.processes) },
      { label: "Threads", value: count(m.system.threads) },
      { label: "Identificadores", value: count(m.system.handles) },
      { label: "Tempo ativo", value: formatUptime(m.system.uptimeSeconds) },
    ],
    specs: [
      ["Velocidade base", ghz(m.cpu.baseGhz)],
      ["Núcleos", count(m.cpu.physicalCores)],
      ["Processadores lógicos", count(m.cpu.cores)],
    ],
  });

  const total = m.ram.totalBytes;
  const used = m.ram.usedBytes;
  const cached = Math.min(m.ram.cachedBytes ?? 0, total - used);
  out.push({
    key: "ram",
    group: "machine",
    name: "Memória",
    device: `${formatBytes(total)} instalada`,
    summary: `${formatBytes(used)}/${formatBytes(total)} (${pct((used / total) * 100)})`,
    level: (used / total) * 100,
    readout: {
      value: pct((used / total) * 100),
      caption: `${formatBytes(used)} de ${formatBytes(total)} em uso`,
    },
    graph: {
      title: "Uso de memória",
      maxLabel: formatBytes(total),
      max: total,
      series: [line(ms, "Em uso", (x) => x.ram.usedBytes)],
      format: formatBytes,
    },
    extra: null,
    bar: {
      label: "Composição da memória",
      parts: [
        { label: "Em uso", value: used, tone: "used" },
        ...(m.ram.cachedBytes === null
          ? []
          : [{ label: "Em cache", value: cached, tone: "cached" as const }]),
        { label: "Livre", value: Math.max(0, total - used - cached), tone: "free" },
      ],
    },
    stats: [
      { label: "Em uso", value: formatBytes(used) },
      { label: "Disponível", value: formatBytes(total - used) },
      {
        label: "Confirmada",
        value:
          m.ram.committedBytes === null
            ? "—"
            : `${formatBytes(m.ram.committedBytes)}/${formatBytes(m.ram.commitLimitBytes)}`,
      },
      { label: "Em cache", value: formatBytes(m.ram.cachedBytes) },
    ],
    specs: [["Total", formatBytes(total)]],
  });

  if (m.disk.percent !== null) {
    out.push({
      key: "disk",
      group: "machine",
      name: "Disco",
      device: "Todos os discos",
      summary: pct(m.disk.percent),
      level: m.disk.percent,
      readout: { value: pct(m.disk.percent), caption: "tempo ativo" },
      graph: percentGraph("Tempo ativo", [line(ms, "Tempo ativo", (x) => x.disk.percent)]),
      extra: rateGraph(
        "Taxa de transferência do disco",
        [
          line(ms, "Leitura", (x) => x.disk.readBytesPerSec),
          line(ms, "Gravação", (x) => x.disk.writeBytesPerSec, true),
        ],
        formatThroughput,
      ),
      bar: null,
      stats: [
        { label: "Tempo ativo", value: pct(m.disk.percent) },
        { label: "Velocidade de leitura", value: formatThroughput(m.disk.readBytesPerSec) },
        { label: "Velocidade de gravação", value: formatThroughput(m.disk.writeBytesPerSec) },
      ],
      specs: [],
    });
  }

  if (m.network.receiveBytesPerSec !== null) {
    out.push({
      key: "net",
      group: "machine",
      name: "Rede",
      device: "Todas as interfaces",
      summary: `E: ${formatRate(m.network.sendBytesPerSec)}  R: ${formatRate(m.network.receiveBytesPerSec)}`,
      level: null,
      readout: {
        value: formatRate(m.network.receiveBytesPerSec),
        caption: `recebendo · enviando ${formatRate(m.network.sendBytesPerSec)}`,
      },
      graph: rateGraph(
        "Taxa de transferência",
        [
          line(ms, "Receber", (x) => x.network.receiveBytesPerSec),
          line(ms, "Enviar", (x) => x.network.sendBytesPerSec, true),
        ],
        formatRate,
      ),
      extra: null,
      bar: null,
      stats: [
        { label: "Enviar", value: formatRate(m.network.sendBytesPerSec) },
        { label: "Receber", value: formatRate(m.network.receiveBytesPerSec) },
      ],
      specs: [],
    });
    // Ring: receive rate against the graph's current scale.
    const net = out[out.length - 1]!;
    net.level = ((m.network.receiveBytesPerSec ?? 0) / net.graph.max) * 100;
  }

  const vramTotal = m.gpu.vramTotalBytes;
  // One memory for CPU and GPU (ADR-0020): the Runtimes are measured by the RAM they hold, and
  // the system doesn't say how much of the GPU each one uses.
  const unified = m.gpu.unifiedMemory ?? false;
  /** The Runtimes' memory next to the machine's: VRAM, or the one memory there is. */
  const memoryGraph = (
    own: { label: string; pick: (x: Metrics) => number },
    withMachine: boolean,
  ): PerfGraph | null => {
    const max = unified ? total : vramTotal;
    if (max === null) return null;
    return {
      title: unified ? "Memória unificada" : "Memória dedicada da GPU (VRAM)",
      maxLabel: formatBytes(max),
      max,
      series: [
        line(ms, own.label, own.pick),
        ...(withMachine
          ? [
              line(
                ms,
                "Máquina toda",
                (x) => (unified ? x.ram.usedBytes : x.gpu.vramUsedBytes),
                true,
              ),
            ]
          : []),
      ],
      format: formatBytes,
    };
  };
  if (m.gpu.percent !== null || m.gpu.vramUsedBytes !== null) {
    out.push({
      key: "gpu",
      group: "machine",
      name: "GPU 0",
      device: m.gpu.name ?? "GPU",
      summary: `${pct(m.gpu.percent)}  ${m.gpu.name ?? ""}`.trim(),
      level: m.gpu.percent,
      readout: {
        value: pct(m.gpu.percent),
        caption: `utilização · ${unified ? "memória" : "VRAM"} ${formatBytes(m.gpu.vramUsedBytes)} de ${formatBytes(vramTotal)}`,
      },
      graph: percentGraph("Utilização", [line(ms, "GPU", (x) => x.gpu.percent)]),
      extra:
        vramTotal === null
          ? null
          : {
              title: unified
                ? "Memória unificada em uso pela GPU"
                : "Uso de memória dedicada da GPU",
              maxLabel: formatBytes(vramTotal),
              max: vramTotal,
              series: [line(ms, unified ? "GPU" : "Memória dedicada", (x) => x.gpu.vramUsedBytes)],
              format: formatBytes,
            },
      bar: null,
      stats: [
        { label: "Utilização", value: pct(m.gpu.percent) },
        {
          label: unified ? "Memória em uso pela GPU" : "Memória dedicada da GPU",
          value: `${formatBytes(m.gpu.vramUsedBytes)}/${formatBytes(vramTotal)}`,
        },
        ...(unified
          ? []
          : [
              {
                label: "Memória compartilhada da GPU",
                value: formatBytes(m.gpu.sharedUsedBytes),
              },
            ]),
      ],
      specs: [[unified ? "Limite da GPU na memória" : "Memória dedicada", formatBytes(vramTotal)]],
    });
  }

  // "Toda a IA": every Runtime together, against the whole machine (selected by default).
  const installed = runtimes.filter((r) => r.state !== "not_installed");
  if (installed.length) {
    const sum = (x: Metrics, pick: (u: Metrics["runtimes"][number]) => number | null) =>
      x.runtimes.reduce((t, u) => t + (u.processes ? (pick(u) ?? 0) : 0), 0);
    const aiGpu = (x: Metrics) =>
      Math.min(
        100,
        sum(x, (u) => u.gpuPercent),
      );
    const aiCpu = (x: Metrics) => sum(x, (u) => u.cpuPercent);
    const aiVram = (x: Metrics) => sum(x, (u) => u.vramBytes);
    const aiMem = (x: Metrics) => sum(x, (u) => u.memoryBytes);
    const on = installed.filter((r) => r.state === "running");
    const live = m.runtimes.some((u) => u.processes > 0);
    const inMemory = installed.flatMap((r) => r.models.filter((x) => x.loaded));
    out.push({
      key: "agent:all",
      group: "agent",
      name: "Toda a IA",
      device: on.length
        ? `${on.length} servidor${on.length === 1 ? "" : "es"} ligado${on.length === 1 ? "" : "s"}`
        : "nenhum servidor de IA ligado",
      level: live ? (unified ? (aiMem(m) / total) * 100 : aiGpu(m)) : null,
      readout: live
        ? unified
          ? {
              value: formatBytes(aiMem(m)),
              caption: `da memória · GPU da máquina toda ${pct(m.gpu.percent)}`,
            }
          : {
              value: pct(aiGpu(m)),
              caption: `da GPU · máquina toda ${pct(m.gpu.percent)} · VRAM ${formatBytes(aiVram(m))}`,
            }
        : { value: "—", caption: "ligue um servidor no Controle" },
      summary: live
        ? `${unified ? formatBytes(aiMem(m)) : `GPU ${pct(aiGpu(m))}`}  CPU ${fmtNum(aiCpu(m), 1)}%`
        : "nada ligado",
      // The AI's share next to the whole machine, same % axis.
      graph: percentGraph("% de utilização da GPU", [
        ...(unified ? [] : [line(ms, "IA", aiGpu)]),
        line(ms, "Máquina toda", (x) => x.gpu.percent, true),
      ]),
      extra: memoryGraph({ label: "IA", pick: unified ? aiMem : aiVram }, true),
      bar: null,
      stats: [
        ...(unified ? [] : [{ label: "GPU da IA", value: live ? pct(aiGpu(m)) : "—" }]),
        { label: "CPU da IA", value: live ? `${fmtNum(aiCpu(m), 1)}%` : "—" },
        ...(unified ? [] : [{ label: "VRAM da IA", value: live ? formatBytes(aiVram(m)) : "—" }]),
        { label: "Memória da IA", value: live ? formatBytes(aiMem(m)) : "—" },
        { label: "Servidores ligados", value: String(on.length) },
        {
          label: "Modelos na memória",
          value: inMemory.length ? String(inMemory.length) : "0",
        },
      ],
      specs: installed.map((r): [string, string] => [r.displayName, stateLabel[r.state]]),
    });
  }

  for (const r of runtimes) {
    if (r.state === "not_installed") continue;
    const usage = (x: Metrics) => x.runtimes.find((u) => u.runtimeId === r.id);
    const u = usage(m);
    const live = (u?.processes ?? 0) > 0;
    const inMemory = r.models.filter((x) => x.loaded);
    out.push({
      key: `agent:${r.id}`,
      group: "agent",
      name: r.displayName,
      device: stateLabel[r.state],
      level: live ? (u?.gpuPercent ?? u?.cpuPercent ?? 0) : null,
      readout: live
        ? unified
          ? {
              value: formatBytes(u?.memoryBytes ?? 0),
              caption: `na memória · CPU ${fmtNum(u?.cpuPercent ?? 0, 1)}%`,
            }
          : {
              value: pct(u?.gpuPercent ?? null),
              caption: `GPU · CPU ${fmtNum(u?.cpuPercent ?? 0, 1)}% · VRAM ${formatBytes(u?.vramBytes ?? 0)}`,
            }
        : {
            value: "—",
            caption: inMemory.length ? "modelo na memória, processo não visto" : "sem processos",
          },
      summary: live
        ? `${fmtNum(u?.cpuPercent ?? 0, 1)}%  ${formatBytes((u?.memoryBytes ?? 0) + (u?.vramBytes ?? 0))}`
        : "sem processos",
      // Inference runs mostly on the GPU: GPU solid, CPU dashed, same % axis.
      graph: percentGraph("% de utilização", [
        ...(unified
          ? []
          : [line(ms, "GPU", (x) => (usage(x)?.processes ? (usage(x)?.gpuPercent ?? 0) : 0))]),
        line(ms, "CPU", (x) => usage(x)?.cpuPercent ?? 0, !unified),
      ]),
      extra: memoryGraph(
        unified
          ? { label: "Memória", pick: (x) => usage(x)?.memoryBytes ?? 0 }
          : { label: "VRAM", pick: (x) => usage(x)?.vramBytes ?? 0 },
        false,
      ),
      bar: null,
      stats: [
        { label: "CPU", value: live ? `${fmtNum(u?.cpuPercent ?? 0, 1)}%` : "—" },
        { label: "Memória (processo)", value: live ? formatBytes(u?.memoryBytes ?? 0) : "—" },
        ...(unified
          ? []
          : [
              { label: "GPU", value: live ? pct(u?.gpuPercent ?? 0) : "—" },
              { label: "VRAM", value: live ? formatBytes(u?.vramBytes ?? 0) : "—" },
            ]),
        { label: "Processos", value: String(u?.processes ?? 0) },
        {
          label: "Modelos na memória",
          value: inMemory.length ? `${inMemory.length} · ${formatBytes(loadedBytes(r))}` : "0",
        },
      ],
      specs: [
        ["Estado", stateLabel[r.state]],
        ["Modelos instalados", String(r.models.length)],
        ...inMemory.map((x): [string, string] => [x.id, formatBytes(x.loaded?.totalBytes ?? null)]),
      ],
    });
  }
  return out;
}

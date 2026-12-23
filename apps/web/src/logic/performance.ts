import { tr, type Metrics, type RuntimeView } from "@reator-llm-local/shared";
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
    device:
      m.cpu.name ?? tr(`${m.cpu.cores} processadores lógicos`, `${m.cpu.cores} logical processors`),
    summary: `${pct(m.cpu.percent)}  ${m.cpu.speedGhz === null ? "" : ghz(m.cpu.speedGhz)}`.trim(),
    level: m.cpu.percent,
    readout: {
      value: pct(m.cpu.percent),
      caption: tr(`utilização · ${ghz(m.cpu.speedGhz)}`, `utilization · ${ghz(m.cpu.speedGhz)}`),
    },
    graph: percentGraph(tr("% de utilização", "% utilization"), [
      line(ms, "CPU", (x) => x.cpu.percent),
    ]),
    extra: null,
    bar: null,
    stats: [
      { label: tr("Utilização", "Utilization"), value: pct(m.cpu.percent) },
      { label: tr("Velocidade", "Speed"), value: ghz(m.cpu.speedGhz) },
      { label: tr("Processos", "Processes"), value: count(m.system.processes) },
      { label: "Threads", value: count(m.system.threads) },
      { label: tr("Identificadores", "Handles"), value: count(m.system.handles) },
      { label: tr("Tempo ativo", "Uptime"), value: formatUptime(m.system.uptimeSeconds) },
    ],
    specs: [
      [tr("Velocidade base", "Base speed"), ghz(m.cpu.baseGhz)],
      [tr("Núcleos", "Cores"), count(m.cpu.physicalCores)],
      [tr("Processadores lógicos", "Logical processors"), count(m.cpu.cores)],
    ],
  });

  const total = m.ram.totalBytes;
  const used = m.ram.usedBytes;
  const cached = Math.min(m.ram.cachedBytes ?? 0, total - used);
  out.push({
    key: "ram",
    group: "machine",
    name: tr("Memória", "Memory"),
    device: tr(`${formatBytes(total)} instalada`, `${formatBytes(total)} installed`),
    summary: `${formatBytes(used)}/${formatBytes(total)} (${pct((used / total) * 100)})`,
    level: (used / total) * 100,
    readout: {
      value: pct((used / total) * 100),
      caption: tr(
        `${formatBytes(used)} de ${formatBytes(total)} em uso`,
        `${formatBytes(used)} of ${formatBytes(total)} in use`,
      ),
    },
    graph: {
      title: tr("Uso de memória", "Memory usage"),
      maxLabel: formatBytes(total),
      max: total,
      series: [line(ms, tr("Em uso", "In use"), (x) => x.ram.usedBytes)],
      format: formatBytes,
    },
    extra: null,
    bar: {
      label: tr("Composição da memória", "Memory composition"),
      parts: [
        { label: tr("Em uso", "In use"), value: used, tone: "used" },
        ...(m.ram.cachedBytes === null
          ? []
          : [{ label: tr("Em cache", "Cached"), value: cached, tone: "cached" as const }]),
        { label: tr("Livre", "Free"), value: Math.max(0, total - used - cached), tone: "free" },
      ],
    },
    stats: [
      { label: tr("Em uso", "In use"), value: formatBytes(used) },
      { label: tr("Disponível", "Available"), value: formatBytes(total - used) },
      {
        label: tr("Confirmada", "Committed"),
        value:
          m.ram.committedBytes === null
            ? "—"
            : `${formatBytes(m.ram.committedBytes)}/${formatBytes(m.ram.commitLimitBytes)}`,
      },
      { label: tr("Em cache", "Cached"), value: formatBytes(m.ram.cachedBytes) },
    ],
    specs: [["Total", formatBytes(total)]],
  });

  if (m.disk.percent !== null) {
    out.push({
      key: "disk",
      group: "machine",
      name: tr("Disco", "Disk"),
      device: tr("Todos os discos", "All disks"),
      summary: pct(m.disk.percent),
      level: m.disk.percent,
      readout: { value: pct(m.disk.percent), caption: tr("tempo ativo", "active time") },
      graph: percentGraph(tr("Tempo ativo", "Active time"), [
        line(ms, tr("Tempo ativo", "Active time"), (x) => x.disk.percent),
      ]),
      extra: rateGraph(
        tr("Taxa de transferência do disco", "Disk transfer rate"),
        [
          line(ms, tr("Leitura", "Read"), (x) => x.disk.readBytesPerSec),
          line(ms, tr("Gravação", "Write"), (x) => x.disk.writeBytesPerSec, true),
        ],
        formatThroughput,
      ),
      bar: null,
      stats: [
        { label: tr("Tempo ativo", "Active time"), value: pct(m.disk.percent) },
        {
          label: tr("Velocidade de leitura", "Read speed"),
          value: formatThroughput(m.disk.readBytesPerSec),
        },
        {
          label: tr("Velocidade de gravação", "Write speed"),
          value: formatThroughput(m.disk.writeBytesPerSec),
        },
      ],
      specs: [],
    });
  }

  if (m.network.receiveBytesPerSec !== null) {
    out.push({
      key: "net",
      group: "machine",
      name: tr("Rede", "Network"),
      device: tr("Todas as interfaces", "All interfaces"),
      summary: tr(
        `E: ${formatRate(m.network.sendBytesPerSec)}  R: ${formatRate(m.network.receiveBytesPerSec)}`,
        `S: ${formatRate(m.network.sendBytesPerSec)}  R: ${formatRate(m.network.receiveBytesPerSec)}`,
      ),
      level: null,
      readout: {
        value: formatRate(m.network.receiveBytesPerSec),
        caption: tr(
          `recebendo · enviando ${formatRate(m.network.sendBytesPerSec)}`,
          `receiving · sending ${formatRate(m.network.sendBytesPerSec)}`,
        ),
      },
      graph: rateGraph(
        tr("Taxa de transferência", "Throughput"),
        [
          line(ms, tr("Receber", "Receive"), (x) => x.network.receiveBytesPerSec),
          line(ms, tr("Enviar", "Send"), (x) => x.network.sendBytesPerSec, true),
        ],
        formatRate,
      ),
      extra: null,
      bar: null,
      stats: [
        { label: tr("Enviar", "Send"), value: formatRate(m.network.sendBytesPerSec) },
        { label: tr("Receber", "Receive"), value: formatRate(m.network.receiveBytesPerSec) },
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
      title: unified
        ? tr("Memória unificada", "Unified memory")
        : tr("Memória dedicada da GPU (VRAM)", "Dedicated GPU memory (VRAM)"),
      maxLabel: formatBytes(max),
      max,
      series: [
        line(ms, own.label, own.pick),
        ...(withMachine
          ? [
              line(
                ms,
                tr("Máquina toda", "Whole machine"),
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
        caption: tr(
          `utilização · ${unified ? "memória" : "VRAM"} ${formatBytes(m.gpu.vramUsedBytes)} de ${formatBytes(vramTotal)}`,
          `utilization · ${unified ? "memory" : "VRAM"} ${formatBytes(m.gpu.vramUsedBytes)} of ${formatBytes(vramTotal)}`,
        ),
      },
      graph: percentGraph(tr("Utilização", "Utilization"), [line(ms, "GPU", (x) => x.gpu.percent)]),
      extra:
        vramTotal === null
          ? null
          : {
              title: unified
                ? tr("Memória unificada em uso pela GPU", "Unified memory in use by the GPU")
                : tr("Uso de memória dedicada da GPU", "Dedicated GPU memory usage"),
              maxLabel: formatBytes(vramTotal),
              max: vramTotal,
              series: [
                line(
                  ms,
                  unified ? "GPU" : tr("Memória dedicada", "Dedicated memory"),
                  (x) => x.gpu.vramUsedBytes,
                ),
              ],
              format: formatBytes,
            },
      bar: null,
      stats: [
        { label: tr("Utilização", "Utilization"), value: pct(m.gpu.percent) },
        {
          label: unified
            ? tr("Memória em uso pela GPU", "Memory in use by the GPU")
            : tr("Memória dedicada da GPU", "Dedicated GPU memory"),
          value: `${formatBytes(m.gpu.vramUsedBytes)}/${formatBytes(vramTotal)}`,
        },
        ...(unified
          ? []
          : [
              {
                label: tr("Memória compartilhada da GPU", "Shared GPU memory"),
                value: formatBytes(m.gpu.sharedUsedBytes),
              },
            ]),
      ],
      specs: [
        [
          unified
            ? tr("Limite da GPU na memória", "GPU limit in memory")
            : tr("Memória dedicada", "Dedicated memory"),
          formatBytes(vramTotal),
        ],
      ],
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
      name: tr("Toda a IA", "All AI"),
      device: on.length
        ? tr(
            `${on.length} servidor${on.length === 1 ? "" : "es"} ligado${on.length === 1 ? "" : "s"}`,
            `${on.length} server${on.length === 1 ? "" : "s"} on`,
          )
        : tr("nenhum servidor de IA ligado", "no AI server on"),
      level: live ? (unified ? (aiMem(m) / total) * 100 : aiGpu(m)) : null,
      readout: live
        ? unified
          ? {
              value: formatBytes(aiMem(m)),
              caption: tr(
                `da memória · GPU da máquina toda ${pct(m.gpu.percent)}`,
                `of memory · whole machine's GPU ${pct(m.gpu.percent)}`,
              ),
            }
          : {
              value: pct(aiGpu(m)),
              caption: tr(
                `da GPU · máquina toda ${pct(m.gpu.percent)} · VRAM ${formatBytes(aiVram(m))}`,
                `of the GPU · whole machine ${pct(m.gpu.percent)} · VRAM ${formatBytes(aiVram(m))}`,
              ),
            }
        : { value: "—", caption: tr("ligue um servidor no Controle", "start a server in Control") },
      summary: live
        ? `${unified ? formatBytes(aiMem(m)) : `GPU ${pct(aiGpu(m))}`}  CPU ${fmtNum(aiCpu(m), 1)}%`
        : tr("nada ligado", "nothing on"),
      // The AI's share next to the whole machine, same % axis.
      graph: percentGraph(tr("% de utilização da GPU", "% GPU utilization"), [
        ...(unified ? [] : [line(ms, tr("IA", "AI"), aiGpu)]),
        line(ms, tr("Máquina toda", "Whole machine"), (x) => x.gpu.percent, true),
      ]),
      extra: memoryGraph({ label: tr("IA", "AI"), pick: unified ? aiMem : aiVram }, true),
      bar: null,
      stats: [
        ...(unified
          ? []
          : [{ label: tr("GPU da IA", "AI GPU"), value: live ? pct(aiGpu(m)) : "—" }]),
        { label: tr("CPU da IA", "AI CPU"), value: live ? `${fmtNum(aiCpu(m), 1)}%` : "—" },
        ...(unified
          ? []
          : [{ label: tr("VRAM da IA", "AI VRAM"), value: live ? formatBytes(aiVram(m)) : "—" }]),
        { label: tr("Memória da IA", "AI memory"), value: live ? formatBytes(aiMem(m)) : "—" },
        { label: tr("Servidores ligados", "Servers on"), value: String(on.length) },
        {
          label: tr("Modelos na memória", "Models in memory"),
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
              caption: tr(
                `na memória · CPU ${fmtNum(u?.cpuPercent ?? 0, 1)}%`,
                `in memory · CPU ${fmtNum(u?.cpuPercent ?? 0, 1)}%`,
              ),
            }
          : {
              value: pct(u?.gpuPercent ?? null),
              caption: `GPU · CPU ${fmtNum(u?.cpuPercent ?? 0, 1)}% · VRAM ${formatBytes(u?.vramBytes ?? 0)}`,
            }
        : {
            value: "—",
            caption: inMemory.length
              ? tr("modelo na memória, processo não visto", "model in memory, process not seen")
              : tr("sem processos", "no processes"),
          },
      summary: live
        ? `${fmtNum(u?.cpuPercent ?? 0, 1)}%  ${formatBytes((u?.memoryBytes ?? 0) + (u?.vramBytes ?? 0))}`
        : tr("sem processos", "no processes"),
      // Inference runs mostly on the GPU: GPU solid, CPU dashed, same % axis.
      graph: percentGraph(tr("% de utilização", "% utilization"), [
        ...(unified
          ? []
          : [line(ms, "GPU", (x) => (usage(x)?.processes ? (usage(x)?.gpuPercent ?? 0) : 0))]),
        line(ms, "CPU", (x) => usage(x)?.cpuPercent ?? 0, !unified),
      ]),
      extra: memoryGraph(
        unified
          ? { label: tr("Memória", "Memory"), pick: (x) => usage(x)?.memoryBytes ?? 0 }
          : { label: "VRAM", pick: (x) => usage(x)?.vramBytes ?? 0 },
        false,
      ),
      bar: null,
      stats: [
        { label: "CPU", value: live ? `${fmtNum(u?.cpuPercent ?? 0, 1)}%` : "—" },
        {
          label: tr("Memória (processo)", "Memory (process)"),
          value: live ? formatBytes(u?.memoryBytes ?? 0) : "—",
        },
        ...(unified
          ? []
          : [
              { label: "GPU", value: live ? pct(u?.gpuPercent ?? 0) : "—" },
              { label: "VRAM", value: live ? formatBytes(u?.vramBytes ?? 0) : "—" },
            ]),
        { label: tr("Processos", "Processes"), value: String(u?.processes ?? 0) },
        {
          label: tr("Modelos na memória", "Models in memory"),
          value: inMemory.length ? `${inMemory.length} · ${formatBytes(loadedBytes(r))}` : "0",
        },
      ],
      specs: [
        [tr("Estado", "State"), stateLabel[r.state]],
        [tr("Modelos instalados", "Installed models"), String(r.models.length)],
        ...inMemory.map((x): [string, string] => [x.id, formatBytes(x.loaded?.totalBytes ?? null)]),
      ],
    });
  }
  return out;
}

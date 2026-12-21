import { execFile, spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import os from "node:os";
import type { DiskKind, Metrics, RuntimeUsage } from "@reator-llm-local/shared";

type Num = number | null;

/** One raw reading from the OS, before mapping processes to Runtimes. Null = not reported. */
export interface RawSample {
  cpuPercent: Num;
  cpuName: string | null;
  physicalCores: Num;
  baseGhz: Num;
  speedGhz: Num;
  processCount: Num;
  threads: Num;
  handles: Num;
  uptimeSeconds: Num;
  committedBytes: Num;
  commitLimitBytes: Num;
  /** RAM in use when the source knows better than Node (macOS: os.freemem() counts only free pages). */
  ramUsedBytes?: Num;
  cachedBytes: Num;
  diskPercent: Num;
  diskReadBps: Num;
  diskWriteBps: Num;
  netSendBps: Num;
  netReceiveBps: Num;
  gpuPercent: Num;
  gpuName: string | null;
  vramUsedBytes: Num;
  vramTotalBytes: Num;
  /**
   * The GPU works in the machine's RAM (ADR-0020): vramTotalBytes is the part of the RAM it may
   * take and vramUsedBytes what it takes now, neither of them extra memory.
   */
  unifiedMemory?: boolean;
  gpuSharedBytes: Num;
  /** cpuPercent is the OS "% processor time": 100 per fully used core. */
  processes: {
    name: string;
    cpuPercent: number;
    memoryBytes: number;
    gpuPercent: Num;
    vramBytes: Num;
    pid?: Num;
    parentPid?: Num;
  }[];
}

export const emptySample = (): RawSample => ({
  cpuPercent: null,
  cpuName: null,
  physicalCores: null,
  baseGhz: null,
  speedGhz: null,
  processCount: null,
  threads: null,
  handles: null,
  uptimeSeconds: null,
  committedBytes: null,
  commitLimitBytes: null,
  cachedBytes: null,
  diskPercent: null,
  diskReadBps: null,
  diskWriteBps: null,
  netSendBps: null,
  netReceiveBps: null,
  gpuPercent: null,
  gpuName: null,
  vramUsedBytes: null,
  vramTotalBytes: null,
  gpuSharedBytes: null,
  processes: [],
});

/** Seam: where raw samples come from (Windows CIM loop, Linux /proc, macOS commands, plain Node, or a test fake). */
export interface MetricsSource {
  start(onSample: (s: RawSample) => void): void;
  stop(): void;
  /** The type of the disk a file is on (no benchmark); null when unknown. */
  diskKindOf?(file: string): Promise<DiskKind | null>;
}

/** Windows' bus and media type of a disk, as the storage cmdlets report them. */
export function diskKindFrom(busType: string, mediaType: string): DiskKind | null {
  if (/nvme/i.test(busType)) return "nvme";
  if (/ssd/i.test(mediaType)) return "ssd";
  if (/hdd/i.test(mediaType)) return "hdd";
  return null;
}

/**
 * Owner Runtime of each process: by name for the Runtimes' own executables, otherwise by
 * parent (Ollama runs models in a child llama-server.exe). A llama-server nobody owns is
 * llama.cpp itself.
 */
export function assignRuntimes(
  processes: { name: string; pid?: Num; parentPid?: Num }[],
): (string | null)[] {
  const owner = processes.map((p) => {
    const r = runtimeOfProcess(p.name);
    return r === "llamacpp" ? null : r;
  });
  const byPid = new Map<number, number>();
  processes.forEach((p, i) => {
    if (p.pid != null) byPid.set(p.pid, i);
  });
  for (let changed = true; changed;) {
    changed = false;
    processes.forEach((p, i) => {
      if (owner[i] !== null || p.parentPid == null) return;
      const parent = byPid.get(p.parentPid);
      const o = parent === undefined ? null : owner[parent];
      if (o) {
        owner[i] = o;
        changed = true;
      }
    });
  }
  return owner.map((o, i) => o ?? runtimeOfProcess(processes[i]!.name));
}

/** Which Runtime a process belongs to, by executable name. */
export function runtimeOfProcess(name: string): string | null {
  const n = name.toLowerCase().replace(/#\d+$/, "");
  if (n.startsWith("ollama")) return "ollama";
  if (
    n.startsWith("lm studio") ||
    n.startsWith("lm-studio") ||
    n === "lms" ||
    n.startsWith("llmster")
  )
    return "lmstudio";
  if (n.startsWith("llama-server")) return "llamacpp";
  return null;
}

const num = (v: unknown): Num =>
  typeof v === "number" && Number.isFinite(v)
    ? v
    : typeof v === "string" && v !== "" && Number.isFinite(Number(v))
      ? Number(v)
      : null;
/** Clocks and counts are positive; 0, negative or non-finite means the OS didn't report it (ADR-0005). */
const positive = (v: unknown): Num => {
  const x = num(v);
  return x !== null && x > 0 ? x : null;
};
const pct = (v: unknown): Num => {
  const x = num(v);
  return x === null ? null : Math.max(0, Math.min(100, x));
};

/** Parses one JSON line printed by the Windows script. Returns null for garbage. */
export function parseWindowsLine(line: string): RawSample | null {
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!j || typeof j !== "object") return null;
  // ConvertTo-Json writes a one-element array as a bare object.
  const procs = Array.isArray(j.procs) ? j.procs : j.procs ? [j.procs] : [];
  const baseMhz = positive(j.baseMhz);
  const perf = positive(j.perf);
  const diskIdle = num(j.diskIdle);
  return {
    cpuPercent: pct(j.cpu),
    cpuName: typeof j.cpuName === "string" ? j.cpuName.trim() : null,
    physicalCores: num(j.phys),
    baseGhz: baseMhz === null ? null : baseMhz / 1000,
    // "% Processor Performance" is relative to the base clock (above 100 with boost).
    speedGhz: baseMhz === null || perf === null ? null : (baseMhz * perf) / 100 / 1000,
    processCount: num(j.nproc),
    threads: num(j.threads),
    handles: num(j.handles),
    uptimeSeconds: num(j.uptime),
    committedBytes: num(j.commit),
    commitLimitBytes: num(j.commitLimit),
    cachedBytes: num(j.cached),
    diskPercent: diskIdle === null ? null : pct(100 - diskIdle),
    diskReadBps: num(j.rd),
    diskWriteBps: num(j.wr),
    netSendBps: num(j.tx),
    netReceiveBps: num(j.rx),
    gpuPercent: pct(j.gpu),
    gpuName: typeof j.gpuName === "string" ? j.gpuName : null,
    vramUsedBytes: num(j.vramUsed),
    vramTotalBytes: num(j.vramTotal),
    gpuSharedBytes: num(j.vramShared),
    processes: (procs as Record<string, unknown>[])
      .filter((p) => p && typeof p.n === "string")
      .map((p) => ({
        name: p.n as string,
        cpuPercent: num(p.c) ?? 0,
        memoryBytes: num(p.m) ?? 0,
        gpuPercent: pct(p.g),
        vramBytes: num(p.v),
        pid: num(p.id),
        parentPid: num(p.pp),
      })),
  };
}

// CIM classes have English names on every Windows locale (counter paths don't).
const WINDOWS_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$ci = Get-CimInstance Win32_Processor | Select-Object -First 1
$g = Get-ItemProperty 'HKLM:\SYSTEM\ControlSet001\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\0*' -Name 'HardwareInformation.qwMemorySize','DriverDesc' |
  Sort-Object 'HardwareInformation.qwMemorySize' -Descending | Select-Object -First 1
$filter = "Name='_Total' OR Name LIKE 'ollama%' OR Name LIKE 'lm studio%' OR Name LIKE 'lms%' OR Name LIKE 'llmster%' OR Name LIKE 'llama-server%'"
while ($true) {
  $cpu = (Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'").PercentProcessorTime
  $perf = (Get-CimInstance Win32_PerfFormattedData_Counters_ProcessorInformation -Filter "Name='_Total'").PercentProcessorPerformance
  $eng = Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine
  $gpu = ($eng | Group-Object { ($_.Name -split '_engtype_')[1] } | ForEach-Object { ($_.Group | Measure-Object UtilizationPercentage -Sum).Sum } | Measure-Object -Maximum).Maximum
  # Per process: sum per engine type, then the busiest engine (what Task Manager shows).
  $pe = @{}
  foreach ($e in $eng) { if ($e.UtilizationPercentage -gt 0) { $k = ($e.Name -split '_')[1] + ' ' + ($e.Name -split '_engtype_')[1]; $pe[$k] = [double]$pe[$k] + $e.UtilizationPercentage } }
  $gpuPid = @{}
  foreach ($k in $pe.Keys) { $p = ($k -split ' ')[0]; if ($pe[$k] -gt [double]$gpuPid[$p]) { $gpuPid[$p] = $pe[$k] } }
  $vramPid = @{}
  Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUProcessMemory | ForEach-Object { $p = ($_.Name -split '_')[1]; $vramPid[$p] = [double]$vramPid[$p] + $_.DedicatedUsage }
  $ad = Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory | Sort-Object DedicatedUsage -Descending | Select-Object -First 1
  $sys = Get-CimInstance Win32_PerfFormattedData_PerfOS_System
  $mem = Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
  $disk = Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk -Filter "Name='_Total'"
  $net = Get-CimInstance Win32_PerfFormattedData_Tcpip_NetworkInterface | Measure-Object BytesReceivedPersec, BytesSentPersec -Sum
  $handles = 0
  $procs = @(Get-CimInstance Win32_PerfFormattedData_PerfProc_Process -Filter $filter | ForEach-Object {
    if ($_.Name -eq '_Total') { $handles = $_.HandleCount } else {
      $id = "$($_.IDProcess)"
      @{ id = $_.IDProcess; pp = $_.CreatingProcessID; n = $_.Name; c = $_.PercentProcessorTime; m = $_.WorkingSetPrivate; g = $gpuPid[$id]; v = $vramPid[$id] } } })
  @{
    cpu = $cpu; perf = $perf; cpuName = $ci.Name; baseMhz = $ci.MaxClockSpeed; phys = $ci.NumberOfCores
    nproc = $sys.Processes; threads = $sys.Threads; uptime = $sys.SystemUpTime; handles = $handles
    commit = $mem.CommittedBytes; commitLimit = $mem.CommitLimit
    cached = $mem.StandbyCacheCoreBytes + $mem.StandbyCacheNormalPriorityBytes + $mem.StandbyCacheReserveBytes + $mem.ModifiedPageListBytes
    diskIdle = $disk.PercentIdleTime; rd = $disk.DiskReadBytesPersec; wr = $disk.DiskWriteBytesPersec
    rx = ($net | Where-Object Property -eq 'BytesReceivedPersec').Sum; tx = ($net | Where-Object Property -eq 'BytesSentPersec').Sum
    gpu = $gpu; vramUsed = $ad.DedicatedUsage; vramShared = $ad.SharedUsage
    vramTotal = $g.'HardwareInformation.qwMemorySize'; gpuName = $g.DriverDesc
    procs = $procs
  } | ConvertTo-Json -Compress -Depth 3
  Start-Sleep -Milliseconds 500
}`;

/** Windows: one long-lived PowerShell loop printing a JSON line per sample. */
export function createWindowsMetricsSource(): MetricsSource {
  let child: ChildProcess | null = null;
  const diskKinds = new Map<string, Promise<DiskKind | null>>();
  let stopped = false;
  return {
    start(onSample) {
      stopped = false;
      const encoded = Buffer.from(WINDOWS_SCRIPT, "utf16le").toString("base64");
      const launch = () => {
        const proc = spawn(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-EncodedCommand",
            encoded,
          ],
          { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
        );
        child = proc;
        let buf = "";
        proc.stdout.on("data", (chunk: Buffer) => {
          buf += chunk.toString();
          let i;
          while ((i = buf.indexOf("\n")) >= 0) {
            const sample = parseWindowsLine(buf.slice(0, i).trim());
            buf = buf.slice(i + 1);
            if (sample) onSample(sample);
          }
        });
        // If the loop dies, restart it (unless we were asked to stop).
        proc.on("exit", () => {
          if (!stopped) setTimeout(launch, 3000);
        });
      };
      launch();
    },
    diskKindOf(file) {
      const letter = /^([a-z]):/i.exec(path.resolve(file))?.[1]?.toUpperCase();
      if (!letter) return Promise.resolve(null);
      const cached = diskKinds.get(letter);
      if (cached) return cached;
      // One query per drive letter; the letter comes from a resolved path, never free text.
      const script = `$d = Get-Partition -DriveLetter ${letter} | Get-Disk; $p = Get-PhysicalDisk | Where-Object DeviceId -eq $d.Number; "$($d.BusType)|$($p.MediaType)"`;
      const kind = new Promise<DiskKind | null>((resolve) => {
        execFile(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", script],
          { windowsHide: true, timeout: 15_000 },
          (err, stdout) => {
            if (err) return resolve(null);
            const [bus = "", media = ""] = String(stdout).trim().split("|");
            resolve(diskKindFrom(bus, media));
          },
        );
      });
      diskKinds.set(letter, kind);
      return kind;
    },
    stop() {
      stopped = true;
      child?.kill();
      child = null;
    },
  };
}

/**
 * CPU name and current clock from os.cpus(). Some systems report speed 0, or no CPUs at
 * all: that is "not reported" (null, shown as "—"), never 0 GHz.
 */
export function readNodeCpu(
  cpus: Pick<os.CpuInfo, "model" | "speed">[],
): Pick<RawSample, "cpuName" | "speedGhz"> {
  const cpu = cpus[0];
  const mhz = positive(cpu?.speed);
  return { cpuName: cpu?.model.trim() || null, speedGhz: mhz === null ? null : mhz / 1000 };
}

/** Logical processors: os.cpus() can come back empty, so fall back to the parallelism Node sees (≥ 1). */
export function countLogicalCores(listed: number, parallelism: () => number): number {
  return listed > 0 ? listed : Math.max(1, parallelism());
}

/** Anywhere else: CPU from os.cpus() deltas, uptime and model name; no GPU/disk/processes. */
export function createNodeMetricsSource(intervalMs = 1500): MetricsSource {
  let timer: ReturnType<typeof setInterval> | null = null;
  const times = () =>
    os.cpus().reduce(
      (t, c) => {
        const v = c.times;
        t.idle += v.idle;
        t.total += v.idle + v.user + v.nice + v.sys + v.irq;
        return t;
      },
      { idle: 0, total: 0 },
    );
  return {
    start(onSample) {
      let last = times();
      timer = setInterval(() => {
        const now = times();
        const total = now.total - last.total;
        const idle = now.idle - last.idle;
        last = now;
        onSample({
          ...emptySample(),
          cpuPercent: total > 0 ? Math.round((1 - idle / total) * 100) : null,
          ...readNodeCpu(os.cpus()),
          uptimeSeconds: positive(os.uptime()),
        });
      }, intervalMs);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

export interface MetricsMonitor {
  start(): void;
  stop(): void;
  latest(): Metrics | null;
  /** The type of the disk a file is on, when the source knows (Windows). */
  diskKindOf(file: string): Promise<DiskKind | null>;
  subscribe(listener: (m: Metrics) => void): () => void;
}

export interface MetricsMonitorOptions {
  source: MetricsSource;
  runtimeIds: string[];
  systemMemory?: () => { totalBytes: number; usedBytes: number };
  cores?: number;
  now?: () => Date;
}

const addNullable = (a: Num, b: Num): Num => (b === null ? a : (a ?? 0) + b);

/** Node's RAM figures, with the source's "in use" when it has one (never above the total). */
const withUsed = (m: { totalBytes: number; usedBytes: number }, used: Num | undefined) =>
  used == null ? m : { ...m, usedBytes: Math.min(m.totalBytes, used) };

/** Turns raw OS samples into API Metrics: RAM from Node, processes grouped per Runtime. */
export function createMetricsMonitor(opts: MetricsMonitorOptions): MetricsMonitor {
  const cores = opts.cores ?? countLogicalCores(os.cpus().length, os.availableParallelism);
  const mem =
    opts.systemMemory ??
    (() => ({ totalBytes: os.totalmem(), usedBytes: os.totalmem() - os.freemem() }));
  const now = opts.now ?? (() => new Date());
  const listeners = new Set<(m: Metrics) => void>();
  let last: Metrics | null = null;

  const toMetrics = (raw: RawSample): Metrics => {
    const usage = new Map<string, RuntimeUsage>(
      opts.runtimeIds.map((id) => [
        id,
        {
          runtimeId: id,
          processes: 0,
          cpuPercent: 0,
          memoryBytes: 0,
          gpuPercent: null,
          vramBytes: null,
        },
      ]),
    );
    const owner = assignRuntimes(raw.processes);
    raw.processes.forEach((p, i) => {
      const id = owner[i];
      const u = id ? usage.get(id) : undefined;
      if (!u) return;
      u.processes += 1;
      u.cpuPercent += p.cpuPercent / cores;
      u.memoryBytes += p.memoryBytes;
      u.gpuPercent = addNullable(u.gpuPercent, p.gpuPercent);
      u.vramBytes = addNullable(u.vramBytes, p.vramBytes);
    });
    return {
      at: now().toISOString(),
      cpu: {
        percent: raw.cpuPercent,
        cores,
        physicalCores: raw.physicalCores,
        name: raw.cpuName,
        speedGhz: raw.speedGhz,
        baseGhz: raw.baseGhz,
      },
      system: {
        processes: raw.processCount,
        threads: raw.threads,
        handles: raw.handles,
        uptimeSeconds: raw.uptimeSeconds,
      },
      ram: {
        ...withUsed(mem(), raw.ramUsedBytes),
        committedBytes: raw.committedBytes,
        commitLimitBytes: raw.commitLimitBytes,
        cachedBytes: raw.cachedBytes,
      },
      disk: {
        percent: raw.diskPercent,
        readBytesPerSec: raw.diskReadBps,
        writeBytesPerSec: raw.diskWriteBps,
      },
      network: { sendBytesPerSec: raw.netSendBps, receiveBytesPerSec: raw.netReceiveBps },
      gpu: {
        name: raw.gpuName,
        percent: raw.gpuPercent,
        vramTotalBytes: raw.vramTotalBytes,
        vramUsedBytes: raw.vramUsedBytes,
        sharedUsedBytes: raw.gpuSharedBytes,
        ...(raw.unifiedMemory && { unifiedMemory: true }),
      },
      runtimes: [...usage.values()].map((u) => ({
        ...u,
        cpuPercent: Math.round(u.cpuPercent * 10) / 10,
        gpuPercent: u.gpuPercent === null ? null : Math.min(100, u.gpuPercent),
      })),
    };
  };

  return {
    start() {
      opts.source.start((raw) => {
        const m = toMetrics(raw);
        last = m;
        for (const l of listeners) {
          try {
            l(m);
          } catch {
            /* a broken listener must not stop sampling */
          }
        }
      });
    },
    stop() {
      opts.source.stop();
      listeners.clear();
    },
    latest: () => last,
    diskKindOf: (file) => opts.source.diskKindOf?.(file) ?? Promise.resolve(null),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/**
 * Linux metrics (ADR-0019): /proc and /sys, nvidia-smi for NVIDIA, sysfs and fdinfo for AMD.
 * Intel GPUs stay "—". The parsers are pure, so every system's tests cover them; the source
 * below only reads files and keeps the previous counters to turn them into rates.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, readdir, readlink, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { DiskKind } from "@reator-llm-local/shared";
import {
  emptySample,
  readNodeCpu,
  runtimeOfProcess,
  type MetricsSource,
  type RawSample,
} from "./metrics.ts";

type Num = number | null;

const int = (s: string | undefined): Num => {
  if (s === undefined || s.trim() === "") return null;
  const n = Number(s.trim());
  return Number.isFinite(n) ? n : null;
};

/** The "cpu" line of /proc/stat: idle (with iowait) and total jiffies. */
export function parseProcStat(text: string): { idle: number; total: number } | null {
  const line = text.split("\n").find((l) => /^cpu\s/.test(l));
  if (!line) return null;
  const v = line.trim().split(/\s+/).slice(1, 9).map(Number);
  if (v.length < 4 || v.some((n) => !Number.isFinite(n))) return null;
  return { idle: v[3]! + (v[4] ?? 0), total: v.reduce((a, b) => a + b, 0) };
}

/** /proc/meminfo in bytes, by key ("MemTotal", "Committed_AS"…). */
export function parseMeminfo(text: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of text.split("\n")) {
    const m = /^(\w+(?:\(\w+\))?):\s+(\d+)(?:\s+kB)?/.exec(line);
    if (m) out.set(m[1]!, Number(m[2]) * (line.includes("kB") ? 1024 : 1));
  }
  return out;
}

/** Physical cores from /proc/cpuinfo: distinct (physical id, core id). Null when not listed (ARM). */
export function parsePhysicalCores(cpuinfo: string): Num {
  const cores = new Set<string>();
  let phys = "0";
  for (const line of cpuinfo.split("\n")) {
    const [k, v] = line.split(":").map((s) => s.trim());
    if (k === "physical id") phys = v ?? "0";
    if (k === "core id") cores.add(`${phys}/${v}`);
  }
  return cores.size > 0 ? cores.size : null;
}

export interface DiskCounters {
  readBytes: number;
  writeBytes: number;
  /** Milliseconds each disk spent doing I/O, by name. */
  busyMs: Map<string, number>;
}

/** /proc/diskstats for the given whole disks: sectors are always 512 bytes there. */
export function parseDiskstats(text: string, disks: ReadonlySet<string>): DiskCounters {
  const out: DiskCounters = { readBytes: 0, writeBytes: 0, busyMs: new Map() };
  for (const line of text.split("\n")) {
    const f = line.trim().split(/\s+/);
    if (f.length < 13 || !disks.has(f[2]!)) continue;
    out.readBytes += Number(f[5]) * 512;
    out.writeBytes += Number(f[9]) * 512;
    out.busyMs.set(f[2]!, Number(f[12]));
  }
  return out;
}

/** Bytes received and sent on every interface but loopback, from /proc/net/dev. */
export function parseNetDev(text: string): { rx: number; tx: number } {
  let rx = 0;
  let tx = 0;
  for (const line of text.split("\n")) {
    const i = line.indexOf(":");
    if (i < 0) continue;
    const name = line.slice(0, i).trim();
    if (name === "lo") continue;
    const f = line
      .slice(i + 1)
      .trim()
      .split(/\s+/)
      .map(Number);
    if (f.length < 9) continue;
    rx += f[0]!;
    tx += f[8]!;
  }
  return { rx, tx };
}

export interface PidStat {
  pid: number;
  /** Name of the executable, up to 15 characters. */
  comm: string;
  ppid: number;
  /** utime + stime, in clock ticks. */
  ticks: number;
  threads: number;
}

/** /proc/<pid>/stat. The name sits in parentheses and may hold spaces or ")". */
export function parsePidStat(text: string): PidStat | null {
  const open = text.indexOf("(");
  const close = text.lastIndexOf(")");
  if (open < 0 || close < open) return null;
  const f = text
    .slice(close + 2)
    .trim()
    .split(/\s+/);
  const pid = Number(text.slice(0, open));
  const ppid = Number(f[1]);
  const ticks = Number(f[11]) + Number(f[12]);
  const threads = Number(f[17]);
  if (![pid, ppid, ticks, threads].every(Number.isFinite)) return null;
  return { pid, comm: text.slice(open + 1, close), ppid, ticks, threads };
}

/** Private resident memory of a process (RssAnon) from /proc/<pid>/status. */
export function parseRssAnon(status: string): number {
  const m = /^RssAnon:\s+(\d+)\s+kB/m.exec(status);
  return m ? Number(m[1]) * 1024 : 0;
}

export interface NvidiaGpu {
  name: string;
  percent: Num;
  usedBytes: Num;
  totalBytes: Num;
}

const MIB = 1024 * 1024;

/**
 * `nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total
 * --format=csv,noheader,nounits`: the card with the most memory.
 */
export function parseNvidiaGpus(csv: string): NvidiaGpu | null {
  let best: NvidiaGpu | null = null;
  for (const line of csv.split("\n")) {
    const f = line.split(",").map((s) => s.trim());
    if (f.length < 4 || !f[0]) continue;
    const mb = (s: string | undefined) => {
      const n = int(s);
      return n === null ? null : n * MIB;
    };
    const gpu = { name: f[0], percent: int(f[1]), usedBytes: mb(f[2]), totalBytes: mb(f[3]) };
    if (!best || (gpu.totalBytes ?? 0) > (best.totalBytes ?? 0)) best = gpu;
  }
  return best;
}

/** `nvidia-smi --query-compute-apps=pid,used_memory --format=csv,noheader,nounits`: VRAM per pid. */
export function parseNvidiaApps(csv: string): Map<number, number> {
  const out = new Map<number, number>();
  for (const line of csv.split("\n")) {
    const [pid, mem] = line.split(",").map((s) => int(s));
    if (pid != null && mem != null) out.set(pid, (out.get(pid) ?? 0) + mem * MIB);
  }
  return out;
}

export interface DrmClient {
  driver: string;
  clientId: string;
  vramBytes: number;
  /** Nanoseconds the client kept each engine busy, summed. */
  engineNs: number;
}

const UNIT: Record<string, number> = { "": 1, KiB: 1024, MiB: MIB, GiB: 1024 * MIB };

/** One /proc/<pid>/fdinfo/<fd> of a GPU file (DRM usage stats); null for any other file. */
export function parseDrmFdinfo(text: string): DrmClient | null {
  const get = (k: string) => new RegExp(`^${k}:\\s*(.+)$`, "m").exec(text)?.[1]?.trim();
  const driver = get("drm-driver");
  const clientId = get("drm-client-id");
  if (!driver || !clientId) return null;
  const vram = /^drm-memory-vram:\s*(\d+)\s*(KiB|MiB|GiB)?$/m.exec(text);
  let engineNs = 0;
  for (const m of text.matchAll(/^drm-engine-[\w-]+:\s*(\d+)\s*ns$/gm)) engineNs += Number(m[1]);
  return {
    driver,
    clientId,
    vramBytes: vram ? Number(vram[1]) * (UNIT[vram[2] ?? ""] ?? 1) : 0,
    engineNs,
  };
}

/** The kind of a whole disk from its sysfs name and queue/rotational. */
export function diskKindFromSys(name: string, rotational: string | null): DiskKind | null {
  if (/^nvme/.test(name)) return "nvme";
  if (rotational?.trim() === "0") return "ssd";
  if (rotational?.trim() === "1") return "hdd";
  return null;
}

/** Major and minor of a Linux device number (glibc's encoding, as stat() returns it). */
export function devMajorMinor(dev: number): [number, number] {
  const high = Math.floor(dev / 2 ** 32);
  const low = dev % 2 ** 32;
  const major = ((low >>> 8) & 0xfff) | ((high & 0xfffff000) >>> 0);
  const minor = (low & 0xff) | ((low >>> 12) & 0xfff00);
  return [major, minor];
}

// ---- reading the system ----

const read = (file: string) => readFile(file, "utf8").catch(() => null);
const listDir = (dir: string) => readdir(dir).catch(() => [] as string[]);

/** Whole physical disks (not partitions, loop, RAM, zram or device-mapper volumes). */
async function physicalDisks(): Promise<Set<string>> {
  const out = new Set<string>();
  for (const name of await listDir("/sys/block")) {
    if (/^(loop|ram|zram|dm-|md)/.test(name)) continue;
    if (existsSync(`/sys/block/${name}/device`)) out.add(name);
  }
  return out;
}

interface AmdCard {
  dir: string;
  name: string | null;
}

/** The AMD card with the most VRAM, if any (vendor 0x1002). */
async function amdCard(): Promise<AmdCard | null> {
  let best: { card: AmdCard; total: number } | null = null;
  for (const c of await listDir("/sys/class/drm")) {
    if (!/^card\d+$/.test(c)) continue;
    const dir = `/sys/class/drm/${c}/device`;
    if ((await read(`${dir}/vendor`))?.trim() !== "0x1002") continue;
    const total = int((await read(`${dir}/mem_info_vram_total`)) ?? undefined) ?? 0;
    const name = (await read(`${dir}/product_name`))?.trim() || null;
    if (!best || total > best.total) best = { card: { dir, name }, total };
  }
  return best?.card ?? null;
}

/** An executable's full path on PATH, or null. */
function findOnPath(exe: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (dir && existsSync(path.join(dir, exe))) return path.join(dir, exe);
  }
  return null;
}

const run = (file: string, args: string[]) =>
  new Promise<string | null>((resolve) =>
    execFile(file, args, { timeout: 2000 }, (err, stdout) => resolve(err ? null : String(stdout))),
  );

/** GPU clients of a process, read from its open files (only processes of this user). */
async function drmClientsOf(pid: number): Promise<DrmClient[]> {
  const out = new Map<string, DrmClient>();
  for (const fd of await listDir(`/proc/${pid}/fd`)) {
    const target = await readlink(`/proc/${pid}/fd/${fd}`).catch(() => "");
    if (!target.startsWith("/dev/dri/")) continue;
    const info = await read(`/proc/${pid}/fdinfo/${fd}`);
    const client = info ? parseDrmFdinfo(info) : null;
    if (client) out.set(`${client.driver}/${client.clientId}`, client);
  }
  return [...out.values()];
}

/** Linux: files under /proc and /sys every `intervalMs`, plus nvidia-smi when there is one. */
export function createLinuxMetricsSource(intervalMs = 1500): MetricsSource {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = true;
  const hz = 100; // USER_HZ: clock ticks per second in /proc, the same on every Linux build.
  const diskKinds = new Map<string, Promise<DiskKind | null>>();

  return {
    start(onSample) {
      stopped = false;
      const fixed = (async () => {
        const cpuinfo = (await read("/proc/cpuinfo")) ?? "";
        const baseKhz = int(
          (await read("/sys/devices/system/cpu/cpu0/cpufreq/base_frequency")) ?? undefined,
        );
        return {
          physicalCores: parsePhysicalCores(cpuinfo),
          baseGhz: baseKhz && baseKhz > 0 ? baseKhz / 1e6 : null,
          disks: await physicalDisks(),
          amd: await amdCard(),
          nvidiaSmi: findOnPath("nvidia-smi"),
        };
      })();

      let prev: {
        at: number;
        cpu: { idle: number; total: number } | null;
        disk: DiskCounters;
        net: { rx: number; tx: number };
        ticks: Map<number, number>;
        gpuNs: Map<number, number>;
      } | null = null;

      const tick = async () => {
        const f = await fixed;
        const at = Date.now();
        const [statText, meminfo, diskText, netText, uptimeText, fileNr] = await Promise.all([
          read("/proc/stat"),
          read("/proc/meminfo"),
          read("/proc/diskstats"),
          read("/proc/net/dev"),
          read("/proc/uptime"),
          read("/proc/sys/fs/file-nr"),
        ]);
        const cpu = statText ? parseProcStat(statText) : null;
        const mem = parseMeminfo(meminfo ?? "");
        const disk = parseDiskstats(diskText ?? "", f.disks);
        const net = parseNetDev(netText ?? "");

        // Every process: counts, threads, and the Runtimes' own processes.
        let processCount = 0;
        let threads = 0;
        const ticks = new Map<number, number>();
        const runtimes: PidStat[] = [];
        for (const entry of await listDir("/proc")) {
          if (!/^\d+$/.test(entry)) continue;
          const s = await read(`/proc/${entry}/stat`);
          const ps = s ? parsePidStat(s) : null;
          if (!ps) continue;
          processCount += 1;
          threads += ps.threads;
          if (runtimeOfProcess(ps.comm) !== null) {
            runtimes.push(ps);
            ticks.set(ps.pid, ps.ticks);
          }
        }

        const elapsed = prev ? (at - prev.at) / 1000 : 0;
        const rate = (now: number, before: number | undefined) =>
          prev && elapsed > 0 && before !== undefined
            ? Math.max(0, (now - before) / elapsed)
            : null;

        // GPU: NVIDIA through nvidia-smi, AMD through sysfs; the rest stays "—".
        let gpu: Pick<
          RawSample,
          "gpuName" | "gpuPercent" | "vramUsedBytes" | "vramTotalBytes" | "gpuSharedBytes"
        > = {
          gpuName: null,
          gpuPercent: null,
          vramUsedBytes: null,
          vramTotalBytes: null,
          gpuSharedBytes: null,
        };
        let vramByPid = new Map<number, number>();
        const gpuNs = new Map<number, number>();
        const gpuPctByPid = new Map<number, number>();
        if (f.nvidiaSmi) {
          const [g, apps] = await Promise.all([
            run(f.nvidiaSmi, [
              "--query-gpu=name,utilization.gpu,memory.used,memory.total",
              "--format=csv,noheader,nounits",
            ]),
            runtimes.length > 0
              ? run(f.nvidiaSmi, [
                  "--query-compute-apps=pid,used_memory",
                  "--format=csv,noheader,nounits",
                ])
              : Promise.resolve(null),
          ]);
          const n = g ? parseNvidiaGpus(g) : null;
          if (n)
            gpu = {
              gpuName: n.name,
              gpuPercent: n.percent,
              vramUsedBytes: n.usedBytes,
              vramTotalBytes: n.totalBytes,
              gpuSharedBytes: null,
            };
          if (apps) vramByPid = parseNvidiaApps(apps);
        } else if (f.amd) {
          const v = async (file: string) => int((await read(`${f.amd!.dir}/${file}`)) ?? undefined);
          gpu = {
            gpuName: f.amd.name,
            gpuPercent: await v("gpu_busy_percent"),
            vramUsedBytes: await v("mem_info_vram_used"),
            vramTotalBytes: await v("mem_info_vram_total"),
            gpuSharedBytes: await v("mem_info_gtt_used"),
          };
          for (const p of runtimes) {
            const clients = (await drmClientsOf(p.pid)).filter((c) => c.driver === "amdgpu");
            if (clients.length === 0) continue;
            vramByPid.set(
              p.pid,
              clients.reduce((a, c) => a + c.vramBytes, 0),
            );
            const ns = clients.reduce((a, c) => a + c.engineNs, 0);
            gpuNs.set(p.pid, ns);
            const before = prev?.gpuNs.get(p.pid);
            if (before !== undefined && elapsed > 0) {
              gpuPctByPid.set(
                p.pid,
                Math.min(100, Math.max(0, ((ns - before) / (elapsed * 1e9)) * 100)),
              );
            }
          }
        }
        const hasGpu = gpu.gpuName !== null || gpu.vramTotalBytes !== null;

        const processes: RawSample["processes"] = [];
        for (const p of runtimes) {
          const status = await read(`/proc/${p.pid}/status`);
          const cpuRate = rate(p.ticks, prev?.ticks.get(p.pid));
          processes.push({
            name: p.comm,
            // Ticks per second / USER_HZ = cores in use; x100 = the "100 per core" scale.
            cpuPercent: cpuRate === null ? 0 : (cpuRate / hz) * 100,
            memoryBytes: status ? parseRssAnon(status) : 0,
            gpuPercent: gpuPctByPid.get(p.pid) ?? (hasGpu && f.amd ? 0 : null),
            vramBytes: vramByPid.get(p.pid) ?? (hasGpu ? 0 : null),
            pid: p.pid,
            parentPid: p.ppid,
          });
        }

        let diskPercent: Num = null;
        if (prev && elapsed > 0) {
          for (const [name, ms] of disk.busyMs) {
            const before = prev.disk.busyMs.get(name);
            if (before === undefined) continue;
            const pctBusy = Math.min(100, Math.max(0, ((ms - before) / (elapsed * 1000)) * 100));
            diskPercent = Math.max(diskPercent ?? 0, pctBusy);
          }
        }

        const cpuPercent =
          prev?.cpu && cpu && cpu.total > prev.cpu.total
            ? Math.round((1 - (cpu.idle - prev.cpu.idle) / (cpu.total - prev.cpu.total)) * 100)
            : null;
        const memVal = (k: string) => mem.get(k) ?? null;
        const sample: RawSample = {
          ...emptySample(),
          cpuPercent,
          ...readNodeCpu(os.cpus()),
          physicalCores: f.physicalCores,
          baseGhz: f.baseGhz,
          processCount,
          threads,
          handles: int(fileNr?.split(/\s+/)[0]),
          uptimeSeconds: int(uptimeText?.split(/\s+/)[0]),
          committedBytes: memVal("Committed_AS"),
          commitLimitBytes: memVal("CommitLimit"),
          cachedBytes: mem.has("Cached")
            ? (memVal("Cached") ?? 0) + (memVal("Buffers") ?? 0)
            : null,
          diskPercent,
          diskReadBps: rate(disk.readBytes, prev?.disk.readBytes),
          diskWriteBps: rate(disk.writeBytes, prev?.disk.writeBytes),
          netReceiveBps: rate(net.rx, prev?.net.rx),
          netSendBps: rate(net.tx, prev?.net.tx),
          ...gpu,
          processes,
        };
        prev = { at, cpu, disk, net, ticks, gpuNs };
        onSample(sample);
      };

      const loop = () => {
        if (stopped) return;
        tick()
          .catch(() => {
            /* one bad reading must not stop sampling */
          })
          .finally(() => {
            if (!stopped) timer = setTimeout(loop, intervalMs);
          });
      };
      loop();
    },
    diskKindOf(file) {
      const kind = (async (): Promise<DiskKind | null> => {
        const st = await stat(file).catch(() => null);
        if (!st) return null;
        const [major, minor] = devMajorMinor(st.dev);
        const key = `${major}:${minor}`;
        const cached = diskKinds.get(key);
        if (cached) return cached;
        const found = diskOfDevice(key);
        diskKinds.set(key, found);
        return found;
      })();
      return kind;
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

/** The kind of the disk under a block device: partitions and LVM/LUKS volumes lead to it. */
async function diskOfDevice(majMin: string, depth = 0): Promise<DiskKind | null> {
  if (depth > 4) return null;
  const dir = await realpath(`/sys/dev/block/${majMin}`).catch(() => null);
  if (!dir) return null;
  const disk = existsSync(`${dir}/partition`) ? path.dirname(dir) : dir;
  const name = path.basename(disk);
  // A device-mapper or RAID volume: the disk under its first member.
  const slaves = await listDir(`${disk}/slaves`);
  if (slaves.length > 0) {
    const dev = (await read(`/sys/class/block/${slaves[0]}/dev`))?.trim();
    return dev ? diskOfDevice(dev, depth + 1) : null;
  }
  return diskKindFromSys(name, await read(`${disk}/queue/rotational`));
}

/**
 * macOS metrics (ADR-0019): short commands every 2.5 s (ps, vm_stat, netstat, ioreg), none
 * of which needs an administrator. The parsers are pure, so every system's tests cover them.
 */
import { execFile } from "node:child_process";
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

export interface MacProcess {
  pid: number;
  ppid: number;
  /** %CPU as ps reports it: 100 per fully used core. */
  cpuPercent: number;
  rssBytes: number;
  /** File name of the executable. */
  name: string;
}

/** `ps -axo pid=,ppid=,pcpu=,rss=,comm=`: comm is the executable's path and may hold spaces. */
export function parsePsProcesses(text: string): MacProcess[] {
  const out: MacProcess[] = [];
  for (const line of text.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    out.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      cpuPercent: Number(m[3]),
      rssBytes: Number(m[4]) * 1024,
      name: path.posix.basename(m[5]!),
    });
  }
  return out;
}

/**
 * `vm_stat`: memory in use the way Activity Monitor counts it (app memory + wired +
 * compressed) and the file cache. Null when the page size isn't there.
 */
export function parseVmStat(text: string): { usedBytes: number; cachedBytes: number } | null {
  const size = /page size of (\d+) bytes/.exec(text);
  if (!size) return null;
  const page = Number(size[1]);
  const v = (label: string) => {
    const m = new RegExp(`^"?${label}"?:\\s+(\\d+)`, "m").exec(text);
    return m ? Number(m[1]) : 0;
  };
  const app = Math.max(0, v("Anonymous pages") - v("Pages purgeable"));
  const used = app + v("Pages wired down") + v("Pages occupied by compressor");
  return { usedBytes: used * page, cachedBytes: v("File-backed pages") * page };
}

/**
 * `netstat -ibn`: bytes in and out of every interface but loopback, counted once (the
 * "<Link#n>" row). The address column may be empty, so the numbers are read from the end.
 */
export function parseNetstat(text: string): { rx: number; tx: number } {
  let rx = 0;
  let tx = 0;
  const seen = new Set<string>();
  for (const line of text.split("\n")) {
    const f = line.trim().split(/\s+/);
    if (f.length < 8 || !f[2]?.startsWith("<Link#")) continue;
    const name = f[0]!;
    if (name.startsWith("lo") || seen.has(name)) continue;
    seen.add(name);
    const ibytes = Number(f[f.length - 5]);
    const obytes = Number(f[f.length - 2]);
    if (Number.isFinite(ibytes)) rx += ibytes;
    if (Number.isFinite(obytes)) tx += obytes;
  }
  return { rx, tx };
}

/** `ioreg -r -c IOBlockStorageDriver -k Statistics`: bytes and busy time of every disk, summed. */
export function parseIoregStorage(text: string): {
  readBytes: number;
  writeBytes: number;
  busyNs: number;
} {
  const sum = (key: string) => {
    let total = 0;
    for (const m of text.matchAll(new RegExp(`"${key.replace(/[()]/g, "\\$&")}"=(\\d+)`, "g")))
      total += Number(m[1]);
    return total;
  };
  return {
    readBytes: sum("Bytes (Read)"),
    writeBytes: sum("Bytes (Write)"),
    busyNs: sum("Total Time (Read)") + sum("Total Time (Write)"),
  };
}

/**
 * `ioreg -r -d 1 -c IOAccelerator`: the GPU's name, how busy it is and the memory it uses.
 * On Apple Silicon that memory is part of the RAM; its limit is metalLimitBytes (ADR-0020).
 */
export function parseIoregGpu(
  text: string,
): { name: string | null; percent: Num; usedBytes: Num } | null {
  const util = /"Device Utilization %"=(\d+)/.exec(text);
  if (!util) return null;
  const used = /"In use system memory"=(\d+)/.exec(text) ?? /"vramUsedBytes"=(\d+)/.exec(text);
  const name = /"model"\s*=\s*"([^"]+)"/.exec(text) ?? /"model"\s*=\s*<"([^"]+)">/.exec(text);
  return {
    name: name?.[1] ?? null,
    percent: Math.min(100, Number(util[1])),
    usedBytes: used ? Number(used[1]) : null,
  };
}

/**
 * How much of the RAM Metal lets the GPU take: the limit the user set
 * (`iogpu.wired_limit_mb`), else the system's own, which Apple doesn't document: measured by
 * others as 2/3 of the RAM up to 36 GB and 3/4 above.
 */
export function metalLimitBytes(ramBytes: number, wiredLimitMb: string | null): number {
  const mb = Number(wiredLimitMb?.trim());
  if (Number.isFinite(mb) && mb > 0) return Math.min(ramBytes, mb * 1024 ** 2);
  return Math.floor(ramBytes <= 36 * 1024 ** 3 ? (ramBytes * 2) / 3 : (ramBytes * 3) / 4);
}

/** `diskutil info -plist <device>`: NVMe for PCIe/Apple Fabric/NVMe, else SSD or HDD. */
export function diskKindFromDiskutil(plist: string): DiskKind | null {
  const str = (k: string) =>
    new RegExp(`<key>${k}</key>\\s*<string>([^<]*)</string>`).exec(plist)?.[1];
  const bool = (k: string) => new RegExp(`<key>${k}</key>\\s*<(true|false)/>`).exec(plist)?.[1];
  const protocol = str("BusProtocol") ?? "";
  if (/pci|fabric|nvme/i.test(protocol)) return "nvme";
  const solid = bool("SolidState");
  if (solid === "true") return "ssd";
  if (solid === "false") return "hdd";
  return null;
}

/** `df -P <file>`: the device the file lives on (/dev/disk3s1s1). */
export function deviceFromDf(text: string): string | null {
  const line = text.trim().split("\n")[1];
  const dev = line?.split(/\s+/)[0];
  return dev?.startsWith("/dev/") ? dev : null;
}

// ---- reading the system ----

const run = (file: string, args: string[]) =>
  new Promise<string | null>((resolve) =>
    execFile(file, args, { timeout: 2000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) =>
      resolve(err ? null : String(stdout)),
    ),
  );

const cpuTimes = () =>
  os.cpus().reduce(
    (t, c) => {
      const v = c.times;
      t.idle += v.idle;
      t.total += v.idle + v.user + v.nice + v.sys + v.irq;
      return t;
    },
    { idle: 0, total: 0 },
  );

/** macOS: short commands every `intervalMs` (2.5 s: each one costs a process). */
export function createMacMetricsSource(intervalMs = 2500): MetricsSource {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = true;
  const diskKinds = new Map<string, Promise<DiskKind | null>>();
  // Apple Silicon's os.cpus() speed is not a clock; Intel Macs report it.
  const appleSilicon = process.arch === "arm64";

  return {
    start(onSample) {
      stopped = false;
      const fixed = (async () => {
        const [phys, hz, wired] = await Promise.all([
          run("/usr/sbin/sysctl", ["-n", "hw.physicalcpu"]),
          appleSilicon ? Promise.resolve(null) : run("/usr/sbin/sysctl", ["-n", "hw.cpufrequency"]),
          appleSilicon
            ? run("/usr/sbin/sysctl", ["-n", "iogpu.wired_limit_mb"])
            : Promise.resolve(null),
        ]);
        const p = Number(phys?.trim());
        const f = Number(hz?.trim());
        return {
          physicalCores: Number.isFinite(p) && p > 0 ? p : null,
          baseGhz: Number.isFinite(f) && f > 0 ? f / 1e9 : null,
          gpuLimitBytes: appleSilicon ? metalLimitBytes(os.totalmem(), wired) : null,
        };
      })();

      let prev: {
        at: number;
        cpu: { idle: number; total: number };
        disk: { readBytes: number; writeBytes: number; busyNs: number } | null;
        net: { rx: number; tx: number } | null;
      } | null = null;

      const tick = async () => {
        const f = await fixed;
        const at = Date.now();
        const cpu = cpuTimes();
        const [ps, vm, netstat, storage, accel] = await Promise.all([
          run("/bin/ps", ["-axo", "pid=,ppid=,pcpu=,rss=,comm="]),
          run("/usr/bin/vm_stat", []),
          run("/usr/sbin/netstat", ["-ibn"]),
          run("/usr/sbin/ioreg", ["-r", "-c", "IOBlockStorageDriver", "-k", "Statistics"]),
          run("/usr/sbin/ioreg", ["-r", "-d", "1", "-c", "IOAccelerator"]),
        ]);
        const all = ps ? parsePsProcesses(ps) : [];
        const mem = vm ? parseVmStat(vm) : null;
        const net = netstat ? parseNetstat(netstat) : null;
        const disk = storage ? parseIoregStorage(storage) : null;
        const gpu = accel ? parseIoregGpu(accel) : null;

        const elapsed = prev ? (at - prev.at) / 1000 : 0;
        const rate = (now: number | undefined, before: number | undefined) =>
          prev && elapsed > 0 && now !== undefined && before !== undefined
            ? Math.max(0, (now - before) / elapsed)
            : null;
        const cpuPercent =
          prev && cpu.total > prev.cpu.total
            ? Math.round((1 - (cpu.idle - prev.cpu.idle) / (cpu.total - prev.cpu.total)) * 100)
            : null;
        const busy = rate(disk?.busyNs, prev?.disk?.busyNs);

        const sample: RawSample = {
          ...emptySample(),
          cpuPercent,
          ...readNodeCpu(os.cpus()),
          ...(appleSilicon && { speedGhz: null }),
          physicalCores: f.physicalCores,
          baseGhz: f.baseGhz,
          processCount: ps ? all.length : null,
          uptimeSeconds: os.uptime() > 0 ? os.uptime() : null,
          ramUsedBytes: mem?.usedBytes ?? null,
          cachedBytes: mem?.cachedBytes ?? null,
          diskPercent: busy === null ? null : Math.min(100, (busy / 1e9) * 100),
          diskReadBps: rate(disk?.readBytes, prev?.disk?.readBytes),
          diskWriteBps: rate(disk?.writeBytes, prev?.disk?.writeBytes),
          netReceiveBps: rate(net?.rx, prev?.net?.rx),
          netSendBps: rate(net?.tx, prev?.net?.tx),
          gpuName: gpu?.name ?? null,
          gpuPercent: gpu?.percent ?? null,
          vramUsedBytes: gpu?.usedBytes ?? null,
          vramTotalBytes: f.gpuLimitBytes,
          ...(appleSilicon && { unifiedMemory: true }),
          processes: all
            .filter((p) => runtimeOfProcess(p.name) !== null)
            .map((p) => ({
              name: p.name,
              cpuPercent: p.cpuPercent,
              memoryBytes: p.rssBytes,
              gpuPercent: null,
              vramBytes: null,
              pid: p.pid,
              parentPid: p.ppid,
            })),
        };
        prev = { at, cpu, disk, net };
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
      return (async () => {
        const dev = deviceFromDf((await run("/bin/df", ["-P", file])) ?? "");
        if (!dev) return null;
        const cached = diskKinds.get(dev);
        if (cached) return cached;
        const kind = run("/usr/sbin/diskutil", ["info", "-plist", dev]).then((p) =>
          p ? diskKindFromDiskutil(p) : null,
        );
        diskKinds.set(dev, kind);
        return kind;
      })();
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

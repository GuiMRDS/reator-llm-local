import { describe, expect, it } from "vitest";
import {
  devMajorMinor,
  diskKindFromSys,
  parseDiskstats,
  parseDrmFdinfo,
  parseMeminfo,
  parseNetDev,
  parseNvidiaApps,
  parseNvidiaGpus,
  parsePhysicalCores,
  parsePidStat,
  parseProcStat,
  parseRssAnon,
} from "../src/metrics-linux.ts";
import {
  deviceFromDf,
  diskKindFromDiskutil,
  metalLimitBytes,
  parseIoregGpu,
  parseIoregStorage,
  parseNetstat,
  parsePsProcesses,
  parseVmStat,
} from "../src/metrics-macos.ts";
import {
  createMetricsMonitor,
  emptySample,
  runtimeOfProcess,
  type MetricsSource,
} from "../src/metrics.ts";

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;

describe("Linux metrics parsers (real outputs)", () => {
  it("/proc/stat: idle counts iowait, total the first eight fields", () => {
    const text = "cpu  100 5 50 800 20 3 2 0 0 0\ncpu0 50 2 25 400 10 1 1 0 0 0\nintr 1";
    expect(parseProcStat(text)).toEqual({ idle: 820, total: 980 });
    expect(parseProcStat("garbage")).toBeNull();
  });

  it("/proc/meminfo in bytes", () => {
    const m = parseMeminfo(
      "MemTotal:       16303032 kB\nCached:          4000000 kB\nCommitted_AS:   9000000 kB\nHugePages_Total:       0\n",
    );
    expect(m.get("MemTotal")).toBe(16303032 * 1024);
    expect(m.get("Committed_AS")).toBe(9000000 * 1024);
    expect(m.get("HugePages_Total")).toBe(0);
  });

  it("physical cores: distinct (physical id, core id); none listed is null", () => {
    const block = (phys: number, core: number) =>
      `processor\t: 0\nmodel name\t: AMD Ryzen 7\nphysical id\t: ${phys}\ncore id\t\t: ${core}\n\n`;
    // 2 threads per core on 2 cores, two sockets: 4 cores.
    expect(
      parsePhysicalCores(block(0, 0) + block(0, 0) + block(0, 1) + block(1, 0) + block(1, 1)),
    ).toBe(4);
    expect(parsePhysicalCores("processor\t: 0\nBogoMIPS\t: 48.00\n")).toBeNull();
  });

  it("/proc/diskstats: whole disks only, 512-byte sectors, busy ms", () => {
    const text = [
      " 259       0 nvme0n1 1000 0 2000 300 500 0 4000 600 0 700 900 0 0 0 0",
      " 259       1 nvme0n1p1 10 0 20 3 5 0 40 6 0 7 9 0 0 0 0",
      "   7       0 loop0 1 0 8 0 0 0 0 0 0 1 0 0 0 0 0",
      "   8       0 sda 10 0 100 0 10 0 200 0 0 50 0",
    ].join("\n");
    const d = parseDiskstats(text, new Set(["nvme0n1", "sda"]));
    expect(d.readBytes).toBe((2000 + 100) * 512);
    expect(d.writeBytes).toBe((4000 + 200) * 512);
    expect(d.busyMs).toEqual(
      new Map([
        ["nvme0n1", 700],
        ["sda", 50],
      ]),
    );
  });

  it("/proc/net/dev: every interface but loopback", () => {
    const text = [
      "Inter-|   Receive                                                |  Transmit",
      " face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed",
      "    lo: 5000      50    0    0    0     0          0         0     5000      50    0    0    0     0       0          0",
      "  eth0: 1000      10    0    0    0     0          0         0      300       3    0    0    0     0       0          0",
      "wlan0: 200      2    0    0    0     0          0         0      100       1    0    0    0     0       0          0",
    ].join("\n");
    expect(parseNetDev(text)).toEqual({ rx: 1200, tx: 400 });
  });

  it("/proc/<pid>/stat: names with spaces and parentheses", () => {
    const rest = "S 1 1234 1234 0 -1 4194560 100 0 0 0 250 50 0 0 20 0 12 0 5000 100000 2000";
    expect(parsePidStat(`4321 (ollama) ${rest}`)).toEqual({
      pid: 4321,
      comm: "ollama",
      ppid: 1,
      ticks: 300,
      threads: 12,
    });
    expect(parsePidStat(`99 (my (odd) name) ${rest}`)?.comm).toBe("my (odd) name");
    expect(parsePidStat("nonsense")).toBeNull();
  });

  it("RssAnon from /proc/<pid>/status", () => {
    expect(parseRssAnon("Name:\tollama\nRssAnon:\t  204800 kB\nRssFile:\t 1000 kB\n")).toBe(
      204800 * 1024,
    );
    expect(parseRssAnon("Name:\tkthreadd\n")).toBe(0);
  });

  it("nvidia-smi: the card with the most memory, and VRAM per pid", () => {
    const gpus = "NVIDIA GeForce GT 1030, 3, 120, 2048\nNVIDIA GeForce RTX 4070, 87, 6012, 12282\n";
    expect(parseNvidiaGpus(gpus)).toEqual({
      name: "NVIDIA GeForce RTX 4070",
      percent: 87,
      usedBytes: 6012 * MiB,
      totalBytes: 12282 * MiB,
    });
    expect(parseNvidiaGpus("NVIDIA A2, [N/A], 10, 16000")?.percent).toBeNull();
    expect(parseNvidiaGpus("")).toBeNull();
    expect(parseNvidiaApps("4321, 5400\n4400, 300\n4321, 100\n")).toEqual(
      new Map([
        [4321, 5500 * MiB],
        [4400, 300 * MiB],
      ]),
    );
  });

  it("DRM fdinfo (amdgpu): VRAM and busy time; other files are not GPU clients", () => {
    const info = [
      "pos:\t0",
      "flags:\t02100002",
      "drm-driver:\tamdgpu",
      "drm-client-id:\t42",
      "drm-memory-vram:\t5242880 KiB",
      "drm-memory-gtt:\t2048 KiB",
      "drm-engine-gfx:\t1500000000 ns",
      "drm-engine-compute:\t500000000 ns",
    ].join("\n");
    expect(parseDrmFdinfo(info)).toEqual({
      driver: "amdgpu",
      clientId: "42",
      vramBytes: 5 * GiB,
      engineNs: 2_000_000_000,
    });
    expect(parseDrmFdinfo("pos:\t0\nflags:\t02\n")).toBeNull();
  });

  it("disk kind from sysfs", () => {
    expect(diskKindFromSys("nvme0n1", "0\n")).toBe("nvme");
    expect(diskKindFromSys("sda", "0\n")).toBe("ssd");
    expect(diskKindFromSys("sdb", "1\n")).toBe("hdd");
    expect(diskKindFromSys("vda", null)).toBeNull();
  });

  it("major and minor of a device number", () => {
    expect(devMajorMinor(259 * 256 + 2)).toEqual([259, 2]); // nvme0n1p2
    expect(devMajorMinor(8 * 256 + 1)).toEqual([8, 1]); // sda1
    // Minors above 255 live in the high bits: 259:300.
    expect(devMajorMinor((300 & 0xff) | (259 << 8) | ((300 & ~0xff) << 12))).toEqual([259, 300]);
  });
});

describe("macOS metrics parsers (real outputs)", () => {
  it("ps: executables with spaces, file name only", () => {
    const text = [
      "    1     0   0.0  12000 /sbin/launchd",
      "  812     1  12.5 204800 /Applications/LM Studio.app/Contents/MacOS/LM Studio",
      "  900     1 150.2 5242880 /opt/homebrew/opt/ollama/bin/ollama",
    ].join("\n");
    const ps = parsePsProcesses(text);
    expect(ps).toHaveLength(3);
    expect(ps[1]).toEqual({
      pid: 812,
      ppid: 1,
      cpuPercent: 12.5,
      rssBytes: 204800 * 1024,
      name: "LM Studio",
    });
    expect(ps.filter((p) => runtimeOfProcess(p.name) !== null).map((p) => p.pid)).toEqual([
      812, 900,
    ]);
  });

  it("vm_stat: app memory + wired + compressed, and the file cache", () => {
    const text = [
      "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
      "Pages free:                               10000.",
      "Pages active:                            200000.",
      "Pages inactive:                          190000.",
      "Pages wired down:                         50000.",
      '"Translation faults":                  999999.',
      "Pages purgeable:                           5000.",
      "File-backed pages:                       120000.",
      "Anonymous pages:                         270000.",
      "Pages occupied by compressor:             30000.",
    ].join("\n");
    expect(parseVmStat(text)).toEqual({
      usedBytes: (270000 - 5000 + 50000 + 30000) * 16384,
      cachedBytes: 120000 * 16384,
    });
    expect(parseVmStat("nothing")).toBeNull();
  });

  it("netstat -ibn: one Link row per interface, loopback left out, empty address allowed", () => {
    const text = [
      "Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll",
      "lo0        16384 <Link#1>                         5000     0    900000     5000     0    900000     0",
      "lo0        16384 127           127.0.0.1          5000     -    900000     5000     -    900000     -",
      "en0        1500  <Link#11>   a4:83:e7:00:00:01   9000     0   7000000     4000     0    300000     0",
      "en0        1500  192.168.1     192.168.1.20       9000     -   7000000     4000     -    300000     -",
      "utun0      1380  <Link#20>                          10     0       800       12     0      1200     0",
    ].join("\n");
    expect(parseNetstat(text)).toEqual({ rx: 7000800, tx: 301200 });
  });

  it("ioreg storage: bytes and busy time summed over disks", () => {
    const text = [
      '    |   "Statistics" = {"Operations (Write)"=10,"Bytes (Read)"=4096000,"Total Time (Read)"=2000000,"Bytes (Write)"=1024,"Total Time (Write)"=500000}',
      '    |   "Statistics" = {"Bytes (Read)"=1000,"Bytes (Write)"=2000,"Total Time (Read)"=100,"Total Time (Write)"=200}',
    ].join("\n");
    expect(parseIoregStorage(text)).toEqual({
      readBytes: 4097000,
      writeBytes: 3024,
      busyNs: 2500300,
    });
  });

  it("ioreg GPU: Apple Silicon's utilization and shared memory in use", () => {
    const text = [
      "+-o AGXAcceleratorG14X  <class AGXAcceleratorG14X, id 0x1000005a1, registered, matched, active, busy 0 (0 ms), retain 82>",
      '    "model" = "Apple M2 Pro"',
      '    "PerformanceStatistics" = {"In use system memory"=4294967296,"Alloc system memory"=6000000000,"Device Utilization %"=37,"Renderer Utilization %"=35}',
    ].join("\n");
    expect(parseIoregGpu(text)).toEqual({ name: "Apple M2 Pro", percent: 37, usedBytes: 4 * GiB });
    expect(parseIoregGpu("no accelerator here")).toBeNull();
  });

  it("Metal's limit: 2/3 of the RAM up to 36 GB, 3/4 above, or what the user set", () => {
    expect(metalLimitBytes(24 * GiB, "0\n")).toBe(16 * GiB);
    expect(metalLimitBytes(36 * GiB, null)).toBe(24 * GiB);
    expect(metalLimitBytes(64 * GiB, "0")).toBe(48 * GiB);
    expect(metalLimitBytes(64 * GiB, "57344\n")).toBe(56 * GiB);
    expect(metalLimitBytes(16 * GiB, "999999")).toBe(16 * GiB);
  });

  it("diskutil: Apple Fabric and PCIe are NVMe, else SolidState decides", () => {
    const plist = (protocol: string, solid: "true" | "false") =>
      `<dict><key>BusProtocol</key><string>${protocol}</string><key>SolidState</key><${solid}/></dict>`;
    expect(diskKindFromDiskutil(plist("Apple Fabric", "true"))).toBe("nvme");
    expect(diskKindFromDiskutil(plist("PCI-Express", "true"))).toBe("nvme");
    expect(diskKindFromDiskutil(plist("USB", "true"))).toBe("ssd");
    expect(diskKindFromDiskutil(plist("SATA", "false"))).toBe("hdd");
    expect(diskKindFromDiskutil("<dict/>")).toBeNull();
  });

  it("df -P: the device of a file", () => {
    expect(
      deviceFromDf(
        "Filesystem     512-blocks      Used Available Capacity  Mounted on\n/dev/disk3s1s1  965595304  20000000 500000000     4%    /\n",
      ),
    ).toBe("/dev/disk3s1s1");
    expect(
      deviceFromDf("Filesystem 512-blocks\nmap auto_home 0 0 0 100% /System/Volumes/Data/home\n"),
    ).toBeNull();
  });
});

describe("the source's RAM in use", () => {
  it("replaces Node's figure when the source has one, never above the total", () => {
    let emit: ((s: ReturnType<typeof emptySample>) => void) | null = null;
    const source: MetricsSource = { start: (cb) => (emit = cb), stop: () => (emit = null) };
    const m = createMetricsMonitor({
      source,
      runtimeIds: [],
      systemMemory: () => ({ totalBytes: 16 * GiB, usedBytes: 15 * GiB }),
      cores: 8,
    });
    m.start();
    emit!({ ...emptySample(), ramUsedBytes: 9 * GiB });
    expect(m.latest()?.ram.usedBytes).toBe(9 * GiB);
    emit!({ ...emptySample(), ramUsedBytes: 40 * GiB });
    expect(m.latest()?.ram.usedBytes).toBe(16 * GiB);
    emit!(emptySample());
    expect(m.latest()?.ram.usedBytes).toBe(15 * GiB);
  });

  it("LM Studio's Linux executable counts as LM Studio", () => {
    expect(runtimeOfProcess("lm-studio")).toBe("lmstudio");
  });
});

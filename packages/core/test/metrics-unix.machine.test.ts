import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLinuxMetricsSource } from "../src/metrics-linux.ts";
import { createMacMetricsSource } from "../src/metrics-macos.ts";
import type { MetricsSource, RawSample } from "../src/metrics.ts";

const unix = process.platform === "linux" || process.platform === "darwin";

/** The second sample: rates need two readings. */
function secondSample(source: MetricsSource, timeoutMs = 15_000): Promise<RawSample> {
  return new Promise((resolve, reject) => {
    let n = 0;
    const timer = setTimeout(() => {
      source.stop();
      reject(new Error("no second sample"));
    }, timeoutMs);
    source.start((s) => {
      n += 1;
      if (n === 2) {
        clearTimeout(timer);
        source.stop();
        resolve(s);
      }
    });
  });
}

describe.runIf(unix)("this machine's metrics source (Linux/macOS)", () => {
  let dir = "";
  let fake: ChildProcess | null = null;

  beforeAll(() => {
    // A stand-in Runtime named "ollama". On Linux a shell script: the system names a process
    // after the file it ran, while recent Node versions rename their own main thread. On macOS
    // a copy of Node, since ps names a script after its interpreter.
    dir = mkdtempSync(path.join(os.tmpdir(), "reator-metrics-"));
    const exe = path.join(dir, "ollama");
    if (process.platform === "linux") {
      writeFileSync(exe, "#!/bin/sh\nwhile :; do sleep 1; done\n");
      chmodSync(exe, 0o755);
      fake = spawn(exe, [], { stdio: "ignore" });
    } else {
      copyFileSync(process.execPath, exe);
      chmodSync(exe, 0o755);
      fake = spawn(exe, ["-e", "setTimeout(() => {}, 60_000)"], { stdio: "ignore" });
    }
  });

  afterAll(() => {
    fake?.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });

  it("reports CPU, uptime, network and the Runtime's own process", async () => {
    const source =
      process.platform === "linux" ? createLinuxMetricsSource(500) : createMacMetricsSource(1000);
    const s = await secondSample(source);
    expect(s.cpuPercent).toEqual(expect.any(Number));
    expect(s.uptimeSeconds).toBeGreaterThan(0);
    expect(s.processCount).toBeGreaterThan(1);
    expect(s.netReceiveBps).toEqual(expect.any(Number));
    expect(s.diskReadBps).toEqual(expect.any(Number));
    const own = s.processes.find((p) => p.pid === fake!.pid);
    const named =
      process.platform === "linux"
        ? readFileSync(`/proc/${fake!.pid}/stat`, "utf8").slice(0, 60)
        : "";
    expect(own, `${JSON.stringify(s.processes)} ${named}`).toMatchObject({
      name: "ollama",
      parentPid: process.pid,
    });
    expect(own!.memoryBytes).toBeGreaterThan(0);
    if (process.platform === "darwin") expect(s.ramUsedBytes).toBeGreaterThan(0);
    if (process.platform === "linux") expect(s.committedBytes).toBeGreaterThan(0);
  }, 20_000);

  it("knows the kind of the disk this test runs from, or says it doesn't", async () => {
    const source =
      process.platform === "linux" ? createLinuxMetricsSource() : createMacMetricsSource();
    const kind = await source.diskKindOf!(process.cwd());
    expect([null, "nvme", "ssd", "hdd"]).toContain(kind);
  });
});

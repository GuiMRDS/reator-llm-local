// The real runner on Linux and macOS (ADR-0019): a Runtime outlives the Daemon and writes to
// files, never to a pipe; processes are ended by the full path of what they run.
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createNodeCommandRunner } from "../src/command-runner.ts";
import { serviceFromCgroup } from "../src/unix-processes.ts";

const node = process.execPath;
/** Arguments that keep a Node copy running for a minute. */
const WAIT = ["-e", "setTimeout(() => {}, 60_000)"];
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/**
 * Waits until `pid` runs `exe`: right after spawn the child is still a copy of this Node
 * process for an instant, before it becomes the program asked for.
 */
const waitRuns = async (pid: number, exe: string, ms = 5000) => {
  const end = Date.now() + ms;
  const want = realpathSync(exe);
  while (Date.now() < end) {
    let runs = "";
    try {
      runs =
        process.platform === "linux"
          ? readlinkSync(`/proc/${pid}/exe`)
          : execFileSync("ps", ["-p", String(pid), "-o", "comm="])
              .toString()
              .trim();
    } catch {
      // not there yet
    }
    if (runs && realpathSync(runs) === want) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`${pid} never ran ${exe}`);
};
/** What a Runtime that ended said, for a failed expectation. */
const howItEnded = async (exited: Promise<{ code: number | null; stderrTail: string }>) =>
  JSON.stringify(
    await Promise.race([exited, new Promise((r) => setTimeout(() => r("running"), 200))]),
  );
const waitGone = async (pid: number, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end && alive(pid)) await new Promise((r) => setTimeout(r, 50));
  return !alive(pid);
};

describe.runIf(process.platform !== "win32")(
  "NodeCommandRunner on Linux/macOS (real processes)",
  () => {
    let dir: string;
    /**
     * A Runtime of our own: a copy of Node at a path nothing else runs. (Not `sleep`: on some
     * systems it is one multi-call program that refuses to run under another name.)
     */
    let fake: string;

    beforeAll(() => {
      dir = mkdtempSync(path.join(os.tmpdir(), "reator-runner-"));
      fake = path.join(dir, "fake-runtime");
      copyFileSync(node, fake);
      chmodSync(fake, 0o755);
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    it("writes the Runtime's output to private log files and keeps its exit code", async () => {
      const runner = createNodeCommandRunner([node], () => [], path.join(dir, "logs"));
      const child = await runner.spawn(
        node,
        ["-e", "console.log('to stdout'); console.error('to stderr'); process.exit(3)"],
        { logName: "probe" },
      );
      const { code, stderrTail } = await child.exited;
      expect(code).toBe(3);
      expect(stderrTail).toContain("to stderr");
      const log = runner.logFile(node, "probe");
      expect(readFileSync(log.replace(/\.stderr\.log$/, ".stdout.log"), "utf8")).toContain(
        "to stdout",
      );
      expect(
        execFileSync("stat", [process.platform === "darwin" ? "-f%Lp" : "-c%a", log])
          .toString()
          .trim(),
      ).toBe("600");
    });

    it("leads its own process group, and killTree ends the whole group", async () => {
      const runner = createNodeCommandRunner([node], () => [], path.join(dir, "logs"));
      // The Runtime starts a child of its own, like Ollama's runners.
      const child = await runner.spawn(node, [
        "-e",
        "require('child_process').spawn(process.execPath, ['-e','setTimeout(()=>{},60000)'], {stdio:'inherit'}); console.error('ready'); setTimeout(()=>{},60000)",
      ]);
      const pid = child.pid!;
      const pgid = Number(
        execFileSync("ps", ["-o", "pgid=", "-p", String(pid)])
          .toString()
          .trim(),
      );
      expect(pgid).toBe(pid);
      await new Promise((r) => setTimeout(r, 500));
      const members = execFileSync("ps", ["-A", "-o", "pid=,pgid="])
        .toString()
        .split("\n")
        .map((l) => l.trim().split(/\s+/).map(Number))
        .filter(([, g]) => g === pid)
        .map(([p]) => p!);
      expect(members.length).toBeGreaterThanOrEqual(2);
      await runner.killTree(pid);
      for (const m of members) expect(await waitGone(m)).toBe(true);
    });

    it("outlives the process that started it, and doesn't die when its output has nowhere to go", async () => {
      // A stand-in Daemon: starts the Runtime through the runner, prints its pid and dies.
      const script = path.join(dir, "daemon.mjs");
      const runnerUrl = new URL("../src/command-runner.ts", import.meta.url).href;
      writeFileSync(
        script,
        `import { createNodeCommandRunner } from ${JSON.stringify(runnerUrl)};
const r = createNodeCommandRunner([process.execPath], () => [], ${JSON.stringify(path.join(dir, "logs"))});
const c = await r.spawn(process.execPath, ["-e", "setInterval(() => console.error('still here'), 100)"], { logName: "orphan" });
console.log(c.pid);
process.exit(0);`,
      );
      const daemon = spawn(node, [script], { stdio: ["ignore", "pipe", "inherit"] });
      let out = "";
      daemon.stdout.on("data", (d: Buffer) => (out += d.toString()));
      await new Promise((r) => daemon.on("exit", r));
      const pid = Number(out.trim());
      expect(pid).toBeGreaterThan(0);
      await new Promise((r) => setTimeout(r, 1000)); // it keeps writing after the "Daemon" died
      expect(alive(pid)).toBe(true);
      const runner = createNodeCommandRunner([node], () => [], path.join(dir, "logs"));
      expect(readFileSync(runner.logFile(node, "orphan"), "utf8")).toContain("still here");
      await runner.killPid(pid, node);
      expect(await waitGone(pid)).toBe(true);
    }, 30_000);

    it("killPid checks the full path: a pid running something else is left alone", async () => {
      const runner = createNodeCommandRunner([node, fake]);
      const child = await runner.spawn(fake, WAIT);
      const pid = child.pid!;
      await waitRuns(pid, fake);
      await runner.killPid(pid, node); // the pid runs fake-runtime, not node
      await new Promise((r) => setTimeout(r, 300));
      expect(alive(pid), await howItEnded(child.exited)).toBe(true);
      await runner.killPid(pid, fake);
      expect(await waitGone(pid)).toBe(true);
    });

    it("killAll ends every process of that executable, and nothing else", async () => {
      const runner = createNodeCommandRunner([fake]);
      const a = (await runner.spawn(fake, WAIT)).pid!;
      const b = (await runner.spawn(fake, WAIT)).pid!;
      await waitRuns(a, fake);
      await waitRuns(b, fake);
      await runner.killAll([fake]);
      expect(await waitGone(a)).toBe(true);
      expect(await waitGone(b)).toBe(true);
      expect(alive(process.pid)).toBe(true);
    });

    it("a Runtime this test started is classified like the cgroup / launchd job it lives in", async () => {
      const runner = createNodeCommandRunner([fake]);
      const pid = (await runner.spawn(fake, WAIT)).pid!;
      await waitRuns(pid, fake);
      try {
        const service = await runner.serviceOf([fake]);
        if (process.platform === "linux") {
          // On a CI runner the job itself may run inside a service: same answer as our own cgroup.
          expect(service).toEqual(serviceFromCgroup(readFileSync("/proc/self/cgroup", "utf8")));
        } else {
          expect(service).toBeNull(); // not a launchd job of its own
        }
      } finally {
        await runner.killPid(pid, fake);
      }
    });

    it("refuses executables outside the allowlist, also for ending processes", async () => {
      const runner = createNodeCommandRunner([]);
      await expect(runner.killPid(1, fake)).rejects.toThrow(/not allowed/);
      await expect(runner.killAll([fake])).rejects.toThrow(/not allowed/);
    });
  },
);

import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { CommandNotAllowedError, createNodeCommandRunner } from "../src/command-runner.ts";

/** Parent pid of a process, as Windows sees it. */
function parentOf(pid: number): number | null {
  const out = execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").ParentProcessId`,
    ],
    { encoding: "utf8", windowsHide: true },
  ).trim();
  return out ? Number(out) : null;
}

const node = process.execPath;

describe.runIf(process.platform === "win32")(
  "NodeCommandRunner on Windows (real processes)",
  () => {
    it("refuses executables outside the allowlist", async () => {
      const runner = createNodeCommandRunner([]);
      await expect(runner.spawn(node, ["-v"])).rejects.toBeInstanceOf(CommandNotAllowedError);
    });

    it("starts the Runtime outside the Daemon's process tree, and can still stop it", async () => {
      const runner = createNodeCommandRunner([node]);
      const child = await runner.spawn(node, ["-e", "setTimeout(() => {}, 60_000)"]);
      expect(child.pid).toBeGreaterThan(0);
      // Its parent is the launcher, which already exited: not us, so a tree kill of the
      // Daemon can't reach it.
      expect(parentOf(child.pid!)).not.toBe(process.pid);

      await runner.killTree(child.pid!);
      const { code } = await child.exited;
      expect(code).toBeNull(); // not our child: the exit code is unknown
    }, 30_000);

    it("passes every argument as it is, one by one (spaces, quotes, backslashes)", async () => {
      const runner = createNodeCommandRunner([node]);
      const args = ["a b", 'q"x', "D:\\Meus Modelos\\m.gguf", "end\\", "-c", "8192"];
      const child = await runner.spawn(node, [
        "-e",
        "console.error(JSON.stringify(process.argv.slice(1)))",
        ...args,
      ]);
      const { stderrTail } = await child.exited;
      expect(JSON.parse(stderrTail.trim())).toEqual(args);
    }, 30_000);

    it("hands the Runtime the variables asked for, never the launcher's own (ADR-0017)", async () => {
      const runner = createNodeCommandRunner([node]);
      const child = await runner.spawn(
        node,
        [
          "-e",
          "console.error(JSON.stringify({ ctx: process.env.OLLAMA_CONTEXT_LENGTH, launch: Object.keys(process.env).filter((k) => k.toUpperCase().startsWith('REATOR_LAUNCH')) }))",
        ],
        { env: { OLLAMA_CONTEXT_LENGTH: "8192" } },
      );
      const { stderrTail } = await child.exited;
      expect(JSON.parse(stderrTail.trim())).toEqual({ ctx: "8192", launch: [] });
    }, 30_000);

    it("reports a Runtime that dies on its own, with what it printed to stderr", async () => {
      const runner = createNodeCommandRunner([node]);
      const child = await runner.spawn(node, [
        "-e",
        "console.error('porta em uso'); process.exit(3)",
      ]);
      const { stderrTail } = await child.exited;
      expect(stderrTail).toContain("porta em uso");
    }, 30_000);
  },
);

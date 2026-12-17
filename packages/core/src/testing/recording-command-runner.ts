import path from "node:path";
import type { RuntimeService } from "@reator-llm-local/shared";
import {
  runtimeLogFile,
  type CommandRunner,
  type RunResult,
  type SpawnedProcess,
} from "../command-runner.ts";
import type { RecycledFile } from "../recycle-bin.ts";

export interface RecordingCommandRunner extends CommandRunner {
  /** Every call, formatted as "run <file> <args...>", "spawn ...", "killTree <pid>", "killAll <exe> | <exe>". */
  calls: string[];
  /** Result returned by the next `run` calls, matched by "file args" prefix. */
  onRun(prefix: string, result: Partial<RunResult> | (() => Partial<RunResult>)): void;
  /** The environment each spawn added (one entry per spawn, `{}` when none). */
  spawnEnvs: Record<string, string>[];
  /** Hook invoked on every spawn / kill, to let tests flip the fake Runtime's state. */
  onSpawn?: (file: string, args: string[]) => void;
  onKill?: (target: string) => void;
  /** Hook invoked on every recycle (the fake Recycle Bin). */
  onRecycle?: (files: string[]) => void;
  /** The fake Recycle Bin: what `recycle` put there (tests may add or empty it). */
  bin: RecycledFile[];
  /** Hook invoked on every restore (to make the files exist again). */
  onUnrecycle?: (files: string[]) => void;
  /** What `serviceOf` answers (null: no service). */
  service: RuntimeService | null;
  /** Makes the most recent spawned process exit. */
  exitLast(code: number, stderrTail?: string): void;
}

export function createRecordingCommandRunner(): RecordingCommandRunner {
  const responders: [string, Partial<RunResult> | (() => Partial<RunResult>)][] = [];
  let lastExit: ((r: { code: number | null; stderrTail: string }) => void) | null = null;
  let nextPid = 1000;

  const runner: RecordingCommandRunner = {
    calls: [],
    spawnEnvs: [],
    onRun(prefix, result) {
      responders.unshift([prefix, result]);
    },
    // Same files as the real runner's default folder, so a test can write a Runtime's log.
    logFile: (file, logName) => runtimeLogFile(file, logName),
    async run(file, args): Promise<RunResult> {
      const line = [file, ...args].join(" ");
      runner.calls.push(`run ${line}`);
      const match = responders.find(([p]) => line.startsWith(p));
      const r = match ? (typeof match[1] === "function" ? match[1]() : match[1]) : {};
      return { exitCode: 0, stdout: "", stderr: "", ...r };
    },
    async spawn(file, args, opts): Promise<SpawnedProcess> {
      runner.calls.push(`spawn ${[file, ...args].join(" ")}`);
      runner.spawnEnvs.push({ ...opts?.env });
      runner.onSpawn?.(file, args);
      const exited = new Promise<{ code: number | null; stderrTail: string }>((resolve) => {
        lastExit = resolve;
      });
      return { pid: nextPid++, exited };
    },
    async killTree(pid) {
      runner.calls.push(`killTree ${pid}`);
      runner.onKill?.(String(pid));
      lastExit?.({ code: 1, stderrTail: "" });
    },
    async killPid(pid, exe) {
      runner.calls.push(`killPid ${pid} ${exe}`);
      runner.onKill?.(String(pid));
    },
    async killAll(exes) {
      runner.calls.push(`killAll ${exes.join(" | ")}`);
      for (const e of exes) runner.onKill?.(e);
    },
    service: null,
    async serviceOf() {
      return runner.service;
    },
    async recycle(files) {
      runner.calls.push(`recycle ${files.join(" | ")}`);
      for (const f of files) {
        runner.bin.unshift({
          original: f,
          binPath: `X:\\$Recycle.Bin\\S-1\\$R${runner.bin.length}.gguf`,
          sizeBytes: 0,
          deletedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, runner.bin.length)).toISOString(),
        });
      }
      runner.onRecycle?.(files);
    },
    bin: [],
    async recycled(dirs) {
      const inside = (f: string) =>
        dirs.some((d) => f.toLowerCase().startsWith(path.join(d, path.sep).toLowerCase()));
      return runner.bin.filter((b) => inside(b.original));
    },
    async unrecycle(files) {
      runner.calls.push(`unrecycle ${files.map((f) => f.original).join(" | ")}`);
      runner.bin = runner.bin.filter((b) => !files.includes(b));
      runner.onUnrecycle?.(files.map((f) => f.original));
    },
    exitLast(code, stderrTail = "") {
      lastExit?.({ code, stderrTail });
    },
  };
  return runner;
}

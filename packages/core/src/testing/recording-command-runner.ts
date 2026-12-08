import type { CommandRunner, RunResult, SpawnedProcess } from "../command-runner.ts";

export interface RecordingCommandRunner extends CommandRunner {
  /** Every call, formatted as "run <file> <args...>", "spawn ...", "killTree <pid>", "killImage <name>". */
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
    async killPid(pid, image) {
      runner.calls.push(`killPid ${pid} ${image}`);
      runner.onKill?.(String(pid));
    },
    async killImage(name) {
      runner.calls.push(`killImage ${name}`);
      runner.onKill?.(name);
    },
    async recycle(files) {
      runner.calls.push(`recycle ${files.join(" | ")}`);
      runner.onRecycle?.(files);
    },
    exitLast(code, stderrTail = "") {
      lastExit?.({ code, stderrTail });
    },
  };
  return runner;
}

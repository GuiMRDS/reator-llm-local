import { spawn as nodeSpawn, execFile } from "node:child_process";
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { nameKey, pathKey } from "./paths.ts";
import type { RuntimeService } from "@reator-llm-local/shared";
import { listRecycled, restoreRecycled, type RecycledFile } from "./recycle-bin.ts";
import { exeOfPid, listProcesses, serviceOfPid } from "./unix-processes.ts";

export interface RunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /** The process could not start: the system's code ("ENOENT", or "UNKNOWN" when Windows blocked it). */
  spawnError?: string;
}

export interface SpawnOptions {
  /** Name of its log files in the log folder (default: the executable's name). */
  logName?: string;
  /** Variables added to the Runtime's environment (e.g. OLLAMA_CONTEXT_LENGTH, ADR-0017). */
  env?: Record<string, string>;
}

export interface SpawnedProcess {
  pid: number | undefined;
  /**
   * Resolves when the process exits. `stderrTail` holds the last lines it printed. `code` is
   * null when the exit code can't be known (on Windows the Runtime isn't our child).
   */
  exited: Promise<{ code: number | null; stderrTail: string }>;
}

/**
 * Internal seam of the Providers: the only way they touch processes.
 * `run` and `spawn` refuse executables outside the allowlist the runner was built with.
 */
export interface CommandRunner {
  /** `signal` kills the command (exitCode null) when aborted. */
  run(
    file: string,
    args: string[],
    opts: { timeoutMs: number; signal?: AbortSignal },
  ): Promise<RunResult>;
  /** Starts a long-lived Runtime. It must outlive the Daemon, whatever way the Daemon dies. */
  spawn(file: string, args: string[], opts?: SpawnOptions): Promise<SpawnedProcess>;
  /** Ends a process the runner spawned and everything it started. */
  killTree(pid: number): Promise<void>;
  /**
   * Ends one process, only if it still runs `exe` (an allowed executable, full path): a pid
   * kept in a file may belong to another program by now. Windows compares the file name
   * (`taskkill /FI IMAGENAME`); Linux and macOS the full path of what the process runs.
   */
  killPid(pid: number, exe: string): Promise<void>;
  /**
   * Ends every process of the user that runs one of `exes` (allowed executables, full paths),
   * in that order: a Runtime started outside the Reator. Windows ends them by file name.
   */
  killAll(exes: string[]): Promise<void>;
  /**
   * The system service (systemd unit, launchd agent) running one of `exes`, if any
   * (ADR-0019): the Reator never switches those off. Always null on Windows.
   */
  serviceOf(exes: string[]): Promise<RuntimeService | null>;
  /**
   * Moves files to the Recycle Bin (ADR-0016), never deleting them for good. Only `.gguf`
   * files; throws when one can't be moved, or where there is no Recycle Bin yet.
   */
  recycle(files: string[]): Promise<void>;
  /**
   * The `.gguf` files in the Recycle Bin that came from inside `dirs`, newest deletion first
   * (ADR-0016, recovering a model). Empty where there is no Recycle Bin.
   */
  recycled(dirs: string[]): Promise<RecycledFile[]>;
  /** Puts recycled files back where they were; never over an existing file. */
  unrecycle(files: RecycledFile[]): Promise<void>;
  /** Where a Runtime started by `spawn` writes its stderr (truncated on every start). */
  logFile(file: string, logName?: string): string;
}

export class CommandNotAllowedError extends Error {
  constructor(file: string) {
    super(`Executable not allowed: ${file}`);
  }
}

const TAIL_CHARS = 2000;
const EXIT_POLL_MS = 1000;
/** Linux and macOS: how long a Runtime gets to close after SIGTERM before SIGKILL. */
const KILL_GRACE_MS = 5000;

/**
 * Runs as a short-lived PowerShell process: `Start-Process -WindowStyle Hidden` gives the Runtime
 * a console of its own that is hidden, prints its pid and exits (ADR-0006).
 *
 * - The Runtime's parent is then gone, so it is not part of the Daemon's process tree and
 *   `taskkill /T` on the Daemon (closing a terminal, killing the app) doesn't take it down.
 * - The hidden console is inherited by everything the Runtime starts (Ollama's llama-server,
 *   GPU discovery runners), so no terminal window ever shows up. Node's `detached` gave the
 *   Runtime no console at all, and each child then opened a visible one (Windows Terminal).
 *
 * Inputs come through environment variables, never through the script text.
 */
const LAUNCHER = String.raw`
$ErrorActionPreference = 'Stop'
try {
  # PowerShell 5.1 hands a JSON array down the pipeline as one object: enumerate it.
  $a = @(($env:REATOR_LAUNCH_ARGS | ConvertFrom-Json) | ForEach-Object { $_ })
  # Windows quoting: backslashes before a quote, and at the end, are doubled.
  $quoted = @($a | Where-Object { $_ -ne $null } | ForEach-Object {
    '"' + (([string]$_ -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"' })
  $opts = @{ FilePath = $env:REATOR_LAUNCH_FILE; WindowStyle = 'Hidden'; PassThru = $true
             RedirectStandardError = $env:REATOR_LAUNCH_LOG; RedirectStandardOutput = $env:REATOR_LAUNCH_OUT }
  if ($quoted.Count -gt 0) { $opts.ArgumentList = $quoted -join ' ' }
  # The Runtime inherits this environment: the launcher's own variables are not its business.
  'FILE','ARGS','LOG','OUT' | ForEach-Object { Remove-Item "Env:REATOR_LAUNCH_$_" -ErrorAction SilentlyContinue }
  $p = Start-Process @opts
  @{ pid = $p.Id } | ConvertTo-Json -Compress
} catch {
  @{ error = $_.Exception.Message } | ConvertTo-Json -Compress
}`;
const LAUNCHER_ENCODED = Buffer.from(LAUNCHER, "utf16le").toString("base64");

/** Sends each file in $env:REATOR_RECYCLE (JSON array) to the Recycle Bin; prints errors. */
const RECYCLER = String.raw`
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName Microsoft.VisualBasic
  $files = @(($env:REATOR_RECYCLE | ConvertFrom-Json) | ForEach-Object { $_ })
  foreach ($f in $files) {
    [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($f, 'OnlyErrorDialogs', 'SendToRecycleBin')
  }
  @{ ok = $true } | ConvertTo-Json -Compress
} catch {
  @{ error = $_.Exception.Message } | ConvertTo-Json -Compress
}`;
const RECYCLER_ENCODED = Buffer.from(RECYCLER, "utf16le").toString("base64");

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: it exists but belongs to someone else.
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function tail(file: string): string {
  try {
    return readFileSync(file, "utf8").slice(-TAIL_CHARS);
  } catch {
    return "";
  }
}

/**
 * Where a launched Runtime's stderr goes (truncated on every start), in `dir` (the Platform's
 * log folder, ADR-0019; default %TEMP%\reator-llm-local, as before 2.0). The folder is made
 * private to the user where the system has modes: on Linux the temp folder is shared.
 */
export function runtimeLogFile(
  file: string,
  logName?: string,
  dir = path.join(os.tmpdir(), "reator-llm-local"),
): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = logName ?? path.basename(file, path.extname(file));
  return path.join(dir, `${name.replace(/[^\w.-]/g, "_")}.stderr.log`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Linux and macOS: SIGTERM, then SIGKILL to what is still there after KILL_GRACE_MS. `group`
 * signals the whole process group the pid leads (a Runtime the runner spawned, with what it
 * started: Ollama's runners).
 */
async function terminate(pids: number[], group: boolean): Promise<void> {
  const send = (pid: number, sig: NodeJS.Signals) => {
    try {
      process.kill(group ? -pid : pid, sig);
    } catch {
      // ESRCH: already gone; EPERM: not ours to end.
    }
  };
  for (const pid of pids) send(pid, "SIGTERM");
  const end = Date.now() + KILL_GRACE_MS;
  while (Date.now() < end && pids.some(isAlive)) await sleep(100);
  for (const pid of pids) if (group || isAlive(pid)) send(pid, "SIGKILL");
}

/** A path as the system compares it, symlinks resolved (Homebrew links its binaries). */
function realKey(p: string): string {
  try {
    return pathKey(realpathSync.native(p));
  } catch {
    return pathKey(p);
  }
}

/**
 * Real runner on child_process. Windows ends processes with taskkill; Linux and macOS with
 * signals, after checking the full path of what each process runs.
 * `moreAllowed` adds executables the user configured (read on every call, so a change in the
 * settings applies at once); they are still checked like the fixed ones.
 */
export function createNodeCommandRunner(
  allowedExecutables: string[],
  moreAllowed: () => string[] = () => [],
  /** The Runtimes' log folder (Platform.logDir); default %TEMP%\reator-llm-local. */
  logDir?: string,
): CommandRunner {
  const logFile = (file: string, logName?: string) => runtimeLogFile(file, logName, logDir);
  // Compared as the system compares file names: without case on Windows and macOS only.
  const fixed = new Set(allowedExecutables.map((f) => pathKey(f)));
  const allowedNow = () => new Set([...fixed, ...moreAllowed().map((f) => pathKey(f))]);
  const check = (file: string) => {
    if (!allowedNow().has(pathKey(file))) throw new CommandNotAllowedError(file);
  };
  const knownImage = (imageName: string) =>
    [...allowedNow()].some((f) => path.basename(f) === nameKey(imageName));

  const taskkill = (args: string[]) =>
    new Promise<void>((resolve) => {
      // Exit code 128 = "process not found": fine, it's already gone.
      execFile("taskkill", args, { windowsHide: true }, () => resolve());
    });

  /**
   * Linux and macOS: a detached child leads its own session and process group, which is enough
   * to outlive the Daemon. Its output goes to the log files, never to a pipe: a pipe would
   * break when the Daemon dies and the Runtime's next write would kill it (SIGPIPE).
   */
  function spawnDirect(
    file: string,
    args: string[],
    logName?: string,
    env?: Record<string, string>,
  ): SpawnedProcess {
    const log = logFile(file, logName);
    const open = (f: string) => {
      const fd = openSync(f, "w", 0o600);
      try {
        chmodSync(f, 0o600); // an older log may have been created with other rights
      } catch {
        // not ours to change: still written
      }
      return fd;
    };
    const errFd = open(log);
    const outFd = open(log.replace(/\.stderr\.log$/, ".stdout.log"));
    let child;
    try {
      child = nodeSpawn(file, args, {
        env: { ...process.env, ...env },
        detached: true,
        stdio: ["ignore", outFd, errFd],
      });
    } finally {
      closeSync(outFd);
      closeSync(errFd);
    }
    const exited = new Promise<{ code: number | null; stderrTail: string }>((resolve) => {
      child.on("error", (e) => resolve({ code: -1, stderrTail: e.message }));
      child.on("exit", (code) => resolve({ code, stderrTail: tail(log) }));
    });
    child.unref();
    return { pid: child.pid, exited };
  }

  /** Windows: through the launcher: hidden console, outside the Daemon's process tree. */
  async function spawnOutsideTree(
    file: string,
    args: string[],
    logName?: string,
    extraEnv?: Record<string, string>,
  ): Promise<SpawnedProcess> {
    const log = logFile(file, logName);
    const out = await new Promise<string>((resolve) => {
      execFile(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-EncodedCommand",
          LAUNCHER_ENCODED,
        ],
        {
          windowsHide: true,
          timeout: 15_000,
          // Start-Process hands this environment down to the Runtime.
          env: {
            ...process.env,
            ...extraEnv,
            REATOR_LAUNCH_FILE: file,
            REATOR_LAUNCH_ARGS: JSON.stringify(args),
            REATOR_LAUNCH_LOG: log,
            REATOR_LAUNCH_OUT: log.replace(/\.stderr\.log$/, ".stdout.log"),
          },
        },
        (err, stdout) =>
          resolve(err ? JSON.stringify({ error: err.message }) : String(stdout).trim()),
      );
    });
    let parsed: { pid?: number; error?: string } = {};
    try {
      parsed = JSON.parse(out) as typeof parsed;
    } catch {
      parsed = { error: out.trim() || "o lançador não respondeu" };
    }
    const pid = parsed.pid;
    if (!pid) {
      return {
        pid: undefined,
        exited: Promise.resolve({ code: -1, stderrTail: parsed.error ?? "" }),
      };
    }
    // Not our child: no exit event. Watch the pid instead; the log holds what it printed.
    const exited = new Promise<{ code: number | null; stderrTail: string }>((resolve) => {
      const timer = setInterval(() => {
        if (isAlive(pid)) return;
        clearInterval(timer);
        resolve({ code: null, stderrTail: tail(log) });
      }, EXIT_POLL_MS);
      timer.unref();
    });
    return { pid, exited };
  }

  return {
    logFile,

    run(file, args, { timeoutMs, signal }) {
      check(file);
      return new Promise((resolve) => {
        try {
          execFile(
            file,
            args,
            { timeout: timeoutMs, windowsHide: true, maxBuffer: 10 * 1024 * 1024, signal },
            (err, stdout, stderr) => {
              const code = err ? (typeof err.code === "number" ? err.code : null) : 0;
              const spawnError =
                err && typeof err.code === "string" && !stdout && !stderr ? err.code : undefined;
              resolve({
                exitCode: code,
                stdout: String(stdout),
                stderr: String(stderr),
                ...(spawnError && { spawnError }),
              });
            },
          );
        } catch (e) {
          // Windows refuses some executables before they start (Smart App Control): "UNKNOWN".
          const code = (e as NodeJS.ErrnoException).code ?? "UNKNOWN";
          resolve({ exitCode: null, stdout: "", stderr: "", spawnError: code });
        }
      });
    },

    async spawn(file, args, opts) {
      check(file);
      return process.platform === "win32"
        ? spawnOutsideTree(file, args, opts?.logName, opts?.env)
        : spawnDirect(file, args, opts?.logName, opts?.env);
    },

    killTree(pid) {
      if (process.platform !== "win32") return terminate([pid], true);
      return taskkill(["/PID", String(pid), "/T", "/F"]);
    },

    async killAll(exes) {
      if (process.platform === "win32") {
        // By file name, in order, each once (the tray app first, so it can't restart the server).
        const names = [...new Set(exes.map((e) => path.win32.basename(e)))];
        for (const n of names) if (!knownImage(n)) throw new CommandNotAllowedError(n);
        for (const n of names) await taskkill(["/IM", n, "/T", "/F"]);
        return;
      }
      for (const e of exes) check(e);
      const wanted = exes.map(realKey);
      const procs = await listProcesses(process.platform);
      // In the order asked: a menu bar app goes before the server it would restart.
      for (const want of wanted) {
        const pids = procs
          .filter((p) => p.pid !== process.pid && p.exe !== null && realKey(p.exe) === want)
          .map((p) => p.pid);
        if (pids.length) await terminate(pids, false);
      }
    },

    async serviceOf(exes) {
      if (process.platform === "win32" || exes.length === 0) return null;
      const wanted = new Set(exes.map(realKey));
      for (const p of await listProcesses(process.platform)) {
        const runs = [p.exe, p.argv0].some((f) => f !== null && wanted.has(realKey(f)));
        if (!runs) continue;
        const service = await serviceOfPid(process.platform, p.pid);
        if (service) return service;
      }
      return null;
    },

    async recycle(files) {
      if (files.length === 0) return;
      for (const f of files) {
        if (!path.isAbsolute(f) || !f.toLowerCase().endsWith(".gguf")) {
          throw new Error(`Só arquivos .gguf vão para a Lixeira: ${f}`);
        }
      }
      if (process.platform !== "win32") {
        throw new Error("A Lixeira só é usada no Windows por enquanto.");
      }
      const out = await new Promise<string>((resolve) => {
        execFile(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-EncodedCommand",
            RECYCLER_ENCODED,
          ],
          {
            windowsHide: true,
            timeout: 120_000,
            env: { ...process.env, REATOR_RECYCLE: JSON.stringify(files) },
          },
          (err, stdout) =>
            resolve(err ? JSON.stringify({ error: err.message }) : String(stdout).trim()),
        );
      });
      let parsed: { ok?: boolean; error?: string } = {};
      try {
        parsed = JSON.parse(out) as typeof parsed;
      } catch {
        parsed = { error: out || "a Lixeira não respondeu" };
      }
      if (!parsed.ok) throw new Error(`Não foi possível mover para a Lixeira: ${parsed.error}`);
    },

    async recycled(dirs) {
      if (process.platform !== "win32" || dirs.length === 0) return [];
      return listRecycled(dirs);
    },

    async unrecycle(files) {
      if (files.length === 0) return;
      if (process.platform !== "win32") {
        throw new Error("A Lixeira só é usada no Windows por enquanto.");
      }
      await restoreRecycled(files);
    },

    async killPid(pid, exe) {
      if (process.platform === "win32") {
        const imageName = path.win32.basename(exe);
        if (!knownImage(imageName)) throw new CommandNotAllowedError(imageName);
        // Both filters must match: a pid reused by another program is left alone.
        return taskkill(["/F", "/FI", `PID eq ${pid}`, "/FI", `IMAGENAME eq ${imageName}`]);
      }
      check(exe);
      const runs = await exeOfPid(process.platform, pid);
      // Gone, or now another program: left alone.
      if (runs === null || realKey(runs) !== realKey(exe)) return;
      await terminate([pid], false);
    },
  };
}

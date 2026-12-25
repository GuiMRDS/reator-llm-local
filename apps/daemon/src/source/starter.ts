/**
 * What `npm start` runs (ADR-0024): starts the Daemon and, when the user asks, replaces the
 * version of this source checkout and starts the new one in the same terminal. The buttons and
 * the status go through the same private channel the desktop app uses (updater.ts).
 *
 * With `--beside`, a Daemon started by hand opened it: it swaps the files, but only the user can
 * restart that Daemon.
 */
import { fork, spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CHECK_EVERY_MS,
  daemonDeps,
  FIRST_CHECK_MS,
  newestRelease,
  updateCommands,
  UpdateController,
} from "@reator-llm-local/core/updates";
import {
  APP_ID,
  DaemonMessage,
  DEFAULT_PORT,
  LANGUAGES,
  setLanguage,
  tr,
  type ShellMessage,
  type UpdateStatus,
} from "@reator-llm-local/shared";
import pkg from "../../package.json" with { type: "json" };
import { ipcPort, type ShellPort } from "../updater.ts";
import { createCheckout, findNpm } from "./checkout.ts";

// dist/starter.mjs, next to dist/daemon.mjs.
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..", "..");
const port = Number(
  process.env.REATOR_LLM_LOCAL_PORT ?? process.env.LLM_LOCAL_PORT ?? DEFAULT_PORT,
);
const urlBase = `http://127.0.0.1:${port}`;
const beside = process.argv.includes("--beside");

/** How long the Daemon may take to save and close, and a new version to answer. */
const CLOSE_MS = 10_000;
const OPEN_MS = 60_000;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const exited = (child: ChildProcess) =>
  new Promise<number>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve(child.exitCode ?? 1);
    else child.once("exit", (code) => resolve(code ?? 1));
  });

const checkout = createCheckout({ root, npmCli: findNpm() });

let daemon: ChildProcess | null = null;
let channel: ShellPort | null = null;
/** The Daemon closes because the version is being swapped, not because the user is leaving. */
let swapping = false;
/** Ctrl+C reaches the whole terminal; the Daemon saves and closes, then this process goes. */
let leaving = false;
let problem: string | null = null;
let download: AbortController | null = null;

const tell = (status: UpdateStatus) =>
  channel?.postMessage({ type: "update-status", status } satisfies ShellMessage);

async function health(): Promise<string | null> {
  try {
    const res = await fetch(`${urlBase}/api/health`, { signal: AbortSignal.timeout(1000) });
    const body = (await res.json()) as { app?: unknown; version?: unknown };
    return body.app === APP_ID && typeof body.version === "string" ? body.version : null;
  } catch {
    return null;
  }
}

/** The page's language (ADR-0023), for what is said from here. */
async function followLanguage(): Promise<void> {
  try {
    const res = await fetch(`${urlBase}/api/settings`, { signal: AbortSignal.timeout(2000) });
    const body = (await res.json()) as { language?: { current?: unknown } };
    const current = LANGUAGES.find((l) => l === body.language?.current);
    if (current) setLanguage(current);
  } catch {
    // The last one stays.
  }
}

const controller = new UpdateController({
  current: pkg.version,
  portable: false,
  source: () => ({ problem, restarts: !beside }),
  feed: {
    async check() {
      const found = await newestRelease(pkg.version);
      if (found) problem = await checkout.problem();
      return found;
    },
    async download(onProgress, version) {
      download = new AbortController();
      return checkout.prepare(version, (text) => onProgress(null, text), download.signal);
    },
    cancel: () => download?.abort(),
  },
  // Only the portable exe has one.
  saver: { save: () => Promise.reject(new Error("not portable")), cancel() {} },
  ...daemonDeps(urlBase),
  explainLaunch: (err) => (err instanceof Error ? err.message : String(err)),
  launch: replaceVersion,
  quit: () => {},
  publish: tell,
  wait: sleep,
  now: () => new Date(),
});
const commands = updateCommands(controller);

function listen(p: ShellPort) {
  channel = p;
  p.on("message", (e) => {
    const m = DaemonMessage.safeParse(e.data);
    if (!m.success) return;
    if (m.data.type === "update-hello") return tell(controller.status());
    const { command } = m.data;
    void followLanguage().then(() => commands[command]());
  });
}

function startDaemon() {
  const child = fork(path.join(here, "daemon.mjs"), [], { stdio: "inherit" });
  daemon = child;
  listen(ipcPort(child));
  child.once("exit", (code) => {
    if (daemon === child) daemon = null;
    if (swapping) return;
    download?.abort();
    process.exit(code ?? 1);
  });
}

async function stopDaemon(): Promise<void> {
  const child = daemon;
  if (!child) return;
  channel?.postMessage({ type: "shutdown" } satisfies ShellMessage);
  const closed = await Promise.race([exited(child), sleep(CLOSE_MS).then(() => null)]);
  if (closed === null) {
    child.kill();
    await exited(child);
  }
}

/** "Atualizar agora": the new version in place and answering, or this one back as it was. */
async function replaceVersion(prepared: string): Promise<void> {
  const version = path.basename(prepared);
  if (beside) {
    await (await checkout.swap(version, prepared)).done();
    return;
  }
  swapping = true;
  try {
    await stopDaemon();
    const swap = await checkout.swap(version, prepared);
    // The new version's own starter takes over; this one only waits for it.
    const next = spawn(process.execPath, [path.join(here, "starter.mjs")], { stdio: "inherit" });
    const end = exited(next);
    const deadline = Date.now() + OPEN_MS;
    let open = false;
    while (!open && Date.now() < deadline && next.exitCode === null) {
      await sleep(300);
      open = (await health()) === version;
    }
    if (!open && !leaving) {
      next.kill();
      await end;
      // Its Daemon closes by itself when the channel to it goes away.
      for (const t = Date.now() + CLOSE_MS; Date.now() < t && (await health()) !== null;)
        await sleep(300);
      await swap.undo();
      throw new Error(
        tr(
          `A versão ${version} não abriu, e o Reator voltou para a ${pkg.version}. O motivo está no terminal do npm start.`,
          `Version ${version} didn't open, and the Reator went back to ${pkg.version}. The reason is in the npm start terminal.`,
        ),
      );
    }
    clearInterval(timer);
    void end.then((code) => process.exit(code));
    await swap.done();
  } catch (err) {
    if (leaving) process.exit(0);
    swapping = false;
    startDaemon();
    throw err;
  }
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    leaving = true;
    download?.abort();
    if (signal === "SIGTERM") channel?.postMessage({ type: "shutdown" } satisfies ShellMessage);
  });
}

if (beside) {
  listen(ipcPort(process));
  process.on("disconnect", () => process.exit(0));
} else {
  startDaemon();
}

const check = () => void followLanguage().then(() => controller.scheduledCheck());
setTimeout(check, FIRST_CHECK_MS);
const timer = setInterval(check, CHECK_EVERY_MS);

/**
 * The in-app update wired to Electron (ADR-0018): electron-updater against GitHub Releases for
 * the installed app, a checked download to Downloads for the portable exe, the Daemon's settings
 * for the user's choice, and the window through the preload. The rules live in core/updates.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { access, link, unlink } from "node:fs/promises";
import path from "node:path";
import { app, ipcMain, net, shell, type IpcMainInvokeEvent } from "electron";
import { autoUpdater, CancellationToken, type ProgressInfo } from "electron-updater";
import { tr, UpdateCommand, type UpdateStatus } from "@reator-llm-local/shared";
import {
  CHECK_EVERY_MS,
  daemonDeps,
  FIRST_CHECK_MS,
  newestRelease,
  notesText,
  updateCommands,
  UpdateController,
  type PortableSaver,
} from "@reator-llm-local/core/updates";

/** Where releases are published (electron-builder.yml `publish`). */
const RELEASES = "https://github.com/GuiMRDS/reator-llm-local/releases/download";
const PAGE = "https://github.com/GuiMRDS/reator-llm-local/releases/tag";

interface Options {
  /** The Daemon, e.g. http://127.0.0.1:4317. */
  urlBase: string;
  onStatus: (status: UpdateStatus) => void;
  /** The page says another language is in use (ADR-0023); the Daemon knows which. */
  onLanguageChanged: () => Promise<void>;
}

/** A name in `dir` that no file has yet: "x.exe", then "x (2).exe"… (never over a file). */
async function freeName(dir: string, name: string): Promise<string> {
  const ext = path.extname(name);
  const base = name.slice(0, -ext.length);
  for (let i = 1; ; i++) {
    const p = path.join(dir, i === 1 ? name : `${base} (${i})${ext}`);
    try {
      await access(p);
    } catch {
      return p;
    }
  }
}

/** Portable: the new .exe into Downloads, its SHA-256 checked against SHA256SUMS.txt. */
function portableSaver(): PortableSaver {
  let abort: AbortController | null = null;
  return {
    async save(version, onProgress) {
      abort = new AbortController();
      const { signal } = abort;
      const name = `Reator-LLM-Local-${version}-portatil.exe`;
      const sums = await (
        await net.fetch(`${RELEASES}/v${version}/SHA256SUMS.txt`, { signal })
      ).text();
      const expected = sums
        .split(/\r?\n/)
        .map((l) => l.trim().split(/\s+\*?/))
        .find(([, f]) => f === name)?.[0]
        ?.toLowerCase();
      if (!expected)
        throw new Error(
          tr(
            `${name} não está no SHA256SUMS.txt do release.`,
            `${name} isn't in the release's SHA256SUMS.txt.`,
          ),
        );
      const res = await net.fetch(`${RELEASES}/v${version}/${name}`, { signal });
      if (!res.ok || !res.body)
        throw new Error(tr(`GitHub respondeu ${res.status}.`, `GitHub answered ${res.status}.`));
      const total = Number(res.headers.get("content-length")) || null;
      const final = await freeName(app.getPath("downloads"), name);
      const temp = `${final}.download`;
      const hash = createHash("sha256");
      const out = createWriteStream(temp, { flags: "wx" });
      let got = 0;
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          hash.update(chunk);
          got += chunk.length;
          if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
          onProgress(total ? Math.round((got / total) * 100) : null);
        }
        await new Promise<void>((resolve, reject) =>
          out.end((e?: Error | null) => (e ? reject(e) : resolve())),
        );
        if (hash.digest("hex") !== expected) {
          throw new Error(
            tr(
              "SHA-256 não confere com o SHA256SUMS.txt do release.",
              "SHA-256 doesn't match the release's SHA256SUMS.txt.",
            ),
          );
        }
        // A hard link fails if the name was taken meanwhile: never over an existing file.
        await link(temp, final);
        return final;
      } finally {
        out.destroy();
        await unlink(temp).catch(() => {});
      }
    },
    cancel() {
      abort?.abort();
    },
  };
}

/** Opens the installer as an update (silent, then reopens the app); resolves once it runs. */
function launchInstaller(file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, ["--updated", "/S", "--force-run"], {
      detached: true,
      stdio: "ignore",
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

export interface Updates {
  controller: UpdateController;
  /** A button, from the window or from a browser tab through the Daemon (ADR-0024). */
  run: (command: UpdateCommand) => unknown;
}

export function startUpdates({ urlBase, onStatus, onLanguageChanged }: Options): Updates {
  const pageOnly = process.platform !== "win32";
  if (!pageOnly) {
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.disableWebInstaller = true;
    autoUpdater.logger = { info() {}, debug() {}, warn: console.warn, error: console.error };
  }
  let token: CancellationToken | null = null;

  const controller = new UpdateController({
    current: app.getVersion(),
    portable: Boolean(process.env.PORTABLE_EXECUTABLE_FILE),
    feed: {
      async check() {
        // Linux and macOS (ADR-0022): only asks for the newest release.
        if (pageOnly) return newestRelease(app.getVersion(), (url, init) => net.fetch(url, init));
        const r = await autoUpdater.checkForUpdates();
        if (!r?.isUpdateAvailable) return null;
        return { version: r.updateInfo.version, notes: notesText(r.updateInfo.releaseNotes) };
      },
      async download(onProgress) {
        token = new CancellationToken();
        const progress = (p: ProgressInfo) => onProgress(Math.round(p.percent));
        autoUpdater.on("download-progress", progress);
        try {
          const files = await autoUpdater.downloadUpdate(token);
          const exe = files.find((f) => f.toLowerCase().endsWith(".exe")) ?? files[0];
          if (!exe)
            throw new Error(
              tr("O download não deixou nenhum instalador.", "The download left no installer."),
            );
          return exe;
        } finally {
          autoUpdater.off("download-progress", progress);
        }
      },
      cancel() {
        token?.cancel();
      },
    },
    saver: portableSaver(),
    ...(pageOnly && {
      openPage: (version: string) => shell.openExternal(`${PAGE}/v${version}`),
    }),
    ...daemonDeps(urlBase),
    launch: launchInstaller,
    quit: () => app.quit(),
    publish: onStatus,
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => new Date(),
  });

  // Only the page this app loaded may press the buttons.
  const fromOurPage = (e: IpcMainInvokeEvent) =>
    (e.senderFrame?.url ?? "").startsWith(`${urlBase}/`);
  const handle = (name: string, fn: () => unknown) =>
    ipcMain.handle(`updates:${name}`, async (e) => {
      if (!fromOurPage(e)) throw new Error("not allowed");
      await fn();
      return controller.status();
    });
  const commands = updateCommands(controller, (f) => shell.showItemInFolder(f));
  handle("status", () => {});
  for (const name of UpdateCommand.options) handle(name, commands[name]);
  handle("languageChanged", onLanguageChanged);

  setTimeout(() => void controller.scheduledCheck(), FIRST_CHECK_MS);
  setInterval(() => void controller.scheduledCheck(), CHECK_EVERY_MS);
  return { controller, run: (command) => commands[command]() };
}

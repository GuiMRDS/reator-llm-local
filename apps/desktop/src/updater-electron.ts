/**
 * The in-app update wired to Electron (ADR-0018): electron-updater against GitHub Releases for
 * the installed app on Windows, a checked download for the portable exe and for the Linux and
 * macOS packages (ADR-0024), the Daemon's settings for the user's choice, and the window through
 * the preload. The rules live in core/updates.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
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
  type OnProgress,
} from "@reator-llm-local/core/updates";
import {
  debInstalled,
  openAfterExit,
  packageName,
  packageOf,
  packageProblem,
  replaceAppImage,
} from "./packages.ts";
import { saveReleaseFile } from "./release-file.ts";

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

/** A release file saved to `dir()`, one at a time, with "Cancelar". */
function releaseFiles(releases: string, nameOf: (version: string) => string, dir: () => string) {
  let abort: AbortController | null = null;
  return {
    save(version: string, onProgress: OnProgress) {
      abort = new AbortController();
      return saveReleaseFile({
        releases,
        version,
        name: nameOf(version),
        dir: dir(),
        get: (url, init) => net.fetch(url, init),
        signal: abort.signal,
        onProgress,
      });
    },
    cancel() {
      abort?.abort();
    },
  };
}

/**
 * Where releases are asked and downloaded. Test builds carry their own address inside the package
 * (`updateFrom`, scripts/dist.mjs), always on this machine; a published build has none.
 */
function releaseSource(): { releases: string; latest?: string } {
  const pkg = JSON.parse(readFileSync(path.join(app.getAppPath(), "package.json"), "utf8")) as {
    updateFrom?: unknown;
  };
  const from = pkg.updateFrom;
  if (typeof from !== "string" || !from.startsWith("http://127.0.0.1:"))
    return { releases: RELEASES };
  return { releases: from, latest: `${from}/latest` };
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
  const windows = process.platform === "win32";
  const kind = packageOf(process.platform, app.isPackaged, process.env);
  const appImage = process.env.APPIMAGE ?? "";
  if (windows) {
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.disableWebInstaller = true;
    autoUpdater.logger = { info() {}, debug() {}, warn: console.warn, error: console.error };
  }
  const { releases, latest } = releaseSource();
  // An Intel build running on Apple Silicon moves to the right one.
  const arch = app.runningUnderARM64Translation ? "arm64" : process.arch;
  // Downloads, not a cache: Ubuntu's App Center can't read hidden folders. The AppImage goes next
  // to the one it replaces, so the swap is a rename on the same disk.
  const packages =
    kind &&
    releaseFiles(
      releases,
      (v) => packageName(kind, v, arch),
      () => (kind === "appimage" ? path.dirname(appImage) : app.getPath("downloads")),
    );
  let token: CancellationToken | null = null;

  const controller: UpdateController = new UpdateController({
    current: app.getVersion(),
    portable: Boolean(process.env.PORTABLE_EXECUTABLE_FILE),
    feed: {
      async check() {
        if (!windows)
          return newestRelease(app.getVersion(), (url, init) => net.fetch(latest ?? url, init));
        const r = await autoUpdater.checkForUpdates();
        if (!r?.isUpdateAvailable) return null;
        return { version: r.updateInfo.version, notes: notesText(r.updateInfo.releaseNotes) };
      },
      async download(onProgress, version) {
        if (packages) return packages.save(version, onProgress);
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
        packages?.cancel();
        token?.cancel();
      },
    },
    saver: releaseFiles(
      releases,
      (v) => `Reator-LLM-Local-${v}-portatil.exe`,
      () => app.getPath("downloads"),
    ),
    ...(kind && {
      package: kind,
      explainLaunch: (err: unknown) => packageProblem(kind, controller.downloadedFile ?? "", err),
    }),
    ...(kind === "deb" && {
      system: { installed: debInstalled, restart: () => openAfterExit(process.execPath) },
    }),
    ...(!windows &&
      !kind && {
        openPage: (version: string) => shell.openExternal(`${PAGE}/v${version}`),
      }),
    ...daemonDeps(urlBase),
    async launch(file) {
      if (!kind) return launchInstaller(file);
      if (kind === "appimage") {
        await replaceAppImage(file, appImage);
        openAfterExit(appImage);
        return;
      }
      const problem = await shell.openPath(file);
      if (problem) throw new Error(problem);
    },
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

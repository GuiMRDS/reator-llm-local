import path from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  session,
  shell,
  Tray,
  utilityProcess,
  type MenuItemConstructorOptions,
  type UtilityProcess,
} from "electron";
import type { UpdateStatus } from "@reator-llm-local/shared";
import { startUpdates } from "./updater-electron.ts";
import type { UpdateController } from "./updates.ts";

// Thin shell (ADR-0001): make sure the Daemon runs, then show the UI it serves (ADR-0002).
const PORT = Number(process.env.REATOR_LLM_LOCAL_PORT ?? process.env.LLM_LOCAL_PORT ?? 4317);
const URL_BASE = `http://127.0.0.1:${PORT}`;
const DAEMON_ENTRY =
  process.env.REATOR_LLM_LOCAL_DAEMON ??
  process.env.LLM_LOCAL_DAEMON ??
  path.resolve(__dirname, "..", "..", "daemon", "dist", "daemon.mjs");

let ownDaemon: UtilityProcess | null = null;
let daemonLog = "";

async function isOurDaemon(): Promise<boolean> {
  try {
    const res = await fetch(`${URL_BASE}/api/health`, { signal: AbortSignal.timeout(1000) });
    const body = (await res.json()) as { app?: unknown } | null;
    return body?.app === "reator-llm-local";
  } catch {
    return false;
  }
}

/**
 * Adopts a running Daemon, or starts one in an Electron utility process (ADR-0009): Node
 * without ELECTRON_RUN_AS_NODE, so the RunAsNode fuse can stay off. Call after app ready.
 */
async function ensureDaemon(): Promise<void> {
  if (await isOurDaemon()) return;

  const child = utilityProcess.fork(DAEMON_ENTRY, [], {
    env: { ...process.env },
    stdio: ["ignore", "pipe", "pipe"],
    serviceName: "Reator Daemon",
  });
  ownDaemon = child;
  const collect = (d: Buffer) => (daemonLog = (daemonLog + d.toString()).slice(-4000));
  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);
  let exited = false;
  child.on("exit", () => {
    exited = true;
    if (ownDaemon === child) ownDaemon = null;
  });

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (await isOurDaemon()) return;
    if (exited) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(daemonLog.trim() || "O daemon não respondeu em 15s.");
}

const ICON = path.resolve(
  __dirname,
  "..",
  "assets",
  process.platform === "win32" ? "icon.ico" : "icon.png",
);

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
/** Set by "Sair": only then does closing the window really quit. */
let quitting = false;
let toldAboutTray = false;
let updates: UpdateController | null = null;
/** The version whose "disponível" balloon was shown (once per version). */
let toldAboutVersion: string | null = null;

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/**
 * The app lives in the tray (ADR-0007): closing the window only hides it, so the Daemon keeps
 * measuring metrics and busy time. "Sair" stops the Daemon if this app started it, never the
 * Runtimes.
 */
function trayMenu(status: UpdateStatus | null) {
  const s = status?.state;
  const update: MenuItemConstructorOptions[] = [];
  if (s?.step === "available") {
    update.push({ label: `Versão ${s.version} disponível…`, click: showWindow });
  } else if (s?.step === "ready") {
    update.push({
      label: `Reiniciar e atualizar para ${s.version}`,
      click: () => void updates?.install(),
    });
  }
  update.push({
    label: "Procurar atualização agora",
    enabled: s?.step !== "checking" && s?.step !== "downloading",
    click: () => {
      showWindow();
      void updates?.checkNow();
    },
  });
  return Menu.buildFromTemplate([
    { label: "Abrir Reator LLM Local", click: showWindow },
    { type: "separator" },
    ...update,
    { type: "separator" },
    {
      label: "Sair",
      click: () => {
        quitting = true;
        app.quit();
      },
    },
  ]);
}

function createTray() {
  tray = new Tray(ICON);
  tray.setToolTip("Reator LLM Local");
  tray.setContextMenu(trayMenu(null));
  tray.on("click", showWindow);
}

/** Each update step goes to the window, the tray menu and, once per version, a balloon. */
function onUpdateStatus(status: UpdateStatus) {
  win?.webContents.send("updates:status", status);
  tray?.setContextMenu(trayMenu(status));
  const s = status.state;
  if (s.step === "available" && toldAboutVersion !== s.version) {
    toldAboutVersion = s.version;
    tray?.displayBalloon({
      iconType: "info",
      title: `Versão ${s.version} do Reator disponível`,
      content: "Abra o Reator para ver o que mudou e decidir se quer baixar.",
    });
  }
  // Portable: the checked .exe is in Downloads; show it, the user opens it when they want.
  if (s.step === "saved") shell.showItemInFolder(s.file);
}

function createWindow() {
  // Reator look: graphite window, no white flash, title bar drawn by the UI itself
  // (its top bar is the drag region) with the native buttons tinted to match.
  win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: "Reator LLM Local",
    icon: ICON,
    show: false,
    backgroundColor: "#07080a",
    titleBarStyle: "hidden",
    titleBarOverlay: { color: "#07080a", symbolColor: "#959ba4", height: 40 },
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Only the update's state and buttons (ADR-0018); nothing else of Electron or Node.
      preload: path.join(__dirname, "preload.cjs"),
    },
  });
  const w = win;
  w.once("ready-to-show", () => w.show());
  w.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
    w.hide();
    // Say it once per run, so closing doesn't look like quitting.
    if (!toldAboutTray && tray) {
      toldAboutTray = true;
      tray.displayBalloon({
        iconType: "info",
        title: "Reator LLM Local continua na bandeja",
        content:
          "Métricas e histórico seguem sendo medidos. Para encerrar, use Sair no ícone da bandeja.",
      });
    }
  });
  // External links open in the real browser, never inside the shell.
  w.webContents.setWindowOpenHandler(({ url }) => {
    // Only hand web links to the OS browser (Electron security guide: no untrusted schemes).
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  w.webContents.on("will-navigate", (e, url) => {
    if (new URL(url).origin !== new URL(URL_BASE).origin) e.preventDefault();
  });
  void w.loadURL(`${URL_BASE}/?shell=desktop`);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showWindow);

  // Own taskbar identity (otherwise Windows groups it under Electron's icon).
  app.setAppUserModelId("local.reator-llm-local");

  void app.whenReady().then(async () => {
    // The UI needs no camera, mic, notifications, etc.: deny every permission request.
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, callback) => callback(false));
    try {
      await ensureDaemon();
    } catch (err) {
      dialog.showErrorBox(
        "Reator LLM Local",
        `Não foi possível iniciar o daemon.\n\n${err instanceof Error ? err.message : String(err)}`,
      );
      app.quit();
      return;
    }
    createTray();
    createWindow();
    updates = startUpdates({ urlBase: URL_BASE, onStatus: onUpdateStatus });
  });

  // The window only hides (tray), so this fires on "Sair" or a system shutdown.
  app.on("before-quit", () => {
    quitting = true;
  });
  app.on("window-all-closed", () => app.quit());

  // Only stop the Daemon if this app started it; Runtimes keep running either way.
  app.on("will-quit", () => {
    ownDaemon?.kill();
  });
}

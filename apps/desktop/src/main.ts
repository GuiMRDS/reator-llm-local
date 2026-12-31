import path from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  nativeImage,
  Notification,
  session,
  shell,
  Tray,
  utilityProcess,
  type MenuItemConstructorOptions,
  type UtilityProcess,
} from "electron";
import {
  DaemonMessage,
  languageFor,
  LANGUAGES,
  setLanguage,
  tr,
  type ShellMessage,
  type UpdateStatus,
} from "@reator-llm-local/shared";
import { canStartWithWindows, HIDDEN, setStartWithWindows, startsWithWindows } from "./startup.ts";
import { daemonEnv, frameOf, hasTrayHost, noSandboxMessage } from "./system.ts";
import { startUpdates, type Updates } from "./updater-electron.ts";

// Thin shell (ADR-0001): make sure the Daemon runs, then show the UI it serves (ADR-0002).
const PORT = Number(process.env.REATOR_LLM_LOCAL_PORT ?? process.env.LLM_LOCAL_PORT ?? 4317);
const URL_BASE = `http://127.0.0.1:${PORT}`;
const DAEMON_ENTRY =
  process.env.REATOR_LLM_LOCAL_DAEMON ??
  process.env.LLM_LOCAL_DAEMON ??
  path.resolve(__dirname, "..", "..", "daemon", "dist", "daemon.mjs");

/**
 * The system's display language (ADR-0023), for what the shell says before the Daemon answers and
 * for the Daemon it starts, which can't ask the system itself.
 */
const systemLanguage = () =>
  process.env.REATOR_LLM_LOCAL_SYSTEM_LANGUAGE ??
  app.getPreferredSystemLanguages()[0] ??
  app.getLocale();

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
    env: { ...daemonEnv(process.env), REATOR_LLM_LOCAL_SYSTEM_LANGUAGE: systemLanguage() },
    stdio: ["ignore", "pipe", "pipe"],
    serviceName: "Reator Daemon",
  });
  ownDaemon = child;
  const collect = (d: Buffer) => (daemonLog = (daemonLog + d.toString()).slice(-4000));
  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);
  // Browser tabs press the update's buttons through this channel (ADR-0024). Only the Daemon this
  // app started has it, so a tab never commands an app that merely adopted a running Daemon.
  child.on("message", (raw: unknown) => {
    const m = DaemonMessage.safeParse(raw);
    if (m.success && m.data.type === "update-command") void updates?.run(m.data.command);
  });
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
  throw new Error(
    daemonLog.trim() || tr("O daemon não respondeu em 15s.", "The daemon didn't answer in 15 s."),
  );
}

const ICON = path.resolve(
  __dirname,
  "..",
  "assets",
  process.platform === "win32" ? "icon.ico" : "icon.png",
);

const FRAME = frameOf(process.platform);
const MAC = process.platform === "darwin";

let win: BrowserWindow | null = null;
/** Windows opened the app at sign-in: no window until someone asks for it. */
let hidden = process.argv.includes(HIDDEN);
/** The Daemon answers, so a window has something to show. */
let ready = false;
let tray: Tray | null = null;
/** Set by "Sair": only then does closing the window really quit. */
let quitting = false;
let toldAboutTray = false;
/** Linux desktops without tray icons: closing minimizes instead of hiding. */
let trayVisible = true;
let updates: Updates | null = null;
/** The version whose "disponível" balloon was shown (once per version). */
let toldAboutVersion: string | null = null;

/** A balloon from the tray on Windows, the system's notification elsewhere. */
function notify(title: string, content: string) {
  if (process.platform === "win32") tray?.displayBalloon({ iconType: "info", title, content });
  else if (Notification.isSupported()) new Notification({ title, body: content }).show();
}

function quitApp() {
  quitting = true;
  app.quit();
}

function checkForUpdate() {
  showWindow();
  void updates?.controller.checkNow();
}

function showWindow() {
  // Asked for while the app was still opening in the tray: the window comes when it is ready.
  hidden = false;
  if (!ready) return;
  if (!win) {
    createWindow();
    return;
  }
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
    update.push({
      label: tr(`Versão ${s.version} disponível…`, `Version ${s.version} available…`),
      click: showWindow,
    });
  } else if (s?.step === "ready" || s?.step === "installed") {
    update.push({
      label:
        s.step === "ready" && (status?.package === "deb" || status?.package === "dmg")
          ? tr(`Instalar a versão ${s.version}…`, `Install version ${s.version}…`)
          : tr(`Reiniciar e atualizar para ${s.version}`, `Restart and update to ${s.version}`),
      click: () => void updates?.controller.install(),
    });
  }
  update.push({
    label: tr("Procurar atualização agora", "Check for an update now"),
    enabled: s?.step !== "checking" && s?.step !== "downloading",
    click: checkForUpdate,
  });
  const startup: MenuItemConstructorOptions[] = canStartWithWindows(
    process.platform,
    app.isPackaged,
    process.env,
  )
    ? [
        {
          label: tr("Iniciar com o Windows", "Start with Windows"),
          type: "checkbox",
          checked: startsWithWindows(app, process.execPath),
          click: (item) => {
            setStartWithWindows(app, process.execPath, item.checked);
            refreshTray(); // what Windows kept, not what was clicked
          },
        },
      ]
    : [];
  return Menu.buildFromTemplate([
    { label: tr("Abrir Reator LLM Local", "Open Reator LLM Local"), click: showWindow },
    { type: "separator" },
    ...update,
    { type: "separator" },
    ...startup,
    { label: tr("Sair", "Quit"), click: quitApp },
  ]);
}

function refreshTray() {
  tray?.setContextMenu(trayMenu(updates?.controller.status() ?? null));
}

/**
 * The application menu. On macOS it is where copy, paste and quit live; on Linux it is the way
 * to quit when there is no tray. Windows has none: the page is the title bar.
 */
function createAppMenu() {
  if (process.platform === "win32") return;
  const edit: MenuItemConstructorOptions = {
    label: tr("Editar", "Edit"),
    submenu: [
      { role: "undo", label: tr("Desfazer", "Undo") },
      { role: "redo", label: tr("Refazer", "Redo") },
      { type: "separator" },
      { role: "cut", label: tr("Recortar", "Cut") },
      { role: "copy", label: tr("Copiar", "Copy") },
      { role: "paste", label: tr("Colar", "Paste") },
      { role: "selectAll", label: tr("Selecionar tudo", "Select all") },
    ],
  };
  const own: MenuItemConstructorOptions = {
    label: "Reator",
    submenu: [
      { label: tr("Procurar atualização agora", "Check for an update now"), click: checkForUpdate },
      { type: "separator" },
      ...(MAC
        ? ([
            { role: "hide", label: tr("Ocultar o Reator", "Hide Reator") },
            { role: "hideOthers", label: tr("Ocultar os outros", "Hide others") },
            { type: "separator" },
          ] satisfies MenuItemConstructorOptions[])
        : []),
      { label: tr("Sair", "Quit"), accelerator: "CmdOrCtrl+Q", click: quitApp },
    ],
  };
  const windowMenu: MenuItemConstructorOptions = {
    label: tr("Janela", "Window"),
    submenu: [
      { role: "minimize", label: tr("Minimizar", "Minimize") },
      { role: "close", label: tr("Fechar", "Close") },
    ],
  };
  Menu.setApplicationMenu(Menu.buildFromTemplate([own, edit, windowMenu]));
}

/** The Daemon's language in use, for the menus; the shell keeps its own when it doesn't answer. */
async function readLanguage(): Promise<void> {
  try {
    const res = await fetch(`${URL_BASE}/api/settings`, { signal: AbortSignal.timeout(2000) });
    const body = (await res.json()) as { language?: { current?: unknown } } | null;
    const current = LANGUAGES.find((l) => l === body?.language?.current);
    if (current) setLanguage(current);
  } catch {
    // The system's language stays.
  }
}

/** The user picked another language on screen: the menus follow. */
async function onLanguageChanged() {
  await readLanguage();
  createAppMenu();
  refreshTray();
}

/** The menu bar on macOS and the panels on Linux show the image at its own size. */
function trayIcon() {
  if (process.platform === "win32") return ICON;
  const size = MAC ? 18 : 24;
  const full = nativeImage.createFromPath(ICON);
  const icon = full.resize({ width: size, height: size, quality: "best" });
  icon.addRepresentation({
    scaleFactor: 2,
    buffer: full.resize({ width: size * 2, height: size * 2, quality: "best" }).toPNG(),
  });
  return icon;
}

function createTray() {
  tray = new Tray(trayIcon());
  tray.setToolTip("Reator LLM Local");
  tray.setContextMenu(trayMenu(null));
  // On macOS a click already opens the menu.
  if (!MAC) tray.on("click", showWindow);
  // The Task Manager may have switched "Iniciar com o Windows" since the menu was made.
  if (process.platform === "win32") tray.on("mouse-enter", refreshTray);
}

/** The update's status for the browser tabs, through the Daemon this app started (ADR-0024). */
function tellDaemon(status: UpdateStatus) {
  ownDaemon?.postMessage({ type: "update-status", status } satisfies ShellMessage);
}

/** Each update step goes to the window, the browser tabs, the tray menu and, once per version, a balloon. */
function onUpdateStatus(status: UpdateStatus) {
  win?.webContents.send("updates:status", status);
  tellDaemon(status);
  tray?.setContextMenu(trayMenu(status));
  const s = status.state;
  if (s.step === "available" && toldAboutVersion !== s.version) {
    toldAboutVersion = s.version;
    notify(
      tr(`Versão ${s.version} do Reator disponível`, `Reator version ${s.version} available`),
      tr(
        "Abra o Reator para ver o que mudou e decidir se quer baixar.",
        "Open the Reator to see what changed and decide whether to download it.",
      ),
    );
  }
  // Portable: the checked .exe is in Downloads; show it, the user opens it when they want.
  if (s.step === "saved") shell.showItemInFolder(s.file);
}

function createWindow() {
  // Reator look: graphite window, no white flash. On Windows and macOS the title bar is drawn
  // by the UI itself (its top bar is the drag region) around the native buttons; on Linux the
  // desktop draws its own.
  win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: "Reator LLM Local",
    icon: ICON,
    show: false,
    backgroundColor: "#07080a",
    ...(FRAME === "right" && {
      titleBarStyle: "hidden" as const,
      titleBarOverlay: { color: "#07080a", symbolColor: "#959ba4", height: 40 },
    }),
    ...(FRAME === "left" && {
      titleBarStyle: "hidden" as const,
      trafficLightPosition: { x: 20, y: 24 },
    }),
    // Without a tray, the menu is the way to quit: it stays in sight.
    autoHideMenuBar: trayVisible,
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
    if (trayVisible) w.hide();
    else w.minimize();
    // Say it once per run, so closing doesn't look like quitting.
    if (!toldAboutTray) {
      toldAboutTray = true;
      const where = MAC
        ? tr("na barra de menus", "in the menu bar")
        : trayVisible
          ? tr("na bandeja", "in the tray")
          : tr("minimizado", "minimized");
      const how = !trayVisible
        ? tr("use Reator > Sair (Ctrl+Q)", "use Reator > Quit (Ctrl+Q)")
        : MAC
          ? tr("use Sair no ícone da barra de menus", "use Quit on the menu bar icon")
          : tr("use Sair no ícone da bandeja", "use Quit on the tray icon");
      notify(
        tr(`Reator LLM Local continua ${where}`, `Reator LLM Local is still running ${where}`),
        tr(
          `Métricas e histórico seguem sendo medidos. Para encerrar, ${how}.`,
          `Metrics and history are still being recorded. To quit, ${how}.`,
        ),
      );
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
  void w.loadURL(`${URL_BASE}/?shell=desktop&frame=${FRAME}`);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showWindow);
  // macOS: a click on the Dock's icon.
  app.on("activate", showWindow);

  // Own taskbar identity (otherwise Windows groups it under Electron's icon).
  app.setAppUserModelId("local.reator-llm-local");

  void app.whenReady().then(async () => {
    setLanguage(languageFor(systemLanguage()));
    // The AppImage launcher drops the sandbox by itself where the system restricts it
    // (Ubuntu 24.04). The Reator doesn't run without it.
    if (process.env.APPIMAGE && app.commandLine.hasSwitch("no-sandbox")) {
      console.error(noSandboxMessage());
      dialog.showErrorBox("Reator LLM Local", noSandboxMessage());
      app.quit();
      return;
    }
    // The UI needs no camera, mic, notifications, etc.: deny every permission request.
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, callback) => callback(false));
    try {
      await ensureDaemon();
    } catch (err) {
      dialog.showErrorBox(
        "Reator LLM Local",
        tr(
          `Não foi possível iniciar o daemon.\n\n${err instanceof Error ? err.message : String(err)}`,
          `Couldn't start the daemon.\n\n${err instanceof Error ? err.message : String(err)}`,
        ),
      );
      app.quit();
      return;
    }
    if (process.platform === "linux") trayVisible = await hasTrayHost();
    await readLanguage();
    createAppMenu();
    createTray();
    ready = true;
    if (!hidden) createWindow();
    updates = startUpdates({ urlBase: URL_BASE, onStatus: onUpdateStatus, onLanguageChanged });
    tellDaemon(updates.controller.status());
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

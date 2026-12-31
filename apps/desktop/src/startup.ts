/**
 * "Iniciar com o Windows" (ADR-0007): the app's entry among the programs Windows opens when the
 * user signs in. Windows keeps the answer, not the Reator, so the Task Manager's own switch and
 * the tray's always say the same. Without importing Electron, so every rule is a unit test.
 */
import type { App } from "electron";

/** Windows' sign-in passes it: the app opens in the tray, without a window. */
export const HIDDEN = "--hidden";

/** The entry's name. The uninstaller removes it by this name (build/installer.nsh). */
export const ENTRY = "local.reator-llm-local";

type LoginItems = Pick<App, "getLoginItemSettings" | "setLoginItemSettings">;

/**
 * Only the installed Windows app: the portable exe runs from a temporary folder, and Linux and
 * macOS are beta.
 */
export const canStartWithWindows = (
  platform: NodeJS.Platform,
  packaged: boolean,
  env: NodeJS.ProcessEnv,
) => platform === "win32" && packaged && !env.PORTABLE_EXECUTABLE_FILE;

/** Off as well when the entry is there but switched off in the Task Manager. */
export const startsWithWindows = (app: LoginItems, exe: string) =>
  app.getLoginItemSettings({ path: exe }).launchItems.some((i) => i.name === ENTRY && i.enabled);

/** Only ever on the user's click: nothing switches it back on after the Task Manager. */
export const setStartWithWindows = (app: LoginItems, exe: string, on: boolean) =>
  app.setLoginItemSettings({ openAtLogin: on, name: ENTRY, path: exe, args: [HIDDEN] });

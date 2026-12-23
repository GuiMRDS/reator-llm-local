/**
 * What the shell does differently on each system (ADR-0022). Without Electron, so every rule is
 * a unit test.
 */
import { execFile } from "node:child_process";
import { tr } from "@reator-llm-local/shared";

/** Who draws the window's buttons, and where the page leaves room for them. */
export type WindowFrame = "right" | "left" | "native";

/** Windows and macOS: the page is the title bar. Linux: the desktop's own. */
export const frameOf = (platform: NodeJS.Platform): WindowFrame =>
  platform === "win32" ? "right" : platform === "darwin" ? "left" : "native";

/**
 * The environment for the Daemon without what the AppImage launcher adds for itself: its
 * folders in PATH, LD_LIBRARY_PATH and others would reach every Runtime the Daemon starts, and
 * they vanish when the app closes. Unchanged outside an AppImage.
 */
export function daemonEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  const { APPDIR: dir } = env;
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (!dir) {
      out[key] = value;
      continue;
    }
    if (["APPDIR", "APPIMAGE", "ARGV0", "OWD"].includes(key)) continue;
    if (!value.includes(dir)) {
      out[key] = value;
      continue;
    }
    const kept = value.split(":").filter((p) => p !== dir && !p.startsWith(`${dir}/`));
    if (kept.some(Boolean)) out[key] = kept.join(":");
  }
  return out;
}

export const noSandboxMessage = () =>
  tr(
    "Este Linux não deixa um AppImage usar a proteção do Chromium (sandbox), e o Reator não abre sem ela.\n\nInstale o pacote .deb da mesma versão: ele registra a permissão que falta. No Ubuntu 24.04 ou mais novo, use sempre o .deb.",
    "This Linux doesn't let an AppImage use Chromium's protection (sandbox), and the Reator doesn't open without it.\n\nInstall the .deb package of the same version: it registers the missing permission. On Ubuntu 24.04 or newer, always use the .deb.",
  );

/**
 * Whether the desktop shows tray icons (Linux): GNOME needs an extension for it, and without
 * one a window that hides on close would be lost. No answer counts as no tray.
 */
export function hasTrayHost(
  run: (file: string, args: string[]) => Promise<string> = (file, args) =>
    new Promise((resolve, reject) =>
      execFile(file, args, { timeout: 2000 }, (e, out) =>
        e ? reject(new Error(e.message)) : resolve(String(out)),
      ),
    ),
): Promise<boolean> {
  return run("gdbus", [
    "call",
    "--session",
    "--dest",
    "org.freedesktop.DBus",
    "--object-path",
    "/org/freedesktop/DBus",
    "--method",
    "org.freedesktop.DBus.NameHasOwner",
    "org.kde.StatusNotifierWatcher",
  ]).then(
    (out) => out.includes("true"),
    () => false,
  );
}

/** Whether release `a` is newer than `b` ("2.0.0"); a pre-release comes before its version. */
export function isNewer(a: string, b: string): boolean {
  const parse = (v: string) => {
    const [core = "", pre = ""] = v.replace(/^v/, "").split(/-(.*)/);
    return { n: core.split(".").map(Number), pre };
  };
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) {
    const d = (x.n[i] ?? 0) - (y.n[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  if (x.pre === y.pre) return false;
  return x.pre === "" || (y.pre !== "" && x.pre > y.pre);
}

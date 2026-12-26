/**
 * Updating the Linux and macOS packages (ADR-0024). The AppImage replaces its own file. A `.deb`
 * opens in the system's installer, which asks for the password (the Reator never does). A `.dmg`
 * opens in Finder and the app closes, because macOS doesn't replace an open app.
 */
import { execFile, spawn } from "node:child_process";
import { chmod, rename } from "node:fs/promises";
import path from "node:path";
import { tr, type UpdatePackage } from "@reator-llm-local/shared";
import { daemonEnv } from "./system.ts";

/** Which package runs here; null on Windows and in development. */
export function packageOf(
  platform: NodeJS.Platform,
  packaged: boolean,
  env: NodeJS.ProcessEnv,
): UpdatePackage | null {
  if (!packaged) return null;
  if (platform === "darwin") return "dmg";
  if (platform === "linux") return env.APPIMAGE ? "appimage" : "deb";
  return null;
}

/** The release's file for this machine (electron-builder.yml `artifactName`). */
export const packageName = (kind: UpdatePackage, version: string, arch: string) =>
  kind === "dmg"
    ? `Reator-LLM-Local-${version}-mac-${arch}.dmg`
    : `Reator-LLM-Local-${version}-linux-x64.${kind === "deb" ? "deb" : "AppImage"}`;

/**
 * The new AppImage in the old one's place, under the same name, so menu entries and shortcuts
 * keep working. A rename: the file is either the old one or the new one, never half.
 */
export async function replaceAppImage(file: string, current: string): Promise<void> {
  await chmod(file, 0o755);
  await rename(file, current);
}

/** Linux: opens `exe` once this process is gone, because the app only runs once at a time. */
export function openAfterExit(exe: string, pid = process.pid): void {
  spawn("/bin/sh", ["-c", 'tail --pid="$1" -f /dev/null; exec "$2"', "sh", `${pid}`, exe], {
    detached: true,
    stdio: "ignore",
    cwd: path.dirname(exe),
    env: daemonEnv(process.env),
  }).unref();
}

/** Whether the system's installer already put `version` in place. */
export function debInstalled(
  version: string,
  query: () => Promise<string> = () =>
    new Promise((resolve, reject) =>
      execFile(
        "dpkg-query",
        ["-W", "-f=${Status} ${Version}", "reator-llm-local"],
        { timeout: 5000 },
        (e, out) => (e ? reject(new Error(e.message)) : resolve(String(out))),
      ),
    ),
): Promise<boolean> {
  return query().then(
    (out) => out.trim().replace("~", "-") === `install ok installed ${version}`,
    () => false,
  );
}

/** Why the new version couldn't be put in place or opened, and what the user can do. */
export function packageProblem(kind: UpdatePackage, file: string, err: unknown): string {
  const why = err instanceof Error ? err.message : String(err);
  if (kind === "appimage")
    return tr(
      `Não foi possível trocar o AppImage (${why}). A versão nova foi conferida e está em ${file}: abra-a no lugar desta.`,
      `Couldn't replace the AppImage (${why}). The new version was checked and is at ${file}: open it instead of this one.`,
    );
  if (kind === "deb")
    return tr(
      `O sistema não abriu o instalador (${why}). O pacote foi conferido: instale pelo terminal com sudo apt install "${file}".`,
      `The system didn't open the installer (${why}). The package was checked: install it from the terminal with sudo apt install "${file}".`,
    );
  return tr(
    `O macOS não abriu o arquivo (${why}). Ele foi conferido e está em ${file}: abra-o, feche o Reator e arraste a versão nova para Aplicativos.`,
    `macOS didn't open the file (${why}). It was checked and is at ${file}: open it, close the Reator and drag the new version to Applications.`,
  );
}

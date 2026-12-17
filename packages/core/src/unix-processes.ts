/**
 * Linux and macOS processes for the CommandRunner (ADR-0019): which process runs which
 * executable, and whether a system service runs it. The parsers are pure, so every system's
 * tests cover them; the readers below only gather the text.
 */
import { execFile } from "node:child_process";
import { readFile, readdir, readlink } from "node:fs/promises";
import type { RuntimeService } from "@reator-llm-local/shared";

export interface ProcessInfo {
  pid: number;
  /** Full path of the executable; null when the system doesn't tell (another user's process). */
  exe: string | null;
  /** The command's first word when it is a full path (readable even for other users). */
  argv0: string | null;
}

/**
 * The systemd unit in a `/proc/<pid>/cgroup` text: a system unit (`/system.slice/x.service`)
 * or a user unit (`/user.slice/…/user@1000.service/…/x.service`). Programs started from a
 * terminal or a desktop menu live in a `.scope`, which is not a service.
 */
export function serviceFromCgroup(text: string): RuntimeService | null {
  const lines = text.split(/\r?\n/).filter(Boolean);
  // cgroup v2 ("0::/path") or the systemd hierarchy of v1 ("1:name=systemd:/path").
  const line =
    lines.find((l) => l.startsWith("0::")) ?? lines.find((l) => /:name=systemd:/.test(l));
  if (!line) return null;
  const cgPath = line.slice(line.indexOf(":", line.indexOf(":") + 1) + 1);
  const parts = cgPath.split("/").filter(Boolean);
  const unit = parts.at(-1);
  if (!unit?.endsWith(".service")) return null;
  const userIdx = parts.findIndex((p) => /^user@\d+\.service$/.test(p));
  if (userIdx >= 0) {
    // user@1000.service itself is the user's manager, not a service of theirs.
    return userIdx === parts.length - 1 ? null : { manager: "systemd-user", name: unit };
  }
  return parts[0] === "system.slice" ? { manager: "systemd", name: unit } : null;
}

/** `launchctl list`: "PID\tStatus\tLabel" lines; PID is "-" for agents that aren't running. */
export function parseLaunchctlList(text: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\d+)\s+\S+\s+(\S.*)$/.exec(line.trim());
    if (m) out.set(Number(m[1]), m[2]!.trim());
  }
  return out;
}

/**
 * A launchd label as a service. Apps opened from the Finder or at login appear as
 * `application.<bundle id>.<n>`: those are apps (like Ollama's menu bar app), not services.
 */
export function serviceFromLaunchdLabel(label: string | undefined): RuntimeService | null {
  if (!label || label.startsWith("application.")) return null;
  return { manager: "launchd", name: label };
}

/** `ps -axo pid=,comm=` on macOS: the pid and the executable's full path. */
export function parsePsComm(text: string): ProcessInfo[] {
  const out: ProcessInfo[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    const exe = m[2]!.startsWith("/") ? m[2]! : null;
    out.push({ pid: Number(m[1]), exe, argv0: exe });
  }
  return out;
}

/** A `/proc/<pid>/exe` link: a binary replaced while running reads "<path> (deleted)". */
export const procExe = (link: string): string => link.replace(/ \(deleted\)$/, "");

/** The command line's first word, when it is a full path. */
export function argv0Of(cmdline: string): string | null {
  const first = cmdline.split("\0")[0] ?? "";
  return first.startsWith("/") ? first : null;
}

const ps = (args: string[]) =>
  new Promise<string>((resolve) => {
    execFile(args[0]!, args.slice(1), { timeout: 5000 }, (err, stdout) =>
      resolve(err ? "" : String(stdout)),
    );
  });

/** Every process the system lists, with what it can tell about its executable. */
export async function listProcesses(platform: NodeJS.Platform): Promise<ProcessInfo[]> {
  if (platform === "darwin") return parsePsComm(await ps(["ps", "-axo", "pid=,comm="]));
  const pids = (await readdir("/proc").catch(() => [])).filter((d) => /^\d+$/.test(d));
  const out = await Promise.all(
    pids.map(async (d): Promise<ProcessInfo> => {
      const exe = await readlink(`/proc/${d}/exe`).then(procExe, () => null);
      const argv0 = await readFile(`/proc/${d}/cmdline`, "utf8").then(argv0Of, () => null);
      return { pid: Number(d), exe, argv0 };
    }),
  );
  return out.filter((p) => p.exe !== null || p.argv0 !== null);
}

/** The service that runs `pid`, if any (never needs administrator rights). */
export async function serviceOfPid(
  platform: NodeJS.Platform,
  pid: number,
): Promise<RuntimeService | null> {
  if (platform === "darwin") {
    return serviceFromLaunchdLabel(parseLaunchctlList(await ps(["launchctl", "list"])).get(pid));
  }
  const text = await readFile(`/proc/${pid}/cgroup`, "utf8").catch(() => "");
  return serviceFromCgroup(text);
}

/** The full path of the executable `pid` runs; null when gone or not ours to read. */
export async function exeOfPid(platform: NodeJS.Platform, pid: number): Promise<string | null> {
  if (platform === "darwin") {
    return (
      parsePsComm(`${pid} ${(await ps(["ps", "-p", String(pid), "-o", "comm="])).trim()}`)[0]
        ?.exe ?? null
    );
  }
  return readlink(`/proc/${pid}/exe`).then(procExe, () => null);
}

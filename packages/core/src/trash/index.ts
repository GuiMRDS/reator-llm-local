import os from "node:os";
import path from "node:path";
import { createLinuxTrash } from "./linux.ts";
import { createMacTrash } from "./macos.ts";
import type { Trash } from "./trash.ts";
import { createWindowsTrash } from "./windows.ts";

export { inTrash, LIXEIRA, ofTrash, type Trash, type TrashWords } from "./trash.ts";

export interface SystemTrashOptions {
  platform?: NodeJS.Platform;
  /** `$XDG_DATA_HOME` or ~/.local/share (Linux). */
  dataHome?: string;
  /** Where macOS files are noted: trash.json in the data folder. */
  stateFile?: string;
}

/** The trash of the system the Daemon runs on. */
export function systemTrash(o: SystemTrashOptions = {}): Trash {
  const platform = o.platform ?? process.platform;
  if (platform === "win32") return createWindowsTrash();
  if (platform === "darwin")
    return createMacTrash({
      stateFile: o.stateFile ?? path.join(os.tmpdir(), "reator-llm-local", "trash.json"),
    });
  return createLinuxTrash({
    dataHome: o.dataHome ?? path.join(os.homedir(), ".local", "share"),
    uid: process.getuid?.() ?? 0,
  });
}

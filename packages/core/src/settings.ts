import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_SETTINGS, Settings, type SettingsInput } from "@reator-llm-local/shared";

/** Where the user's choices survive restarts (settings.json in the data folder, ADR-0011). */
export interface SettingsStore {
  /** The saved settings; defaults when the file is missing or unreadable. */
  load(): Promise<Settings>;
  save(settings: Settings): Promise<void>;
}

/** JSON file, written atomically (tmp + rename). A BOM (Notepad, PowerShell 5.1) is ignored. */
export function createFileSettingsStore(file: string): SettingsStore {
  return {
    async load() {
      try {
        const text = await readFile(file, "utf8");
        const data: unknown = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
        const parsed = Settings.safeParse(data);
        return parsed.success ? parsed.data : DEFAULT_SETTINGS;
      } catch {
        return DEFAULT_SETTINGS;
      }
    },
    async save(settings) {
      await mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      await writeFile(tmp, JSON.stringify(settings, null, 1));
      await rename(tmp, file);
    },
  };
}

/** In memory, for tests. Missing parts take their defaults, as in the file. */
export function createMemorySettingsStore(
  initial: SettingsInput = DEFAULT_SETTINGS,
): SettingsStore {
  let saved = Settings.parse(initial);
  return {
    load: () => Promise.resolve(saved),
    save: (s) => {
      saved = s;
      return Promise.resolve();
    },
  };
}

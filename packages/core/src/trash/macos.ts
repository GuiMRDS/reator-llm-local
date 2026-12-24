/**
 * macOS: files go to the Trash through the system's own `trashItemAtURL`, which picks the right
 * trash for each disk. The system doesn't let an app list ~/.Trash without Full Disk Access,
 * which the Reator never asks for, so where each file went is noted in `trash.json`.
 */
import { execFile } from "node:child_process";
import { lstat, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { RecycledFile } from "../recycle-bin.ts";
import {
  alreadyThere,
  errorCode,
  exists,
  newestFirst,
  putBack,
  seenFrom,
  type Trash,
} from "./trash.ts";
import { tr } from "@reator-llm-local/shared";

const Entry = z.object({
  original: z.string(),
  binPath: z.string(),
  sizeBytes: z.number(),
  deletedAt: z.string(),
  /** The system refused to let it out once: it isn't offered again. */
  blocked: z.boolean().default(false),
});
type Entry = z.infer<typeof Entry>;

const MAX_ENTRIES = 500;

/**
 * Trashes one file (argv, never the script's text) and prints where it went. AppleScript and
 * not JavaScript: osascript's JavaScript crashes on methods that answer through two objects.
 */
const SCRIPT = `use framework "Foundation"
use scripting additions
on run argv
  set theURL to current application's NSURL's fileURLWithPath:(item 1 of argv)
  set theManager to current application's NSFileManager's defaultManager()
  set {ok, went, problem} to theManager's trashItemAtURL:theURL resultingItemURL:(reference) |error|:(reference)
  if ok as boolean then return (went's |path|()) as text
  error (problem's localizedDescription()) as text
end run`;

/** Moves one file to the Trash and answers its new path. */
export function trashItem(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "/usr/bin/osascript",
      ["-e", SCRIPT, file],
      { timeout: 30_000 },
      (err, stdout, stderr) => {
        const went = stdout.replace(/\n$/, "");
        if (!err && went.startsWith("/")) return resolve(went);
        const why =
          stderr.trim() ||
          (err?.signal
            ? `osascript: ${err.signal}`
            : tr("o sistema não respondeu", "the system didn't answer"));
        reject(
          new Error(
            tr(`Não foi possível mover para o Lixo: ${why}`, `Couldn't move to the Trash: ${why}`),
          ),
        );
      },
    );
  });
}

export interface MacTrashOptions {
  /** trash.json in the data folder. */
  stateFile: string;
  now?: () => Date;
  /** Tests replace the system's call. */
  trashItem?: (file: string) => Promise<string>;
  /** Tests replace the way back. */
  putBack?: (f: RecycledFile) => Promise<void>;
}

export function createMacTrash(o: MacTrashOptions): Trash {
  const now = o.now ?? (() => new Date());
  const toTrash = o.trashItem ?? trashItem;
  const back = o.putBack ?? putBack;

  const load = async (): Promise<Entry[]> => {
    try {
      const parsed: unknown = JSON.parse(await readFile(o.stateFile, "utf8"));
      return (Array.isArray(parsed) ? parsed : []).flatMap((x) => {
        const r = Entry.safeParse(x);
        return r.success ? [r.data] : [];
      });
    } catch {
      return [];
    }
  };
  // One change at a time: two Runtimes may delete at once.
  let queue: Promise<unknown> = Promise.resolve();
  const change = (edit: (entries: Entry[]) => Entry[]): Promise<void> => {
    const next = queue.then(async () => {
      const entries = edit(await load()).slice(0, MAX_ENTRIES);
      await mkdir(path.dirname(o.stateFile), { recursive: true });
      const tmp = `${o.stateFile}.tmp`;
      await writeFile(tmp, JSON.stringify(entries, null, 1), { mode: 0o600 });
      await rename(tmp, o.stateFile);
    });
    queue = next.catch(() => {});
    return next;
  };
  const forget = (binPath: string) => change((es) => es.filter((e) => e.binPath !== binPath));

  return {
    async recycle(files) {
      const done: RecycledFile[] = [];
      try {
        for (const f of files) {
          const { size } = await lstat(f);
          const binPath = await toTrash(f);
          const entry = {
            original: f,
            binPath,
            sizeBytes: size,
            deletedAt: now().toISOString(),
          };
          done.push(entry);
          await change((es) => [{ ...entry, blocked: false }, ...es]);
        }
      } catch (e) {
        // Half a split model is no model: what went comes back, if the system lets it.
        for (const f of done)
          await back(f)
            .then(() => forget(f.binPath))
            .catch(() => {});
        throw e;
      }
    },

    async recycled(dirs) {
      const seen = await seenFrom(dirs);
      const found: RecycledFile[] = [];
      for (const { blocked, ...e } of await load()) {
        const original = seen(e.original);
        if (blocked || original === null) continue;
        // Emptied, or already put back in the Finder. The size tells another file of that name.
        const s = await lstat(e.binPath).catch(() => null);
        if (s?.size !== e.sizeBytes) continue;
        found.push({ ...e, original });
      }
      return found.sort(newestFirst);
    },

    async unrecycle(files) {
      const known = new Set((await load()).map((e) => e.binPath));
      for (const f of files) {
        // Only what the Reator itself put there.
        if (!known.has(f.binPath) || !f.original.toLowerCase().endsWith(".gguf"))
          throw new Error(
            tr(
              `Não é um arquivo de modelo do Lixo: ${f.original}`,
              `Not a model file from the Trash: ${f.original}`,
            ),
          );
        if (await exists(f.original)) throw alreadyThere(f.original);
      }
      for (const f of files) {
        try {
          await back(f);
        } catch (e) {
          if (errorCode(e) !== "EPERM" && errorCode(e) !== "EACCES") throw e;
          await change((es) =>
            es.map((x) => (x.binPath === f.binPath ? { ...x, blocked: true } : x)),
          );
          throw new Error(
            tr(
              `O macOS não deixou o Reator tirar ${path.basename(f.original)} do Lixo. No Finder, abra o Lixo e use "Colocar de volta", ou arraste o arquivo para ${path.dirname(f.original)}.`,
              `macOS didn't let the Reator take ${path.basename(f.original)} out of the Trash. In Finder, open the Trash and use "Put Back", or drag the file to ${path.dirname(f.original)}.`,
            ),
            { cause: e },
          );
        }
        await forget(f.binPath);
      }
    },
  };
}

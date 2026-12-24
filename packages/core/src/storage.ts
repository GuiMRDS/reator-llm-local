import { mkdir, readFile, rename, stat, statfs, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  ReinstallHint,
  RemovedModel,
  type Recovery,
  type RuntimeView,
  type StorageDrive,
  type StorageModel,
  type StorageView,
  tr,
} from "@reator-llm-local/shared";
import type { RuntimeProvider } from "./provider.ts";

/**
 * Armazenamento and Removidos (ADR-0016): what the models take on each drive, and every model
 * that left the disk with the command that brings it back. Names and numbers only.
 */

/** A model seen on the disk, with the way back computed while it was there. */
interface KnownModel {
  runtimeId: string;
  modelId: string;
  /** Seen while the Runtime was on: some list other ids then (LM Studio's keys). */
  online: boolean;
  sizeBytes: number | null;
  reinstall: ReinstallHint | null;
}

export interface RemovedState {
  entries: RemovedModel[];
  known: KnownModel[];
  lastId: number;
}

export interface RemovedStore {
  load(): Promise<RemovedState>;
  save(state: RemovedState): Promise<void>;
}

const EMPTY: RemovedState = { entries: [], known: [], lastId: 0 };

/** removed.json, written atomically. Broken entries are skipped; a broken file starts empty. */
export function createFileRemovedStore(file: string): RemovedStore {
  return {
    async load() {
      try {
        const text = await readFile(file, "utf8");
        const data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as {
          entries?: unknown;
          known?: unknown;
          lastId?: unknown;
        } | null;
        const entries = (Array.isArray(data?.entries) ? data.entries : []).flatMap((x) => {
          const r = RemovedModel.safeParse(x);
          return r.success ? [r.data] : [];
        });
        const known = (Array.isArray(data?.known) ? data.known : []).flatMap((x): KnownModel[] => {
          const k = x as Partial<KnownModel> | null;
          if (typeof k?.runtimeId !== "string" || typeof k.modelId !== "string") return [];
          const hint = ReinstallHint.safeParse(k.reinstall);
          return [
            {
              runtimeId: k.runtimeId,
              modelId: k.modelId,
              online: k.online === true,
              sizeBytes: typeof k.sizeBytes === "number" ? k.sizeBytes : null,
              reinstall: hint.success ? hint.data : null,
            },
          ];
        });
        const saved = typeof data?.lastId === "number" ? data.lastId : 0;
        return { entries, known, lastId: Math.max(saved, ...entries.map((e) => e.id), 0) };
      } catch {
        return { ...EMPTY };
      }
    },
    async save(state) {
      await mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      await writeFile(tmp, JSON.stringify(state));
      await rename(tmp, file);
    },
  };
}

export function createMemoryRemovedStore(initial: RemovedState = EMPTY): RemovedStore & {
  saved: RemovedState;
} {
  const store = {
    saved: initial,
    load: () => Promise.resolve(store.saved),
    save: (s: RemovedState) => {
      store.saved = s;
      return Promise.resolve();
    },
  };
  return store;
}

export interface RemovedLog {
  start(): Promise<void>;
  /**
   * Feed every snapshot. A model that vanishes from a Runtime's listing while its other models
   * stay (and the Runtime didn't switch on or off) becomes an "outside" entry; a model that
   * shows up again leaves the list.
   */
  observe(runtimes: RuntimeView[]): void;
  /** The user deleted it through the Reator: replaces any entry of the same model. */
  recordDeleted(r: {
    runtimeId: string;
    modelId: string;
    sizeBytes: number | null;
    reinstall: ReinstallHint;
  }): void;
  /** Forgets one entry; false when there is none with that id. */
  forget(id: number): boolean;
  /** Newest first. */
  list(): RemovedModel[];
  subscribe(listener: (list: RemovedModel[]) => void): () => void;
  /** Resolves when pending hints and writes are done. */
  flush(): Promise<void>;
}

export interface RemovedLogOptions {
  store?: RemovedStore;
  now?: () => Date;
  /** The way back of a model on the disk now (the Provider's modelDisk). */
  hint?: (runtimeId: string, modelId: string) => Promise<ReinstallHint | null>;
  max?: number;
}

/** "llama3" and "llama3:latest" are one Ollama model. */
const same = (runtimeId: string, a: string, b: string) =>
  a === b || (runtimeId === "ollama" && a.replace(/:latest$/, "") === b.replace(/:latest$/, ""));

export function createRemovedLog(opts: RemovedLogOptions = {}): RemovedLog {
  const now = opts.now ?? (() => new Date());
  const max = opts.max ?? 500;
  const listeners = new Set<(list: RemovedModel[]) => void>();
  let entries: RemovedModel[] = [];
  let known: KnownModel[] = [];
  let seq = 0;
  let writing: Promise<void> = Promise.resolve();
  let hints: Promise<unknown> = Promise.resolve();

  const changed = (publishList: boolean) => {
    const store = opts.store;
    if (store) {
      const state: RemovedState = { entries, known, lastId: seq };
      writing = writing.then(() => store.save(state)).catch(() => {});
    }
    if (!publishList) return;
    for (const l of listeners) {
      try {
        l(entries);
      } catch {
        /* a broken listener must not stop the log */
      }
    }
  };

  const add = (e: Omit<RemovedModel, "id">) => {
    entries = [{ ...e, id: ++seq }, ...entries].slice(0, max);
  };

  return {
    async start() {
      const saved = (await opts.store?.load()) ?? EMPTY;
      entries = [...saved.entries].sort((a, b) => b.id - a.id);
      known = [...saved.known];
      seq = Math.max(saved.lastId, ...entries.map((e) => e.id), 0);
    },

    observe(runtimes) {
      let listChanged = false;
      let knownChanged = false;
      for (const r of runtimes) {
        if (r.state === "not_installed") continue;
        // Listings are compared only with what was seen in the same state: LM Studio lists
        // its API keys while on and file paths while off.
        const online = r.state === "running";
        const ids = r.models.map((m) => m.id);
        const has = (id: string) => ids.some((x) => same(r.id, x, id));

        // Back on the disk (downloaded again, outside or by the Reator): out of Removidos.
        const before = entries.length;
        entries = entries.filter((e) => e.runtimeId !== r.id || !has(e.modelId));
        if (entries.length !== before) listChanged = true;

        // Gone while the others stayed: it left the disk. An empty listing proves nothing
        // (folders changed, the Runtime didn't answer).
        if (ids.length > 0) {
          const gone = known.filter(
            (k) => k.runtimeId === r.id && k.online === online && !has(k.modelId),
          );
          for (const k of gone) {
            const listed = entries.some(
              (e) => e.runtimeId === r.id && same(r.id, e.modelId, k.modelId),
            );
            if (!listed) {
              add({
                runtimeId: r.id,
                modelId: k.modelId,
                sizeBytes: k.sizeBytes,
                removedAt: now().toISOString(),
                how: "outside",
                reinstall: k.reinstall ?? { command: null, repo: null, guessed: false },
              });
              listChanged = true;
            }
            known = known.filter(
              (x) => !(x.runtimeId === r.id && same(r.id, x.modelId, k.modelId)),
            );
            knownChanged = true;
          }
        }

        for (const m of r.models) {
          const k = known.find(
            (x) => x.runtimeId === r.id && x.online === online && x.modelId === m.id,
          );
          if (k) {
            if (k.sizeBytes !== m.sizeBytes && m.sizeBytes !== null) {
              k.sizeBytes = m.sizeBytes;
              knownChanged = true;
            }
            continue;
          }
          const fresh: KnownModel = {
            runtimeId: r.id,
            modelId: m.id,
            online,
            sizeBytes: m.sizeBytes,
            reinstall: null,
          };
          known.push(fresh);
          knownChanged = true;
          if (opts.hint) {
            const ask = opts.hint(r.id, m.id).then(
              (h) => {
                if (h) {
                  fresh.reinstall = h;
                  changed(false);
                }
              },
              () => {},
            );
            hints = Promise.all([hints, ask]);
          }
        }
      }
      if (listChanged || knownChanged) changed(listChanged);
    },

    recordDeleted(r) {
      entries = entries.filter(
        (e) => !(e.runtimeId === r.runtimeId && same(r.runtimeId, e.modelId, r.modelId)),
      );
      known = known.filter(
        (k) => !(k.runtimeId === r.runtimeId && same(r.runtimeId, k.modelId, r.modelId)),
      );
      add({
        runtimeId: r.runtimeId,
        modelId: r.modelId,
        sizeBytes: r.sizeBytes,
        removedAt: now().toISOString(),
        how: "reator",
        reinstall: r.reinstall,
      });
      changed(true);
    },

    forget(id) {
      const before = entries.length;
      entries = entries.filter((e) => e.id !== id);
      if (entries.length === before) return false;
      changed(true);
      return true;
    },

    list: () => entries,

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async flush() {
      await hints;
      await writing;
    },
  };
}

/** Below this share or this many bytes free, a drive is "low" (ADR-0016). */
export const LOW_FREE_SHARE = 0.1;
export const LOW_FREE_BYTES = 20e9;

/**
 * The drive a folder is on: its letter on Windows ("C:\\"); elsewhere the mount point, found
 * by climbing from the nearest folder that exists until the device changes, because there
 * every disk hangs under "/" (ADR-0019).
 */
export async function driveOf(
  dir: string,
  platform: NodeJS.Platform = process.platform,
  /** The device a path is on; null when it doesn't exist (tests replace it). */
  deviceOf: (p: string) => Promise<number | bigint | null> = (p) =>
    stat(p).then(
      (s) => s.dev,
      () => null,
    ),
): Promise<string> {
  const p = platform === "win32" ? path.win32 : path.posix;
  let cur = p.resolve(dir);
  if (platform === "win32") return p.parse(cur).root;
  let dev = await deviceOf(cur);
  while (dev === null) {
    const up = p.dirname(cur);
    if (up === cur) return cur;
    cur = up;
    dev = await deviceOf(cur);
  }
  for (;;) {
    const up = p.dirname(cur);
    if (up === cur || (await deviceOf(up)) !== dev) return cur;
    cur = up;
  }
}

export interface StorageOptions {
  providers: RuntimeProvider[];
  snapshot: () => { runtimes: RuntimeView[] };
  removed: () => RemovedModel[];
  /** Total and free bytes of a drive; default `fs.statfs`. */
  space?: (root: string) => Promise<{ totalBytes: number; freeBytes: number } | null>;
}

const statfsSpace = async (root: string) => {
  try {
    const s = await statfs(root);
    return { totalBytes: s.blocks * s.bsize, freeBytes: s.bavail * s.bsize };
  } catch {
    return null;
  }
};

/** Why "Apagar" is off for this model now, in the user's words; null when it can go. */
function blockedReason(r: RuntimeView, p: RuntimeProvider, loaded: boolean): string | null {
  if (!p.deleteModel)
    return tr(
      `${r.displayName} não apaga modelos pelo Reator.`,
      `${r.displayName} doesn't delete models through the Reator.`,
    );
  if (loaded) return tr("Descarregue antes de apagar.", "Unload it before deleting.");
  if (r.pendingAction)
    return tr(
      `${r.displayName} está ocupado com outra ação.`,
      `${r.displayName} is busy with another action.`,
    );
  if (p.diskNeedsRunning && r.state !== "running") {
    return tr(`Ligue o ${r.displayName} para apagar.`, `Start ${r.displayName} to delete.`);
  }
  return null;
}

/** GET /api/storage: drives, models largest first, Removidos. */
export async function storageView(o: StorageOptions): Promise<StorageView> {
  const space = o.space ?? statfsSpace;
  const byId = new Map(o.providers.map((p) => [p.id, p]));
  const models: StorageModel[] = [];
  const roots = new Set<string>();
  for (const r of o.snapshot().runtimes) {
    const p = byId.get(r.id);
    if (!p || r.state === "not_installed") continue;
    for (const d of p.modelDirs?.() ?? []) roots.add(await driveOf(d));
    for (const m of r.models) {
      const disk = await p.modelDisk?.(m.id).catch(() => null);
      const drive = disk ? await driveOf(disk.dir) : null;
      if (drive) roots.add(drive);
      models.push({
        runtimeId: r.id,
        modelId: m.id,
        sizeBytes: m.sizeBytes,
        freedBytes: disk?.freedBytes ?? null,
        drive,
        reinstall: disk?.reinstall ?? { command: null, repo: null, guessed: false },
        blocked: blockedReason(r, p, m.loaded !== null),
      });
    }
  }
  models.sort(
    (a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0) || a.modelId.localeCompare(b.modelId),
  );

  const drives: StorageDrive[] = [];
  for (const root of [...roots].sort()) {
    const s = await space(root);
    if (!s) continue;
    const modelsBytes = models
      .filter((m) => m.drive === root)
      .reduce((sum, m) => sum + (m.sizeBytes ?? 0), 0);
    drives.push({
      root,
      ...s,
      modelsBytes,
      low: s.freeBytes < s.totalBytes * LOW_FREE_SHARE || s.freeBytes < LOW_FREE_BYTES,
    });
  }
  // How "Recuperar" would bring each removed model back, read now (the Recycle Bin changes).
  const removed = await Promise.all(
    o.removed().map(async (e): Promise<RemovedModel> => {
      const p = byId.get(e.runtimeId);
      let recovery: Recovery = "command";
      if (p?.recoverModel) {
        const how = await p
          .recoveryOf?.(e.modelId, e.reinstall.repo ?? undefined)
          .catch(() => null);
        recovery = how ?? "command";
      } else if (p?.pullModel) {
        recovery = "pull";
      }
      return { ...e, recovery };
    }),
  );
  return {
    drives,
    models,
    removed,
    pullable: o.providers.filter((p) => typeof p.pullModel === "function").map((p) => p.id),
    recoverable: o.providers
      .filter((p) => typeof p.recoverModel === "function" || typeof p.pullModel === "function")
      .map((p) => p.id),
  };
}

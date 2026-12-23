/**
 * Linux: the freedesktop.org trash (Trash specification 1.0), the one the file managers show.
 * A trashed file is `files/<name>`, and `info/<name>.trashinfo` says where it came from. Files
 * on the home folder's disk go to `$XDG_DATA_HOME/Trash`; on another disk, to the trash at its
 * top, because moving 18 GB between disks would be a copy and a delete.
 */
import { lstat, mkdir, open, readFile, readdir, realpath, unlink } from "node:fs/promises";
import path from "node:path";
import type { RecycledFile } from "../recycle-bin.ts";
import { driveOf } from "../storage.ts";
import {
  alreadyThere,
  errorCode,
  exists,
  moveNoReplace,
  newestFirst,
  putBack,
  seenFrom,
  type Trash,
} from "./trash.ts";
import { tr } from "@reator-llm-local/shared";

export interface LinuxTrashOptions {
  /** `$XDG_DATA_HOME` or ~/.local/share. */
  dataHome: string;
  uid: number;
  now?: () => Date;
  /** The top folder of the disk a path is on (tests replace it). */
  topOf?: (p: string) => Promise<string>;
}

const p2 = (n: number) => String(n).padStart(2, "0");
/** The specification's date: local time, without a zone. */
export const trashDate = (d: Date) =>
  `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;

const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

/** A `.trashinfo` text: the path (absolute, or relative to the disk's top) and when. */
export function parseTrashInfo(text: string): { path: string; deletedAt: string } | null {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== "[Trash Info]") return null;
  const value = (key: string) =>
    lines
      .find((l) => l.startsWith(`${key}=`))
      ?.slice(key.length + 1)
      .trim();
  const raw = value("Path");
  if (!raw) return null;
  try {
    const at = new Date(value("DeletionDate") ?? "");
    return {
      path: decodeURIComponent(raw),
      deletedAt: (Number.isNaN(at.getTime()) ? new Date(0) : at).toISOString(),
    };
  } catch {
    return null; // a broken % sequence
  }
}

interface Can {
  /** Holds `files/` and `info/`. */
  dir: string;
  /** What relative paths start from; null in the home trash, where they are absolute. */
  top: string | null;
}

export function createLinuxTrash(o: LinuxTrashOptions): Trash {
  const now = o.now ?? (() => new Date());
  const topOf = o.topOf ?? ((p: string) => driveOf(p, "linux"));
  const home: Can = { dir: path.join(o.dataHome, "Trash"), top: null };

  /** The disk's shared `.Trash` counts only as the specification asks: a real, sticky folder. */
  const sharedOk = async (top: string) => {
    const s = await lstat(path.join(top, ".Trash")).catch(() => null);
    return !!s?.isDirectory() && (s.mode & 0o1000) !== 0;
  };
  /** A folder of this user's, not a link someone else put there. */
  const mine = async (dir: string) => {
    const s = await lstat(dir).catch(() => null);
    return !!s?.isDirectory() && s.uid === o.uid;
  };

  /** The trash for a file, made when missing. Throws when its disk can't have one. */
  async function canFor(file: string): Promise<Can> {
    const top = await topOf(path.dirname(file));
    let can: Can;
    if ((await topOf(home.dir)) === top) can = home;
    else {
      const shared = path.join(top, ".Trash", String(o.uid));
      const own = path.join(top, `.Trash-${o.uid}`);
      let dir = own;
      if (await sharedOk(top)) {
        await mkdir(shared, { mode: 0o700 }).catch(() => {});
        if (await mine(shared)) dir = shared;
      }
      if (dir === own) await mkdir(own, { mode: 0o700 }).catch(() => {});
      if (!(await mine(dir))) {
        throw new Error(
          tr(
            `O disco em ${top} não aceita uma Lixeira, então nada foi apagado. Apague o arquivo por fora do Reator, se quiser mesmo.`,
            `The disk at ${top} can't hold a Trash, so nothing was deleted. Delete the file outside the Reator if you really want to.`,
          ),
        );
      }
      can = { dir, top };
    }
    for (const sub of ["files", "info"])
      await mkdir(path.join(can.dir, sub), { recursive: true, mode: 0o700 });
    return can;
  }

  async function trashOne(file: string): Promise<RecycledFile> {
    const can = await canFor(file);
    const s = await lstat(file);
    const at = now();
    // The disk's top is a real path, so a relative one starts from the folder's real path.
    const where =
      can.top === null
        ? file
        : path.relative(
            can.top,
            path.join(await realpath(path.dirname(file)), path.basename(file)),
          );
    const { name, ext } = path.parse(file);
    for (let i = 1; ; i++) {
      const as = i === 1 ? `${name}${ext}` : `${name}.${i}${ext}`;
      const info = path.join(can.dir, "info", `${as}.trashinfo`);
      const target = path.join(can.dir, "files", as);
      // The info file first, only if new: that is what reserves the name.
      let handle;
      try {
        handle = await open(info, "wx", 0o600);
      } catch (e) {
        if (errorCode(e) === "EEXIST") continue;
        throw e;
      }
      try {
        try {
          await handle.writeFile(
            `[Trash Info]\nPath=${encodePath(where)}\nDeletionDate=${trashDate(at)}\n`,
          );
        } finally {
          await handle.close();
        }
        await moveNoReplace(file, target);
      } catch (e) {
        await unlink(info).catch(() => {});
        // A file without its info already has this name: try the next.
        if (errorCode(e) === "EEXIST") continue;
        throw e;
      }
      return { original: file, binPath: target, sizeBytes: s.size, deletedAt: at.toISOString() };
    }
  }

  const infoOf = (binPath: string) =>
    path.join(path.dirname(path.dirname(binPath)), "info", `${path.basename(binPath)}.trashinfo`);
  const isTrashDir = (dir: string) => {
    const uid = String(o.uid);
    return (
      dir === home.dir ||
      path.basename(dir) === `.Trash-${uid}` ||
      (path.basename(dir) === uid && path.basename(path.dirname(dir)) === ".Trash")
    );
  };

  async function restoreOne(f: RecycledFile): Promise<void> {
    await putBack(f);
    await unlink(infoOf(f.binPath)).catch(() => {});
  }

  return {
    async recycle(files) {
      const done: RecycledFile[] = [];
      try {
        for (const f of files) done.push(await trashOne(f));
      } catch (e) {
        // Half a split model is no model: what went comes back.
        for (const f of done) await restoreOne(f).catch(() => {});
        throw e;
      }
    },

    async recycled(dirs) {
      const seen = await seenFrom(dirs);
      const cans = new Map<string, Can>([[home.dir, home]]);
      for (const dir of dirs) {
        const top = await topOf(dir);
        const own = path.join(top, `.Trash-${o.uid}`);
        cans.set(own, { dir: own, top });
        if (await sharedOk(top)) {
          const shared = path.join(top, ".Trash", String(o.uid));
          cans.set(shared, { dir: shared, top });
        }
      }
      const found: RecycledFile[] = [];
      for (const can of cans.values()) {
        // The home trash is this user's by its place; it may be a link to another folder.
        if (can !== home && !(await mine(can.dir))) continue;
        const infos = await readdir(path.join(can.dir, "info")).catch(() => [] as string[]);
        for (const name of infos) {
          if (!name.endsWith(".trashinfo")) continue;
          const info = await readFile(path.join(can.dir, "info", name), "utf8")
            .then(parseTrashInfo)
            .catch(() => null);
          if (!info || !info.path.toLowerCase().endsWith(".gguf")) continue;
          const original = seen(path.resolve(can.top ?? "/", info.path));
          if (original === null) continue;
          const binPath = path.join(can.dir, "files", name.slice(0, -".trashinfo".length));
          const s = await lstat(binPath).catch(() => null);
          if (!s || !(s.isFile() || s.isSymbolicLink())) continue;
          found.push({ original, binPath, sizeBytes: s.size, deletedAt: info.deletedAt });
        }
      }
      return found.sort(newestFirst);
    },

    async unrecycle(files) {
      for (const f of files) {
        const sub = path.dirname(f.binPath);
        if (
          !path.isAbsolute(f.original) ||
          !f.original.toLowerCase().endsWith(".gguf") ||
          path.basename(sub) !== "files" ||
          !isTrashDir(path.dirname(sub))
        )
          throw new Error(
            tr(
              `Não é um arquivo de modelo da Lixeira: ${f.original}`,
              `Not a model file from the Trash: ${f.original}`,
            ),
          );
        if (await exists(f.original)) throw alreadyThere(f.original);
      }
      for (const f of files) await restoreOne(f);
    },
  };
}

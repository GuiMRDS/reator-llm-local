/**
 * The system's trash for model files (ADR-0016, ADR-0021), behind the CommandRunner. Files are
 * only ever moved: nothing here deletes a model or writes over an existing file.
 */
import { link, lstat, mkdir, realpath, rename, unlink } from "node:fs/promises";
import path from "node:path";
import type { HostInfo } from "@reator-llm-local/shared";
import { isInside, pathKey } from "../paths.ts";
import type { RecycledFile } from "../recycle-bin.ts";
import { tr } from "@reator-llm-local/shared";

export interface Trash {
  /** Moves files to the trash; when one can't go, those already moved come back. */
  recycle(files: string[]): Promise<void>;
  /** The `.gguf` files in the trash that came from inside `dirs`, newest deletion first. */
  recycled(dirs: string[]): Promise<RecycledFile[]>;
  /** Puts files back where they were; never over an existing file. */
  unrecycle(files: RecycledFile[]): Promise<void>;
}

export const errorCode = (e: unknown) => (e as NodeJS.ErrnoException | null)?.code;

/** Whether something is at `p`, a broken link included. An error other than "not there" throws. */
export async function exists(p: string): Promise<boolean> {
  try {
    await lstat(p);
    return true;
  } catch (e) {
    if (errorCode(e) === "ENOENT" || errorCode(e) === "ENOTDIR") return false;
    throw e;
  }
}

/**
 * Moves a file inside one disk without ever replacing another. rename() would replace the
 * target on Linux and macOS, so the new name is made with link(), which refuses an existing
 * one. Disks without hard links (exFAT) and symbolic links are checked, then renamed.
 */
export async function moveNoReplace(from: string, to: string): Promise<void> {
  if (await linkTo(from, to)) {
    try {
      await unlink(from);
    } catch (e) {
      // The old name can't go: the new one goes, so the file keeps a single name.
      await unlink(to);
      throw e;
    }
    return;
  }
  if (await exists(to))
    throw Object.assign(
      new Error(tr(`Já existe um arquivo em ${to}`, `There is already a file at ${to}`)),
      { code: "EEXIST" },
    );
  await rename(from, to);
}

const NO_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"]);

/** Gives the file a second name; false where that can't be done (no hard links, a link). */
async function linkTo(from: string, to: string): Promise<boolean> {
  if ((await lstat(from)).isSymbolicLink()) return false;
  try {
    await link(from, to);
    return true;
  } catch (e) {
    if (NO_LINKS.has(errorCode(e) ?? "")) return false;
    throw e;
  }
}

/** Puts `binPath` back at `original`, making its folder again when it went away. */
export async function putBack(f: RecycledFile): Promise<void> {
  await mkdir(path.dirname(f.original), { recursive: true });
  try {
    await moveNoReplace(f.binPath, f.original);
  } catch (e) {
    if (errorCode(e) === "EEXIST") throw alreadyThere(f.original);
    throw e;
  }
}

export const alreadyThere = (original: string) =>
  new Error(
    tr(
      `Já existe um arquivo em ${original}: nada foi restaurado por cima dele.`,
      `There is already a file at ${original}: nothing was restored over it.`,
    ),
  );

/**
 * The trash may know a file by its real path while the model folder is reached through a
 * link: answers the path as seen from `dirs`, or null when it came from somewhere else.
 */
export async function seenFrom(dirs: string[]): Promise<(original: string) => string | null> {
  const roots = await Promise.all(
    dirs.map(async (dir) => ({ dir, real: await realpath(dir).catch(() => dir) })),
  );
  return (original) => {
    for (const { dir, real } of roots) {
      if (isInside(original, dir)) return original;
      if (pathKey(real) !== pathKey(dir) && isInside(original, real))
        return path.join(dir, path.relative(real, original));
    }
    return null;
  };
}

export const newestFirst = (a: RecycledFile, b: RecycledFile) =>
  b.deletedAt.localeCompare(a.deletedAt);

/** The trash's name in the user's words (HostInfo.trash). */
export type TrashWords = Pick<HostInfo["trash"], "name" | "gender">;
export const LIXEIRA: TrashWords = {
  get name() {
    return tr("Lixeira", "Recycle Bin");
  },
  gender: "f",
};
/** "da Lixeira", "do Lixo"; "from the Recycle Bin". */
export const ofTrash = (t: TrashWords) =>
  tr(`${t.gender === "f" ? "da" : "do"} ${t.name}`, `from the ${t.name}`);
/** "na Lixeira", "no Lixo"; "in the Trash". */
export const inTrash = (t: TrashWords) =>
  tr(`${t.gender === "f" ? "na" : "no"} ${t.name}`, `in the ${t.name}`);

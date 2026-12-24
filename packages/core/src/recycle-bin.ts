/**
 * Reading and undoing the Windows Recycle Bin for model files (ADR-0016). Windows keeps each
 * deleted file as two files in `<drive>\$Recycle.Bin\<SID>\`: `$R<id>.<ext>` (the content) and
 * `$I<id>.<ext>` (where it came from, its size and when it was deleted). Restoring is putting
 * `$R` back where `$I` says and dropping `$I`, which is what Explorer's "Restaurar" does.
 * Only the win32 CommandRunner uses this (the seam keeps Windows out of the Providers).
 */
import { readdir, readFile, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { isInside } from "./paths.ts";
import { tr } from "@reator-llm-local/shared";

/** One file waiting in the Recycle Bin. */
export interface RecycledFile {
  /** Where it was before it was deleted, absolute. */
  original: string;
  /** The `$R…` file holding its content. */
  binPath: string;
  sizeBytes: number;
  /** ISO timestamp. */
  deletedAt: string;
}

/** FILETIME (100 ns since 1601-01-01) to ISO. */
function filetimeIso(buf: Buffer, offset: number): string {
  const ticks = buf.readBigUInt64LE(offset);
  const ms = Number(ticks / 10_000n) - 11_644_473_600_000;
  return new Date(ms).toISOString();
}

/**
 * The content of a `$I` file: version 2 (Windows 10+) has the path's length then the path;
 * version 1 (Vista to 8.1) a fixed 260-character field. Null when it isn't one.
 */
export function parseRecycleInfo(
  buf: Buffer,
): { original: string; sizeBytes: number; deletedAt: string } | null {
  if (buf.length < 28) return null;
  const version = buf.readBigUInt64LE(0);
  const sizeBytes = Number(buf.readBigUInt64LE(8));
  const deletedAt = filetimeIso(buf, 16);
  let raw: string;
  if (version === 2n) {
    const chars = buf.readUInt32LE(24);
    if (chars <= 0 || 28 + chars * 2 > buf.length) return null;
    raw = buf.toString("utf16le", 28, 28 + chars * 2);
  } else if (version === 1n) {
    if (buf.length < 24 + 520) return null;
    raw = buf.toString("utf16le", 24, 24 + 520);
  } else {
    return null;
  }
  const original = raw.split("\0")[0] ?? "";
  return original ? { original, sizeBytes, deletedAt } : null;
}

const insideAny = (file: string, dirs: string[]) => dirs.some((d) => isInside(file, d));

/**
 * The `.gguf` files in the Recycle Bins of the drives of `dirs` that came from inside one of
 * them, newest deletion first. Other users' bins can't be read and are skipped.
 */
export async function listRecycled(
  dirs: string[],
  /** The Recycle Bin folder of a drive root (tests point it elsewhere). */
  binOf: (root: string) => string = (root) => path.join(root, "$Recycle.Bin"),
): Promise<RecycledFile[]> {
  const roots = [...new Set(dirs.map((d) => path.parse(path.resolve(d)).root.toUpperCase()))];
  const found: RecycledFile[] = [];
  for (const root of roots) {
    const bin = binOf(root);
    const sids = await readdir(bin).catch(() => [] as string[]);
    for (const sid of sids) {
      const dir = path.join(bin, sid);
      const names = await readdir(dir).catch(() => [] as string[]);
      for (const name of names) {
        if (!name.startsWith("$I") || !name.toLowerCase().endsWith(".gguf")) continue;
        const info = await readFile(path.join(dir, name))
          .then(parseRecycleInfo)
          .catch(() => null);
        if (!info || !insideAny(info.original, dirs)) continue;
        const binPath = path.join(dir, `$R${name.slice(2)}`);
        if (!(await stat(binPath).catch(() => null))?.isFile()) continue;
        found.push({ ...info, binPath });
      }
    }
  }
  return found.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
}

/**
 * Puts files back where they were. Refuses anything but a `.gguf` coming from a `$R` file of
 * a Recycle Bin, and never overwrites: a file already at the original place stops it.
 */
export async function restoreRecycled(files: RecycledFile[]): Promise<void> {
  for (const f of files) {
    const base = path.basename(f.binPath);
    const binDir = path.dirname(path.dirname(f.binPath));
    if (
      !path.isAbsolute(f.original) ||
      !f.original.toLowerCase().endsWith(".gguf") ||
      !base.startsWith("$R") ||
      path.basename(binDir).toLowerCase() !== "$recycle.bin"
    ) {
      throw new Error(
        tr(
          `Não é um arquivo de modelo da Lixeira: ${f.original}`,
          `Not a model file from the Recycle Bin: ${f.original}`,
        ),
      );
    }
    if (await stat(f.original).catch(() => null)) {
      throw new Error(
        tr(
          `Já existe um arquivo em ${f.original}: nada foi restaurado por cima dele.`,
          `There is already a file at ${f.original}: nothing was restored over it.`,
        ),
      );
    }
  }
  for (const f of files) {
    await rename(f.binPath, f.original);
    const info = path.join(path.dirname(f.binPath), `$I${path.basename(f.binPath).slice(2)}`);
    await unlink(info).catch(() => {});
  }
}

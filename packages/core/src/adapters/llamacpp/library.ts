import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { GgufSummary } from "../../gguf/summary.ts";
import { readGgufSummary, splitParts } from "../../gguf/summary.ts";

/** One model of the library: a .gguf file, or every part of a split one. */
export interface LibraryModel {
  /** "<folder name>/<path inside it>", with forward slashes: stable when folders are added. */
  id: string;
  /** What llama-server gets in `-m`: the file, or the first part. */
  file: string;
  sizeBytes: number;
  mtimeMs: number;
}

const PART = /-(\d{5})-of-(\d{5})\.gguf$/i;

/** Folder labels: the folder's name, numbered when two folders share it. */
export function folderLabels(dirs: string[]): string[] {
  const seen = new Map<string, number>();
  return dirs.map((d) => {
    const base = path.basename(path.resolve(d)) || path.resolve(d).replace(/[:\\/]+/g, "");
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base} (${n})`;
  });
}

/**
 * Where a model id ("<folder label>/<relative path>") points, even when the file is gone:
 * recovering a removed model puts it back there (ADR-0016). Null for an id outside the folders
 * or one that climbs out of its folder.
 */
export function fileForId(dirs: string[], modelId: string): string | null {
  const labels = folderLabels(dirs);
  for (const [i, label] of labels.entries()) {
    if (!modelId.startsWith(`${label}/`)) continue;
    const rel = modelId.slice(label.length + 1);
    if (!rel.toLowerCase().endsWith(".gguf")) return null;
    const dir = path.resolve(dirs[i]!);
    const file = path.resolve(dir, ...rel.split("/"));
    return file.startsWith(dir + path.sep) ? file : null;
  }
  return null;
}

/**
 * The .gguf models in the user's folders (recursive). Vision projectors (`mmproj*`) are not
 * models; a split model shows once, as its first part, with the size of all parts.
 */
export async function scanLibrary(dirs: string[]): Promise<LibraryModel[]> {
  const labels = folderLabels(dirs);
  const models: LibraryModel[] = [];
  for (const [i, dir] of dirs.entries()) {
    let entries;
    try {
      entries = await readdir(dir, { recursive: true, withFileTypes: true });
    } catch {
      continue; // missing or unreadable folder: nothing from it
    }
    for (const d of entries) {
      const name = d.name.toLowerCase();
      if (!d.isFile() || !name.endsWith(".gguf") || name.startsWith("mmproj")) continue;
      const part = PART.exec(d.name);
      if (part && Number(part[1]) !== 1) continue;
      const file = path.join(d.parentPath, d.name);
      const files = splitParts(file) ?? [file];
      let sizeBytes = 0;
      let mtimeMs = 0;
      for (const f of files) {
        const s = await stat(f).catch(() => null);
        if (!s) continue;
        sizeBytes += s.size;
        mtimeMs = Math.max(mtimeMs, s.mtimeMs);
      }
      const rel = path.relative(dir, file).split(path.sep).join("/");
      models.push({ id: `${labels[i]}/${rel}`, file, sizeBytes, mtimeMs });
    }
  }
  return models.sort((a, b) => a.id.localeCompare(b.id));
}

/** Header summaries, read once per file version (path + size + modification time). */
export function createSummaryCache(read: (file: string) => Promise<GgufSummary> = readGgufSummary) {
  const cache = new Map<string, { key: string; summary: GgufSummary | null }>();
  return async (m: LibraryModel): Promise<GgufSummary | null> => {
    const key = `${m.sizeBytes}:${m.mtimeMs}`;
    const hit = cache.get(m.file);
    if (hit?.key === key) return hit.summary;
    const summary = await read(m.file).catch(() => null);
    cache.set(m.file, { key, summary });
    return summary;
  };
}

/** "8.19B", "596M": how model cards write parameter counts. */
export function parameterLabel(n: number): string | null {
  if (n <= 0) return null;
  if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e11 ? 0 : 1)}B`;
  return `${Math.round(n / 1e6)}M`;
}

import path from "node:path";

/**
 * Whether file names compare without case: Windows (NTFS) and macOS (APFS, as Apple formats
 * it by default) do; Linux file systems don't, so `/m/A.gguf` and `/m/a.gguf` are two files.
 */
export const caseInsensitivePaths = (platform: NodeJS.Platform = process.platform) =>
  platform === "win32" || platform === "darwin";

/** A file name as the system compares it. */
export const nameKey = (name: string, platform: NodeJS.Platform = process.platform) =>
  caseInsensitivePaths(platform) ? name.toLowerCase() : name;

/** An absolute path as the system compares it (resolved; case folded where the system does). */
export const pathKey = (p: string, platform: NodeJS.Platform = process.platform) =>
  nameKey(path.resolve(p), platform);

/** Whether two paths name the same file on this system. */
export const samePath = (a: string, b: string, platform: NodeJS.Platform = process.platform) =>
  pathKey(a, platform) === pathKey(b, platform);

/** Whether `file` is inside the folder `dir` (never the folder itself). */
export function isInside(file: string, dir: string, platform: NodeJS.Platform = process.platform) {
  const f = pathKey(file, platform);
  const d = pathKey(dir, platform);
  return f.startsWith(d.endsWith(path.sep) ? d : d + path.sep);
}

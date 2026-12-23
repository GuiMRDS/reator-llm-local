import { createHash } from "node:crypto";
/**
 * Downloading GGUF files from Hugging Face to bring a removed model back (ADR-0016). Only
 * `huggingface.co`, only `.gguf` names, only into the folder the model left: the file is written
 * as `<name>.part` and renamed when complete, so a half-downloaded GGUF never looks like a model.
 */
import { link, open, rename, stat, statfs, unlink } from "node:fs/promises";
import path from "node:path";
import { ActionCancelledError } from "./errors.ts";
import type { PullProgress } from "./provider.ts";
import { formatNumber, tr } from "@reator-llm-local/shared";

const HOST = "https://huggingface.co";
const REPO = /^[\w.-]+\/[\w.-]+$/;
const GGUF_NAME = /^[\w.-]+\.gguf$/i;
/** Room left on the drive after the download. */
const SPARE_BYTES = 1e9;

type Fetch = typeof fetch;

const exists = async (file: string) => (await stat(file).catch(() => null)) !== null;

/**
 * Moves the finished `.part` to its name, never over an existing file (ADR-0016): on Windows
 * `rename` replaces the target silently, and a download takes minutes, so a file may appear
 * there meanwhile. A hard link fails if the name is taken; drives without hard links (FAT,
 * exFAT) fall back to checking right before the rename.
 */
async function placeNew(part: string, target: string): Promise<void> {
  const taken = () =>
    new Error(
      tr(
        `Já existe ${path.basename(target)} na pasta: o arquivo não foi substituído.`,
        `${path.basename(target)} is already in the folder: the file was not replaced.`,
      ),
    );
  try {
    await link(part, target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw taken();
    if (await exists(target)) throw taken();
    await rename(part, target);
    return;
  }
  await unlink(part);
}

export interface HfFile {
  /** Path inside the repository ("Q4_K_M/model-00001-of-00002.gguf"). */
  path: string;
  sizeBytes: number;
  /** SHA-256 of the content (hex), as the listing gives it for LFS files; null when it doesn't. */
  sha256: string | null;
}

interface TreeEntry {
  type?: string;
  path?: string;
  size?: number;
  lfs?: { size?: number; oid?: string };
}

/** The repository's files, from its public listing (every folder, every page). */
export async function listHfFiles(repo: string, fetchFn: Fetch = fetch): Promise<HfFile[]> {
  if (!REPO.test(repo))
    throw new Error(tr(`Repositório inválido: ${repo}`, `Invalid repository: ${repo}`));
  const files: HfFile[] = [];
  let url: string | null = `${HOST}/api/models/${repo}/tree/main?recursive=true`;
  for (let page = 0; url && page < 20; page++) {
    const res: Response = await fetchFn(url, { signal: AbortSignal.timeout(20_000) });
    if (res.status === 404 || res.status === 401) {
      throw new Error(
        tr(
          `O repositório ${repo} não existe no Hugging Face (ou é privado).`,
          `The repository ${repo} doesn't exist on Hugging Face (or is private).`,
        ),
      );
    }
    if (!res.ok) throw new Error(`O Hugging Face respondeu ${res.status} ao listar ${repo}.`);
    const body = (await res.json()) as TreeEntry[];
    for (const e of Array.isArray(body) ? body : []) {
      if (e.type !== "file" || typeof e.path !== "string") continue;
      const oid = e.lfs?.oid;
      files.push({
        path: e.path,
        sizeBytes: e.lfs?.size ?? e.size ?? 0,
        sha256: typeof oid === "string" && /^[0-9a-f]{64}$/i.test(oid) ? oid.toLowerCase() : null,
      });
    }
    const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get("link") ?? "");
    url = next?.[1]?.startsWith(`${HOST}/`) ? next[1] : null;
  }
  return files;
}

/** Where each wanted file name lives in the repository; throws naming the ones missing. */
export function locate(files: HfFile[], names: string[], repo: string): HfFile[] {
  return names.map((name) => {
    const found = files.filter(
      (f) => path.posix.basename(f.path).toLowerCase() === name.toLowerCase(),
    );
    // The shortest path wins (the file at the root over a copy in a subfolder).
    const best = found.sort((a, b) => a.path.length - b.path.length)[0];
    if (!best)
      throw new Error(
        tr(
          `${name} não está no repositório ${repo}. Confira o repositório.`,
          `${name} isn't in the repository ${repo}. Check the repository.`,
        ),
      );
    return best;
  });
}

const freeBytes = async (dir: string): Promise<number | null> => {
  try {
    const s = await statfs(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
};

export interface HfDownloadOptions {
  repo: string;
  /** Absolute destinations; their names are looked up in the repository. */
  targets: string[];
  signal: AbortSignal;
  onProgress: (p: PullProgress) => void;
  fetch?: Fetch;
  /** Free bytes on the destination's drive (tests); statfs by default. */
  free?: (dir: string) => Promise<number | null>;
}

/**
 * Downloads every target, one after the other. Refuses before writing anything when a name
 * isn't a GGUF, a file is missing from the repository or the drive lacks room. Throws
 * ActionCancelledError when `signal` aborts, leaving no `.part` behind.
 */
export async function downloadFromHf(o: HfDownloadOptions): Promise<void> {
  const fetchFn = o.fetch ?? fetch;
  const names = o.targets.map((t) => path.basename(t));
  for (const n of names) {
    if (!GGUF_NAME.test(n))
      throw new Error(
        tr(`Só arquivos .gguf são baixados: ${n}`, `Only .gguf files are downloaded: ${n}`),
      );
  }
  const files = locate(await listHfFiles(o.repo, fetchFn), names, o.repo);
  const total = files.reduce((s, f) => s + f.sizeBytes, 0);
  const dir = path.dirname(o.targets[0]!);
  const free = await (o.free ?? freeBytes)(dir);
  if (free !== null && free < total + SPARE_BYTES) {
    const gb = (b: number) => `${formatNumber(b / 1e9, 1)} GB`;
    throw new Error(
      tr(
        `Falta espaço: o modelo tem ${gb(total)} e há ${gb(free)} livres.`,
        `Not enough space: the model is ${gb(total)} and ${gb(free)} are free.`,
      ),
    );
  }

  let done = 0;
  // Parts this call completed: a failure later takes them away too (no partial split model).
  const written: string[] = [];
  for (const [i, f] of files.entries()) {
    const target = o.targets[i]!;
    const part = `${target}.part`;
    const url = `${HOST}/${o.repo}/resolve/main/${f.path.split("/").map(encodeURIComponent).join("/")}`;
    let handle: Awaited<ReturnType<typeof open>> | null = null;
    try {
      const res = await fetchFn(url, { signal: o.signal });
      if (!res.ok || !res.body) {
        throw new Error(
          tr(
            `O Hugging Face respondeu ${res.status} ao baixar ${f.path}.`,
            `Hugging Face answered ${res.status} when downloading ${f.path}.`,
          ),
        );
      }
      handle = await open(part, "w");
      const reader = res.body.getReader();
      const hash = createHash("sha256");
      let fileDone = 0;
      for (;;) {
        const { done: end, value } = await reader.read();
        if (end) break;
        await handle.write(value);
        hash.update(value);
        fileDone += value.byteLength;
        o.onProgress({
          completed: done + fileDone,
          total,
          status:
            files.length > 1
              ? tr(`parte ${i + 1} de ${files.length}`, `part ${i + 1} of ${files.length}`)
              : tr("baixando", "downloading"),
        });
      }
      await handle.close();
      handle = null;
      if (f.sizeBytes > 0 && fileDone !== f.sizeBytes) {
        throw new Error(
          tr(
            `O download de ${f.path} veio incompleto.`,
            `The download of ${f.path} came incomplete.`,
          ),
        );
      }
      if (f.sha256 !== null && hash.digest("hex") !== f.sha256) {
        throw new Error(
          tr(
            `O arquivo ${path.posix.basename(f.path)} baixado não confere com o do Hugging Face (SHA-256).`,
            `The downloaded ${path.posix.basename(f.path)} doesn't match the one on Hugging Face (SHA-256).`,
          ),
        );
      }
      await placeNew(part, target);
      written.push(target);
      done += fileDone;
    } catch (err) {
      await handle?.close().catch(() => {});
      await unlink(part).catch(() => {});
      for (const w of written) await unlink(w).catch(() => {});
      if (o.signal.aborted) throw new ActionCancelledError();
      throw err;
    }
  }
}

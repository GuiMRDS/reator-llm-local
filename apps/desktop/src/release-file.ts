/**
 * One file of a release, checked against the SHA-256 in the same release's SHA256SUMS.txt
 * (ADR-0018, ADR-0024). It only gets its name once it is whole and checked, and never takes the
 * name of a file that exists. Without Electron: `get` is its `net.fetch`.
 */
import { createHash } from "node:crypto";
import { constants, createWriteStream } from "node:fs";
import { access, copyFile, link, unlink } from "node:fs/promises";
import path from "node:path";
import { tr } from "@reator-llm-local/shared";

/** A name in `dir` that no file has yet: "x.exe", then "x (2).exe"… (never over a file). */
async function freeName(dir: string, name: string): Promise<string> {
  const ext = path.extname(name);
  const base = name.slice(0, -ext.length);
  for (let i = 1; ; i++) {
    const p = path.join(dir, i === 1 ? name : `${base} (${i})${ext}`);
    try {
      await access(p);
    } catch {
      return p;
    }
  }
}

export interface ReleaseFile {
  /** Where releases are published: `<releases>/v<version>/<name>`. */
  releases: string;
  version: string;
  name: string;
  /** The folder it goes to. */
  dir: string;
  get: (url: string, init: { signal: AbortSignal }) => Promise<Response>;
  signal: AbortSignal;
  onProgress: (percent: number | null) => void;
}

/** Resolves with the file's path. */
export async function saveReleaseFile(f: ReleaseFile): Promise<string> {
  const { version, name, signal, onProgress } = f;
  const fetchFile = async (file: string) => {
    const res = await f.get(`${f.releases}/v${version}/${file}`, { signal });
    if (!res.ok || !res.body)
      throw new Error(tr(`GitHub respondeu ${res.status}.`, `GitHub answered ${res.status}.`));
    return res;
  };
  const sums = await (await fetchFile("SHA256SUMS.txt")).text();
  const expected = sums
    .split(/\r?\n/)
    .map((l) => l.trim().split(/\s+\*?/))
    .find(([, n]) => n === name)?.[0]
    ?.toLowerCase();
  if (!expected)
    throw new Error(
      tr(
        `${name} não está no SHA256SUMS.txt do release.`,
        `${name} isn't in the release's SHA256SUMS.txt.`,
      ),
    );
  const res = await fetchFile(name);
  const total = Number(res.headers.get("content-length")) || null;
  const final = await freeName(f.dir, name);
  const temp = `${final}.download`;
  const hash = createHash("sha256");
  const out = createWriteStream(temp, { flags: "wx" });
  // A folder without permission or a full disk: said when the download ends, not thrown loose.
  let failed: Error | null = null;
  out.on("error", (e) => (failed = e));
  let got = 0;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      if (failed) throw failed as Error;
      hash.update(chunk);
      got += chunk.length;
      if (!out.write(chunk))
        await new Promise<void>((r) => {
          out.once("drain", r);
          out.once("error", () => r());
        });
      onProgress(total ? Math.round((got / total) * 100) : null);
    }
    if (failed) throw failed as Error;
    await new Promise<void>((resolve, reject) => {
      out.once("error", reject);
      out.end(() => resolve());
    });
    if (hash.digest("hex") !== expected) {
      throw new Error(
        tr(
          "SHA-256 não confere com o SHA256SUMS.txt do release.",
          "SHA-256 doesn't match the release's SHA256SUMS.txt.",
        ),
      );
    }
    // Both fail if the name was taken meanwhile. Some disks (exFAT) have no hard links.
    await link(temp, final).catch((err: NodeJS.ErrnoException) => {
      if (err.code === "EEXIST") throw err;
      return copyFile(temp, final, constants.COPYFILE_EXCL);
    });
    return final;
  } finally {
    out.destroy();
    await unlink(temp).catch(() => {});
  }
}

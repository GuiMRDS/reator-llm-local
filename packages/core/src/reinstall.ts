import path from "node:path";
import type { ReinstallHint } from "@reator-llm-local/shared";

/**
 * How a deleted GGUF comes back (ADR-0016). Pure: the Providers give the facts, this builds
 * the command the user copies. Nothing here runs anything.
 */

const HF = /^https?:\/\/(?:www\.)?huggingface\.co\/([\w.-]+)(?:\/([\w.-]+))?\/?$/i;
const REPO = /^[\w.-]+\/[\w.-]+$/;

/** What a GGUF header says about where it came from. */
export interface GgufSource {
  repoUrl: string | null;
  baseName: string | null;
  quantizedBy: string | null;
}

/**
 * The Hugging Face repository of a GGUF: the one `general.repo_url` names, or a guess from
 * its owner (or quantizer) and base name, as quantizers name their repos ("unsloth" +
 * "Qwen3-8B" → "unsloth/Qwen3-8B-GGUF").
 */
export function guessHfRepo(src: GgufSource | null | undefined): {
  repo: string | null;
  guessed: boolean;
} {
  const url = src?.repoUrl ? HF.exec(src.repoUrl.trim()) : null;
  if (url?.[2]) return { repo: `${url[1]}/${url[2]}`, guessed: false };
  const owner = url?.[1] ?? src?.quantizedBy?.trim().toLowerCase().replace(/\s+/g, "-") ?? null;
  const base = src?.baseName?.trim().replace(/\s+/g, "-") ?? null;
  if (owner && base && REPO.test(`${owner}/${base}-GGUF`)) {
    return { repo: `${owner}/${base}-GGUF`, guessed: true };
  }
  return { repo: null, guessed: false };
}

const quote = (s: string) => (/^[\w.:\\/-]+$/.test(s) ? s : `"${s}"`);

/**
 * `hf download <repo> <file> --local-dir <folder>`; a split model downloads every part
 * with `--include`. Null without a repository.
 */
export function hfDownloadCommand(repo: string | null, files: string[]): string | null {
  if (!repo || !REPO.test(repo) || files.length === 0) return null;
  const first = files[0]!;
  const dir = path.dirname(first);
  const name = path.basename(first);
  const split = /^(.*)-\d{5}-of-(\d{5})\.gguf$/i.exec(name);
  const what = split ? `--include ${quote(`${split[1]}-*-of-${split[2]}.gguf`)}` : quote(name);
  return `hf download ${repo} ${what} --local-dir ${quote(dir)}`;
}

/** The hint for a GGUF: the command, the repository and whether it is a guess. */
export function ggufReinstall(
  files: string[],
  src: GgufSource | null | undefined,
  repoOverride?: string,
): ReinstallHint {
  const g = repoOverride ? { repo: repoOverride, guessed: false } : guessHfRepo(src);
  return { command: hfDownloadCommand(g.repo, files), repo: g.repo, guessed: g.guessed };
}

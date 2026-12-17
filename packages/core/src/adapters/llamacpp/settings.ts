import { stat } from "node:fs/promises";
import path from "node:path";
import type { LlamaCppSettings } from "@reator-llm-local/shared";
import { nameKey, pathKey } from "../../paths.ts";

/** The executable's file name on this platform. */
export const llamaServerExe = (platform: NodeJS.Platform = process.platform) =>
  platform === "win32" ? "llama-server.exe" : "llama-server";

/**
 * Checks llama.cpp settings before they are saved: the path is an existing llama-server (the
 * only executable it can name, ADR-0014) and every folder exists. Returns the problem in the
 * user's words, or null.
 */
export async function checkLlamaCppSettings(
  s: LlamaCppSettings,
  platform: NodeJS.Platform = process.platform,
): Promise<string | null> {
  if (s.serverPath !== null) {
    const p = s.serverPath;
    if (!path.isAbsolute(p)) return "Informe o caminho completo do llama-server.";
    if (nameKey(path.basename(p), platform) !== llamaServerExe(platform)) {
      return `O arquivo precisa ser o ${llamaServerExe(platform)}.`;
    }
    const st = await stat(p).catch(() => null);
    if (!st?.isFile()) return `Arquivo não encontrado: ${p}`;
  }
  const seen = new Set<string>();
  for (const d of s.modelDirs) {
    if (!path.isAbsolute(d)) return `Informe o caminho completo da pasta: ${d}`;
    const key = pathKey(d, platform);
    if (seen.has(key)) return `A pasta aparece duas vezes: ${d}`;
    seen.add(key);
    const st = await stat(d).catch(() => null);
    if (!st?.isDirectory()) return `Pasta não encontrada: ${d}`;
  }
  return null;
}

/** Pure rules of the llama.cpp settings dialog (ADR-0014). */

/** A path as Windows Explorer copies it ("Copiar como caminho" adds quotes). */
export function cleanPath(input: string): string {
  return input
    .trim()
    .replace(/^"(.*)"$/, "$1")
    .trim();
}

/** Adds a folder to the list, or says why not. */
export function addFolder(dirs: string[], input: string): { dirs: string[]; error: string | null } {
  const dir = cleanPath(input);
  if (!dir) return { dirs, error: "Informe o caminho da pasta." };
  const key = (d: string) => d.replace(/[\\/]+$/, "").toLowerCase();
  if (dirs.some((d) => key(d) === key(dir))) {
    return { dirs, error: "Esta pasta já está na lista." };
  }
  return { dirs: [...dirs, dir], error: null };
}

export const LLAMACPP_INSTALL = "winget install ggml.llamacpp";

/** LM Studio ships a signed llama-server: Windows' Smart App Control lets it run. */
export const SIGNED_BUILD_EXAMPLE =
  "%USERPROFILE%\\.lmstudio\\extensions\\backends\\llama.cpp-win-x86_64-vulkan-avx2-<versão>\\llama-server.exe";

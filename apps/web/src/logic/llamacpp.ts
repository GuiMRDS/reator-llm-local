/** Pure rules of the llama.cpp settings dialog (ADR-0014). */

/**
 * A path as the user pasted it: Windows Explorer's "Copiar como caminho" adds double quotes,
 * a Linux or macOS terminal single quotes.
 */
export function cleanPath(input: string): string {
  return input
    .trim()
    .replace(/^"(.*)"$/, "$1")
    .replace(/^'(.*)'$/, "$1")
    .trim();
}

/**
 * Adds a folder to the list, or says why not. `ignoreCase`: whether this system takes
 * "D:\\Modelos" and "d:\\modelos" for one folder (HostInfo.pathsIgnoreCase); the Daemon checks
 * again when saving.
 */
export function addFolder(
  dirs: string[],
  input: string,
  ignoreCase = true,
): { dirs: string[]; error: string | null } {
  const dir = cleanPath(input);
  if (!dir) return { dirs, error: "Informe o caminho da pasta." };
  const key = (d: string) => {
    const k = d.replace(/[\\/]+$/, "");
    return ignoreCase ? k.toLowerCase() : k;
  };
  if (dirs.some((d) => key(d) === key(dir))) {
    return { dirs, error: "Esta pasta já está na lista." };
  }
  return { dirs: [...dirs, dir], error: null };
}

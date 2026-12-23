import { tr, type LocalServer } from "@reator-llm-local/shared";

/** Pure rules for the "Servidores" tab. */

export interface Endpoint {
  /** Which API: what an app asks for in its settings. */
  label: string;
  /** What to paste into that app. */
  value: string;
}

/** The addresses an app needs, per API the server speaks. */
export function endpointsOf(s: LocalServer): Endpoint[] {
  const out: Endpoint[] = [];
  if (s.apis.includes("openai"))
    out.push({ label: tr("Compatível com OpenAI", "OpenAI compatible"), value: `${s.url}/v1` });
  if (s.apis.includes("ollama"))
    out.push({ label: tr("API do Ollama", "Ollama API"), value: s.url });
  return out;
}

export const sourceLabel = (s: LocalServer): string =>
  s.runtimeId
    ? tr("controlado pelo Reator", "controlled by the Reator")
    : s.source === "manual"
      ? tr("adicionado por você", "added by you")
      : tr("descoberto", "discovered");

/** Online first; among them the ones the Reator controls; then by name. */
export function sortServers(list: LocalServer[]): LocalServer[] {
  const rank = (s: LocalServer) => (s.online ? 0 : 2) + (s.runtimeId ? 0 : 1);
  return [...list].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** Is this address on this machine (vs. another machine on the network)? */
export function isLocalAddress(url: string): boolean {
  const host = new URL(url).hostname;
  return host === "127.0.0.1" || host === "localhost" || host === "[::1]";
}

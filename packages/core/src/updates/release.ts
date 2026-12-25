/** The newest published release, asked of GitHub (ADR-0018: only with the user's consent). */
import { AppVersion, tr } from "@reator-llm-local/shared";
import { notesText } from "./controller.ts";

const LATEST = "https://api.github.com/repos/GuiMRDS/reator-llm-local/releases/latest";

/** Whether release `a` is newer than `b` ("2.0.0"); a pre-release comes before its version. */
export function isNewer(a: string, b: string): boolean {
  const parse = (v: string) => {
    const [core = "", pre = ""] = v.replace(/^v/, "").split(/-(.*)/);
    return { n: core.split(".").map(Number), pre };
  };
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) {
    const d = (x.n[i] ?? 0) - (y.n[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  if (x.pre === y.pre) return false;
  return x.pre === "" || (y.pre !== "" && x.pre > y.pre);
}

/** Null when `current` is the newest. */
export async function newestRelease(
  current: string,
  get: (url: string, init: { headers: Record<string, string> }) => Promise<Response> = fetch,
): Promise<{ version: string; notes: string | null } | null> {
  const res = await get(LATEST, { headers: { accept: "application/vnd.github.html+json" } });
  if (!res.ok)
    throw new Error(tr(`GitHub respondeu ${res.status}.`, `GitHub answered ${res.status}.`));
  const r = (await res.json()) as { tag_name?: unknown; body_html?: unknown };
  const version = typeof r.tag_name === "string" ? r.tag_name.replace(/^v/, "") : "";
  if (!AppVersion.safeParse(version).success)
    throw new Error(tr("O release não diz a versão.", "The release doesn't say its version."));
  return isNewer(version, current) ? { version, notes: notesText(r.body_html) } : null;
}

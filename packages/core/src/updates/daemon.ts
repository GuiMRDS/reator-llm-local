/** What an updater outside the Daemon asks of it: the user's choice and what is running. */
import { tr, type UpdateCommand, type UpdateSettings } from "@reator-llm-local/shared";
import type { UpdateController, UpdateDeps } from "./controller.ts";

const busyVerbs = (): Record<string, string> => ({
  start: tr("ligando", "starting"),
  load: tr("carregando", "loading"),
  test: tr("testando", "testing"),
  pull: tr("baixando", "downloading"),
  recover: tr("recuperando", "recovering"),
});

async function daemonJson<T>(urlBase: string, p: string, body?: unknown): Promise<T> {
  const res = await fetch(`${urlBase}${p}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? {} : { "content-type": "application/json" },
    ...(body !== undefined && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`Daemon: ${res.status}`);
  return (await res.json()) as T;
}

export function daemonDeps(urlBase: string): Pick<UpdateDeps, "policy" | "skip" | "busy"> {
  return {
    policy: async () =>
      (await daemonJson<{ updates?: UpdateSettings }>(urlBase, "/api/settings")).updates ?? {
        check: null,
        skipped: null,
      },
    skip: async (version) => {
      await daemonJson(urlBase, "/api/settings", { updates: { skipped: version } });
    },
    busy: async () => {
      const snap = await daemonJson<{
        runtimes: {
          displayName: string;
          pendingAction: { kind: string; modelId?: string } | null;
        }[];
      }>(urlBase, "/api/snapshot");
      for (const r of snap.runtimes) {
        const verb = r.pendingAction && busyVerbs()[r.pendingAction.kind];
        if (verb) {
          const what = `${verb}${r.pendingAction?.modelId ? ` ${r.pendingAction.modelId}` : ""}`;
          return tr(`${what} no ${r.displayName}`, `${what} on ${r.displayName}`);
        }
      }
      return null;
    },
  };
}

/** The buttons, by name. `openFolder` shows the downloaded file, where there is one. */
export const updateCommands = (
  c: UpdateController,
  openFolder: (file: string) => void = () => {},
): Record<UpdateCommand, () => unknown> => ({
  check: () => void c.checkNow(),
  download: () => void c.download(),
  updateNow: () => void c.updateNow(),
  cancel: () => c.cancel(),
  skip: () => c.skip(),
  later: () => c.later(),
  install: () => void c.install(),
  openFolder: () => {
    if (c.downloadedFile) openFolder(c.downloadedFile);
  },
  policyChanged: () => void c.scheduledCheck(),
});

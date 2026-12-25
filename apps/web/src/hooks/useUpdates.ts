import { useCallback, useEffect, useRef, useState } from "react";
import type {
  Language,
  UpdateCommand,
  UpdateSettings,
  UpdateStatus,
} from "@reator-llm-local/shared";
import { desktopUpdates, type UpdatesBridge } from "../api/desktop-updates.ts";
import { cardKey, type UpdateActionId } from "../logic/update.ts";

export interface Updates {
  /** Something here can update this Reator: the page shows the button, the card and the question. */
  available: boolean;
  status: UpdateStatus | null;
  /** The step card was closed by the user (it comes back when the step changes). */
  dismissed: boolean;
  act: (id: UpdateActionId) => void;
  /** Saves "Verificar automaticamente" / "Só quando eu pedir" and tells the app. */
  choose: (check: NonNullable<UpdateSettings["check"]>) => Promise<string | null>;
}

/** The update as a browser tab sees it, through the Daemon (ADR-0024). */
export interface RemoteUpdates {
  status: UpdateStatus | null;
  run: (command: UpdateCommand) => Promise<void>;
}

/**
 * The update's state, from the desktop app's preload (ADR-0018) or, in a browser tab, from the
 * Daemon that app started (ADR-0024). The choice lives in the Daemon's
 * settings (`save`), like every other one.
 */
export function useUpdates(
  save: (patch: { updates: Partial<UpdateSettings> }) => Promise<string | null>,
  language: Language | null = null,
  bridge: UpdatesBridge | null = desktopUpdates(),
  remote: RemoteUpdates | null = null,
  reload: () => void = () => window.location.reload(),
): Updates {
  // Read once: the preload is there from the start or not at all.
  const [b] = useState(bridge);
  const [own, setStatus] = useState<UpdateStatus | null>(null);
  const status = b ? own : (remote?.status ?? null);
  const runRemote = remote?.run;
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!b) return;
    let live = true;
    void b.status().then((s) => live && s && setStatus(s));
    const off = b.subscribe(setStatus);
    return () => {
      live = false;
      off();
    };
  }, [b]);

  // A tab outlives the update: once the new version answers, this page's code is the old one.
  const firstVersion = useRef<string | null>(null);
  const version = b ? null : (status?.current ?? null);
  useEffect(() => {
    if (!version) return;
    firstVersion.current ??= version;
    if (firstVersion.current !== version) reload();
  }, [version, reload]);

  // The tray and the menus follow the page's language (ADR-0023).
  useEffect(() => {
    if (language) void b?.run("languageChanged").catch(() => {});
  }, [b, language]);

  const act = useCallback(
    (id: UpdateActionId) => {
      if (id === "dismiss") {
        if (status) setDismissedKey(cardKey(status));
        return;
      }
      void (b ? b.run(id) : runRemote?.(id));
    },
    [b, runRemote, status],
  );

  const choose = useCallback(
    async (check: NonNullable<UpdateSettings["check"]>) => {
      const problem = await save({ updates: { check } });
      if (!problem) await (b ? b.run("policyChanged") : runRemote?.("policyChanged"));
      return problem;
    },
    [b, runRemote, save],
  );

  return {
    available: b !== null || status !== null,
    status,
    dismissed: status !== null && dismissedKey === cardKey(status),
    act,
    choose,
  };
}

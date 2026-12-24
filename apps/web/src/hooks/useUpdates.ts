import { useCallback, useEffect, useState } from "react";
import type { Language, UpdateSettings, UpdateStatus } from "@reator-llm-local/shared";
import { desktopUpdates, type UpdatesBridge } from "../api/desktop-updates.ts";
import { cardKey, type UpdateActionId } from "../logic/update.ts";

export interface Updates {
  /** Only in the desktop app. */
  inDesktop: boolean;
  status: UpdateStatus | null;
  /** The step card was closed by the user (it comes back when the step changes). */
  dismissed: boolean;
  act: (id: UpdateActionId) => void;
  /** Saves "Verificar automaticamente" / "Só quando eu pedir" and tells the app. */
  choose: (check: NonNullable<UpdateSettings["check"]>) => Promise<string | null>;
}

/**
 * The update's state from the desktop app (ADR-0018). The choice lives in the Daemon's
 * settings (`save`), like every other one.
 */
export function useUpdates(
  save: (patch: { updates: Partial<UpdateSettings> }) => Promise<string | null>,
  language: Language | null = null,
  bridge: UpdatesBridge | null = desktopUpdates(),
): Updates {
  // Read once: the preload is there from the start or not at all.
  const [b] = useState(bridge);
  const [status, setStatus] = useState<UpdateStatus | null>(null);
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
      void b?.run(id);
    },
    [b, status],
  );

  const choose = useCallback(
    async (check: NonNullable<UpdateSettings["check"]>) => {
      const problem = await save({ updates: { check } });
      if (!problem) await b?.run("policyChanged");
      return problem;
    },
    [b, save],
  );

  return {
    inDesktop: b !== null,
    status,
    dismissed: status !== null && dismissedKey === cardKey(status),
    act,
    choose,
  };
}

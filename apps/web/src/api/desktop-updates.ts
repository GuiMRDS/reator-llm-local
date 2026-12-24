/**
 * The desktop app's update, through its preload (ADR-0018). Null in a browser tab: there the
 * page has no updater, and nothing about updates shows.
 */
import { UpdateStatus } from "@reator-llm-local/shared";

type Command =
  | "check"
  | "download"
  | "cancel"
  | "skip"
  | "later"
  | "install"
  | "openFolder"
  | "policyChanged"
  | "languageChanged";

export interface UpdatesBridge {
  status(): Promise<UpdateStatus | null>;
  subscribe(listener: (s: UpdateStatus) => void): () => void;
  run(command: Command): Promise<void>;
}

interface RawBridge extends Record<Command | "status", () => Promise<unknown>> {
  subscribe(listener: (s: unknown) => void): () => void;
}

const parse = (v: unknown) => {
  const r = UpdateStatus.safeParse(v);
  return r.success ? r.data : null;
};

export function desktopUpdates(
  w: { reatorUpdates?: unknown } = window as never,
): UpdatesBridge | null {
  const raw = w.reatorUpdates as RawBridge | undefined;
  if (!raw || typeof raw.subscribe !== "function") return null;
  return {
    status: () => raw.status().then(parse, () => null),
    subscribe: (listener) =>
      raw.subscribe((v) => {
        const s = parse(v);
        if (s) listener(s);
      }),
    run: (command) => raw[command]().then(() => undefined),
  };
}

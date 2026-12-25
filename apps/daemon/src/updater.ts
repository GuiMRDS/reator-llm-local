/**
 * What can update the Reator this Daemon belongs to (ADR-0024): the desktop app that started it,
 * reached through Electron's private channel. The Daemon only passes the button on; the app
 * decides, downloads, checks and installs (ADR-0018).
 */
import {
  ShellMessage,
  type DaemonMessage,
  type UpdateCommand,
  type UpdateStatus,
} from "@reator-llm-local/shared";

export interface Updater {
  /** Null until the updater says where it is. */
  status(): UpdateStatus | null;
  run(command: UpdateCommand): void;
  subscribe(listener: (status: UpdateStatus | null) => void): () => void;
}

/** The part of Electron's `process.parentPort` used here (utility processes only). */
export interface ShellPort {
  on(event: "message", listener: (e: { data: unknown }) => void): unknown;
  postMessage(message: unknown): void;
}

export function shellUpdater(port: ShellPort): Updater {
  let status: UpdateStatus | null = null;
  const listeners = new Set<(s: UpdateStatus | null) => void>();
  port.on("message", (e) => {
    const m = ShellMessage.safeParse(e.data);
    if (!m.success) return;
    status = m.data.status;
    for (const l of listeners) l(status);
  });
  return {
    status: () => status,
    run: (command) => port.postMessage({ type: "update-command", command } satisfies DaemonMessage),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/**
 * What can update the Reator this Daemon belongs to (ADR-0024): the desktop app that started it,
 * or, from source, the starter (source/starter.ts), both reached through a private channel. The
 * Daemon only passes the button on; the other side decides, downloads, checks and installs.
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

/** The part of Electron's `process.parentPort` used here; `ipcPort` gives Node's IPC its shape. */
export interface ShellPort {
  on(event: "message", listener: (e: { data: unknown }) => void): unknown;
  postMessage(message: object): void;
}

/** A Node IPC channel: the Daemon's own `process`, or a child it forked. */
export interface IpcEnd {
  on(event: "message", listener: (m: unknown) => void): unknown;
  send?: (message: object) => unknown;
  connected?: boolean;
}

export const ipcPort = (end: IpcEnd): ShellPort => ({
  on: (_event, listener) => end.on("message", (data) => listener({ data })),
  postMessage: (m) => {
    if (end.connected) end.send?.(m);
  },
});

export function shellUpdater(port: ShellPort): Updater {
  let status: UpdateStatus | null = null;
  const listeners = new Set<(s: UpdateStatus | null) => void>();
  port.on("message", (e) => {
    const m = ShellMessage.safeParse(e.data);
    if (!m.success || m.data.type !== "update-status") return;
    status = m.data.status;
    for (const l of listeners) l(status);
  });
  port.postMessage({ type: "update-hello" } satisfies DaemonMessage);
  return {
    status: () => status,
    run: (command) => port.postMessage({ type: "update-command", command } satisfies DaemonMessage),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

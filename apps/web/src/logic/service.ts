import type { RuntimeService } from "@reator-llm-local/shared";

/**
 * A Runtime run by a system service (ADR-0019): what the card says and the command the user
 * can run to switch it off. The Reator never runs it (and never asks for a password).
 */
export interface ServiceNote {
  /** Short, next to the state: "serviço do sistema". */
  badge: string;
  /** Why "Desligar" is off. */
  text: string;
  /** To copy into a terminal. */
  command: string;
}

export function stopCommand(s: RuntimeService): string {
  if (s.manager === "systemd") return `sudo systemctl stop ${s.name}`;
  if (s.manager === "systemd-user") return `systemctl --user stop ${s.name}`;
  const brew = /^homebrew\.mxcl\.(.+)$/.exec(s.name);
  return brew ? `brew services stop ${brew[1]}` : `launchctl bootout gui/$(id -u)/${s.name}`;
}

export function serviceNote(s: RuntimeService | null | undefined): ServiceNote | null {
  if (!s) return null;
  const by = s.manager === "launchd" ? "pelo launchd" : "pelo systemd";
  return {
    badge: "serviço do sistema",
    text: `Serviço do sistema (${s.name}, ${by}): o Reator carrega e testa os modelos, mas não desliga serviços. Para desligar:`,
    command: stopCommand(s),
  };
}

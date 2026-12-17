/**
 * The system's words (ADR-0019). The Daemon says them with the settings; the web never asks
 * which system it runs on, it only builds sentences from what it is given.
 */
import type { HostInfo, SettingsView } from "@reator-llm-local/shared";

/** Until the settings arrive: words that name no system. */
export const UNKNOWN_HOST: HostInfo = {
  trash: { name: "Lixeira", gender: "f", of: null },
  llamacpp: {
    install: null,
    searchHint: "vazio = procurar nos lugares conhecidos e no PATH",
    signedBuild: null,
  },
  claudeDesktopConfig: "claude_desktop_config.json, na pasta de configuração do Claude Desktop",
  pathsIgnoreCase: true,
};

export const hostOf = (settings: SettingsView | null | undefined): HostInfo =>
  settings?.host ?? UNKNOWN_HOST;

/** "a Lixeira", "o Lixo". */
export const theTrash = (h: HostInfo) => `${h.trash.gender === "f" ? "a" : "o"} ${h.trash.name}`;

/** "a Lixeira do Windows", "o Lixo do macOS", "a Lixeira". */
export const theTrashOfSystem = (h: HostInfo) =>
  h.trash.of ? `${theTrash(h)} ${h.trash.of}` : theTrash(h);

/** "para a Lixeira", "para o Lixo". */
export const toTrash = (h: HostInfo) => `para ${theTrash(h)}`;

/** "da Lixeira", "do Lixo". */
export const fromTrash = (h: HostInfo) => `${h.trash.gender === "f" ? "da" : "do"} ${h.trash.name}`;

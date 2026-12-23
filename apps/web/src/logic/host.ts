/**
 * The system's words (ADR-0019). The Daemon says them with the settings; the web never asks
 * which system it runs on, it only builds sentences from what it is given.
 */
import { tr, type HostInfo, type SettingsView } from "@reator-llm-local/shared";

/** Until the settings arrive: words that name no system. */
export const UNKNOWN_HOST: HostInfo = {
  trash: {
    get name() {
      return tr("Lixeira", "Trash");
    },
    gender: "f",
    of: null,
  },
  llamacpp: {
    install: null,
    get searchHint() {
      return tr(
        "vazio = procurar nos lugares conhecidos e no PATH",
        "empty = look in the known places and in the PATH",
      );
    },
    signedBuild: null,
  },
  get claudeDesktopConfig() {
    return tr(
      "claude_desktop_config.json, na pasta de configuração do Claude Desktop",
      "claude_desktop_config.json, in Claude Desktop's configuration folder",
    );
  },
  pathsIgnoreCase: true,
};

export const hostOf = (settings: SettingsView | null | undefined): HostInfo =>
  settings?.host ?? UNKNOWN_HOST;

/** "a Lixeira", "o Lixo". */
export const theTrash = (h: HostInfo) =>
  tr(`${h.trash.gender === "f" ? "a" : "o"} ${h.trash.name}`, `the ${h.trash.name}`);

/** "a Lixeira do Windows", "o Lixo do macOS", "a Lixeira". */
export const theTrashOfSystem = (h: HostInfo) =>
  h.trash.of
    ? tr(`${theTrash(h)} ${h.trash.of}`, `the ${h.trash.of} ${h.trash.name}`)
    : theTrash(h);

/** "para a Lixeira", "para o Lixo". */
export const toTrash = (h: HostInfo) => tr(`para ${theTrash(h)}`, `to ${theTrash(h)}`);

/** "da Lixeira", "do Lixo". */
export const fromTrash = (h: HostInfo) =>
  tr(`${h.trash.gender === "f" ? "da" : "do"} ${h.trash.name}`, `from the ${h.trash.name}`);

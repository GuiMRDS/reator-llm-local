/** Pure rules for the "Agentes" tab: what each agent needs to reach the MCP (ADR-0011). */
import { tr, type HostInfo } from "@reator-llm-local/shared";
import { UNKNOWN_HOST } from "./host.ts";

/** Name of the server in every client's config. */
export const MCP_SERVER_NAME = "reator";

export interface ConfigSnippet {
  /** What it is, e.g. "Arquivo" or "Ou pelo terminal". */
  label: string;
  /** What to paste. */
  text: string;
}

export interface ClientConfig {
  id: string;
  name: string;
  /** Where the config goes. */
  where: string;
  /** The first one is what "Copiar configuração" copies. */
  snippets: ConfigSnippet[];
  /** Something to know before using it. */
  note: string | null;
}

const json = (value: unknown) => JSON.stringify(value, null, 2);

/**
 * The ready-to-paste config of each agent, for the MCP address shown in the tab. Claude Desktop
 * only where the system has it (none on Linux), with its config file's place there.
 */
export function clientConfigs(url: string, host: HostInfo = UNKNOWN_HOST): ClientConfig[] {
  const http = { mcpServers: { [MCP_SERVER_NAME]: { type: "http", url } } };
  const all: (ClientConfig | null)[] = [
    {
      id: "claude-code",
      name: "Claude Code",
      where: tr(".mcp.json, na pasta do projeto", ".mcp.json, in the project's folder"),
      snippets: [
        { label: tr("Arquivo", "File"), text: json(http) },
        {
          label: tr("Ou pelo terminal", "Or in the terminal"),
          text: `claude mcp add --transport http ${MCP_SERVER_NAME} ${url}`,
        },
      ],
      note: null,
    },
    host.claudeDesktopConfig === null
      ? null
      : {
          id: "claude-desktop",
          name: "Claude Desktop",
          where: host.claudeDesktopConfig,
          snippets: [
            {
              label: tr("Arquivo", "File"),
              text: json({
                mcpServers: {
                  [MCP_SERVER_NAME]: { command: "npx", args: ["-y", "mcp-remote", url] },
                },
              }),
            },
          ],
          note: tr(
            "O arquivo do Claude Desktop só aceita servidores locais por linha de comando: a ponte mcp-remote (pacote de terceiros, baixado pelo npx) precisa do Node.js instalado.",
            "Claude Desktop's file only accepts local servers by command line: the mcp-remote bridge (a third-party package, downloaded by npx) needs Node.js installed.",
          ),
        },
    {
      id: "opencode",
      name: "OpenCode",
      where: tr(
        "opencode.json, na pasta do projeto ou em ~/.config/opencode",
        "opencode.json, in the project's folder or in ~/.config/opencode",
      ),
      snippets: [
        {
          label: tr("Arquivo", "File"),
          text: json({
            $schema: "https://opencode.ai/config.json",
            mcp: { servers: { [MCP_SERVER_NAME]: { type: "remote", url, oauth: false } } },
          }),
        },
        {
          label: tr("Ou pelo terminal", "Or in the terminal"),
          text: `opencode mcp add ${MCP_SERVER_NAME} --url ${url}`,
        },
      ],
      note: null,
    },
    {
      id: "cursor",
      name: "Cursor",
      where: tr(
        "~/.cursor/mcp.json (ou .cursor/mcp.json no projeto)",
        "~/.cursor/mcp.json (or .cursor/mcp.json in the project)",
      ),
      snippets: [
        {
          label: tr("Arquivo", "File"),
          text: json({ mcpServers: { [MCP_SERVER_NAME]: { url } } }),
        },
      ],
      note: null,
    },
    {
      id: "vscode",
      name: "VS Code",
      where: tr(".mcp.json, na raiz do workspace", ".mcp.json, at the workspace root"),
      snippets: [{ label: tr("Arquivo", "File"), text: json(http) }],
      note: tr(
        "É o mesmo arquivo do Claude Code: um .mcp.json serve os dois.",
        "It is the same file as Claude Code's: one .mcp.json serves both.",
      ),
    },
  ];
  return all.filter((c): c is ClientConfig => c !== null);
}

/** "2 agentes conectados". */
export function sessionsLabel(count: number): string {
  return count === 0
    ? tr("Nenhum agente conectado", "No agents connected")
    : tr(
        `${count} agente${count === 1 ? "" : "s"} conectado${count === 1 ? "" : "s"}`,
        `${count} agent${count === 1 ? "" : "s"} connected`,
      );
}

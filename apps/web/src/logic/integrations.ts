/** Pure rules for the "Agentes" tab: what each agent needs to reach the MCP (ADR-0011). */
import type { HostInfo } from "@reator-llm-local/shared";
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
      where: ".mcp.json, na pasta do projeto",
      snippets: [
        { label: "Arquivo", text: json(http) },
        {
          label: "Ou pelo terminal",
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
              label: "Arquivo",
              text: json({
                mcpServers: {
                  [MCP_SERVER_NAME]: { command: "npx", args: ["-y", "mcp-remote", url] },
                },
              }),
            },
          ],
          note: "O arquivo do Claude Desktop só aceita servidores locais por linha de comando: a ponte mcp-remote (pacote de terceiros, baixado pelo npx) precisa do Node.js instalado.",
        },
    {
      id: "opencode",
      name: "OpenCode",
      where: "opencode.json, na pasta do projeto ou em ~/.config/opencode",
      snippets: [
        {
          label: "Arquivo",
          text: json({
            $schema: "https://opencode.ai/config.json",
            mcp: { servers: { [MCP_SERVER_NAME]: { type: "remote", url, oauth: false } } },
          }),
        },
        { label: "Ou pelo terminal", text: `opencode mcp add ${MCP_SERVER_NAME} --url ${url}` },
      ],
      note: null,
    },
    {
      id: "cursor",
      name: "Cursor",
      where: "~/.cursor/mcp.json (ou .cursor/mcp.json no projeto)",
      snippets: [{ label: "Arquivo", text: json({ mcpServers: { [MCP_SERVER_NAME]: { url } } }) }],
      note: null,
    },
    {
      id: "vscode",
      name: "VS Code",
      where: ".mcp.json, na raiz do workspace",
      snippets: [{ label: "Arquivo", text: json(http) }],
      note: "É o mesmo arquivo do Claude Code: um .mcp.json serve os dois.",
    },
  ];
  return all.filter((c): c is ClientConfig => c !== null);
}

/** "2 agentes conectados". */
export function sessionsLabel(count: number): string {
  return count === 0
    ? "Nenhum agente conectado"
    : `${count} agente${count === 1 ? "" : "s"} conectado${count === 1 ? "" : "s"}`;
}

// The Integrações tab (ADR-0011, ADR-0012): logic, the hook and the screen, by role and accessible name.
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActivityEvent, SettingsView } from "@reator-llm-local/shared";
import type { DaemonClient, DaemonHandlers } from "../src/api/daemon-client.ts";
import { ActivityMenu } from "../src/components/ActivityMenu.tsx";
import { DashboardView } from "../src/components/DashboardView.tsx";
import { HistoryView } from "../src/components/HistoryView.tsx";
import { IntegrationsView } from "../src/components/IntegrationsView.tsx";
import { useDashboard } from "../src/hooks/useDashboard.ts";
import { eventDetails } from "../src/logic/history.ts";
import { clientConfigs, sessionsLabel } from "../src/logic/integrations.ts";

afterEach(cleanup);

const URL_MCP = "http://127.0.0.1:4317/mcp";
const view = (over: Partial<SettingsView["mcp"]> = {}): SettingsView => ({
  mcp: { level: "off", url: URL_MCP, sessions: [], ...over },
});

describe("clientConfigs", () => {
  const configs = clientConfigs(URL_MCP);
  const first = (id: string) => configs.find((c) => c.id === id)!.snippets[0]!.text;

  it("has a ready config for each agent, all pointing at the address", () => {
    expect(configs.map((c) => c.name)).toEqual([
      "Claude Code",
      "Claude Desktop",
      "OpenCode",
      "Cursor",
      "VS Code",
    ]);
    for (const c of configs) expect(c.snippets[0]!.text).toContain(URL_MCP);
  });

  it("writes each client's own format", () => {
    expect(JSON.parse(first("claude-code"))).toEqual({
      mcpServers: { reator: { type: "http", url: URL_MCP } },
    });
    expect(JSON.parse(first("cursor"))).toEqual({ mcpServers: { reator: { url: URL_MCP } } });
    expect(JSON.parse(first("opencode"))).toMatchObject({
      mcp: { servers: { reator: { type: "remote", url: URL_MCP, oauth: false } } },
    });
    expect(JSON.parse(first("vscode"))).toEqual(JSON.parse(first("claude-code")));
    expect(JSON.parse(first("claude-desktop"))).toEqual({
      mcpServers: { reator: { command: "npx", args: ["-y", "mcp-remote", URL_MCP] } },
    });
    const cc = configs.find((c) => c.id === "claude-code")!;
    expect(cc.snippets[1]!.text).toBe(`claude mcp add --transport http reator ${URL_MCP}`);
  });

  it("warns that Claude Desktop needs Node and a third-party bridge", () => {
    expect(configs.find((c) => c.id === "claude-desktop")!.note).toMatch(/terceiros.*Node\.js/);
  });

  it("counts agents in Portuguese", () => {
    expect(sessionsLabel(0)).toBe("Nenhum agente conectado");
    expect(sessionsLabel(1)).toBe("1 agente conectado");
    expect(sessionsLabel(3)).toBe("3 agentes conectados");
  });
});

describe("useDashboard settings", () => {
  it("follows the settings stream and saves the switch", async () => {
    let handlers: DaemonHandlers | null = null;
    const saved: unknown[] = [];
    const client = {
      connect(h: DaemonHandlers) {
        handlers = h;
        return () => {};
      },
      saveSettings: vi.fn(async (s: unknown) => {
        saved.push(s);
      }),
    } as unknown as DaemonClient;
    const { result } = renderHook(() => useDashboard(client));
    expect(result.current.settings).toBeNull();
    act(() => handlers!.onSettings!(view({ level: "read" })));
    expect(result.current.settings?.mcp.level).toBe("read");
    let err: string | null = "x";
    await act(async () => {
      err = await result.current.setMcpLevel("control");
    });
    expect(err).toBeNull();
    expect(saved).toEqual([{ mcp: { level: "control" } }]);
  });
});

describe("IntegrationsView", () => {
  it("is a tab of its own", () => {
    render(
      <DashboardView
        snapshot={null}
        connected
        notices={[]}
        events={[]}
        metrics={[]}
        onAction={vi.fn()}
        onDismissNotice={vi.fn()}
        onClearHistory={vi.fn()}
        servers={[]}
        onRefreshServers={vi.fn()}
        onAddServer={vi.fn()}
        onRemoveServer={vi.fn()}
        settings={view()}
      />,
    );
    fireEvent.click(screen.getByRole("tab", { name: "Integrações" }));
    expect(screen.getByRole("heading", { name: "Integrações" })).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: "Servidor MCP" })).toBeTruthy();
  });

  const checked = () =>
    within(screen.getByRole("radiogroup", { name: "Servidor MCP" }))
      .getAllByRole("radio")
      .filter((r) => r.getAttribute("aria-checked") === "true")
      .map((r) => r.textContent);

  it("is off by default, says /mcp answers 404, and offers the three levels (ADR-0012)", async () => {
    const onLevel = vi.fn(async () => null);
    render(<IntegrationsView settings={view()} onMcpLevel={onLevel} />);
    const group = screen.getByRole("radiogroup", { name: "Servidor MCP" });
    expect(
      within(group)
        .getAllByRole("radio")
        .map((r) => r.textContent),
    ).toEqual(["Desligado", "Só leitura", "Controle"]);
    expect(checked()).toEqual(["Desligado"]);
    expect(screen.getByText("Desligado: o endereço responde 404")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("radio", { name: "Só leitura" })));
    expect(onLevel).toHaveBeenCalledWith("read");
  });

  it("arrow keys move through the levels, like a radio group", async () => {
    const onLevel = vi.fn(async () => null);
    render(<IntegrationsView settings={view({ level: "read" })} onMcpLevel={onLevel} />);
    const read = screen.getByRole("radio", { name: "Só leitura" });
    expect(read.tabIndex).toBe(0);
    expect(screen.getByRole("radio", { name: "Controle" }).tabIndex).toBe(-1);
    await act(async () => fireEvent.keyDown(read, { key: "ArrowRight" }));
    expect(onLevel).toHaveBeenLastCalledWith("control");
  });

  it("at Controle, says agents also run Ações and that each one shows", () => {
    render(<IntegrationsView settings={view({ level: "control" })} onMcpLevel={vi.fn()} />);
    expect(checked()).toEqual(["Controle"]);
    expect(screen.getByText(/também ligam, desligam, carregam, descarregam e testam/)).toBeTruthy();
    expect(screen.queryByText(/Pelo MCP nada liga/)).toBeNull();
  });

  it("shows the address, the agents connected and that it only reads", () => {
    render(
      <IntegrationsView
        settings={view({
          level: "read",
          sessions: [
            { client: "Claude Code", startedAt: "2026-12-05T10:00:00Z", lastAt: "x" },
            { client: "Cursor", startedAt: "2026-12-05T10:05:00Z", lastAt: "x" },
          ],
        })}
        onMcpLevel={vi.fn()}
      />,
    );
    expect(checked()).toEqual(["Só leitura"]);
    expect(screen.getByRole("button", { name: `Copiar Endereço: ${URL_MCP}` })).toBeTruthy();
    const list = screen.getByRole("list", { name: "Agentes conectados" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual([expect.stringContaining("Claude Code"), expect.stringContaining("Cursor")]);
    expect(screen.getByText("2 agentes conectados")).toBeTruthy();
    expect(screen.getByText(/Pelo MCP nada liga, desliga, carrega/)).toBeTruthy();
  });

  it("shows an error when saving fails", async () => {
    render(<IntegrationsView settings={view()} onMcpLevel={vi.fn(async () => "Sem conexão.")} />);
    await act(async () => fireEvent.click(screen.getByRole("radio", { name: "Controle" })));
    expect(screen.getByRole("alert").textContent).toBe("Sem conexão.");
  });

  it("copies each agent's config, picked by name", async () => {
    const writeText = vi.fn(async () => {});
    Object.assign(navigator, { clipboard: { writeText } });
    render(<IntegrationsView settings={view()} onMcpLevel={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Claude Code" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "Cursor" }));
    const card = screen.getByRole("article", { name: "Cursor" });
    await act(async () =>
      fireEvent.click(within(card).getByRole("button", { name: "Copiar configuração do Cursor" })),
    );
    expect(writeText).toHaveBeenCalledWith(
      JSON.stringify({ mcpServers: { reator: { url: URL_MCP } } }, null, 2),
    );
    expect(
      within(card).getByRole("button", { name: "Copiar configuração do Cursor" }).textContent,
    ).toBe("Copiado");
    fireEvent.click(screen.getByRole("button", { name: "Claude Desktop" }));
    expect(screen.getByText(/precisa do Node\.js instalado/)).toBeTruthy();
  });
});

describe("MCP queries in the Histórico", () => {
  const queried = (id: number, client: string): ActivityEvent => ({
    id,
    at: new Date(Date.now() - 60_000).toISOString(),
    kind: "queried",
    runtimeId: null,
    text: `${client} consultou via MCP · get_status · 3 chamadas`,
    mcp: {
      client,
      tools: ["get_status"],
      calls: 3,
      since: new Date(Date.now() - 5 * 60_000).toISOString(),
    },
  });
  const loaded: ActivityEvent = {
    id: 1,
    at: new Date(Date.now() - 120_000).toISOString(),
    kind: "loaded",
    runtimeId: "ollama",
    modelId: "qwen3:8b",
    text: "qwen3:8b carregado · 5,2 GB",
  };

  it("have a filter of their own and an MCP tag", () => {
    render(
      <HistoryView events={[queried(2, "Cursor"), loaded]} snapshot={null} onClear={vi.fn()} />,
    );
    const timeline = () => screen.getAllByRole("listitem").map((li) => li.textContent ?? "");
    expect(timeline().some((t) => t.includes("MCPCursor consultou via MCP"))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "MCP" }));
    expect(timeline()).toEqual([expect.stringContaining("Cursor consultou via MCP")]);
    fireEvent.click(screen.getByRole("button", { name: "Runtimes" }));
    expect(screen.getByText("Nada neste filtro.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Modelos" }));
    expect(timeline()).toEqual([expect.stringContaining("qwen3:8b carregado")]);
  });

  it("an agent's Ação shows in the MCP filter and in Atividade (ADR-0012)", () => {
    localStorage.clear();
    const asked: ActivityEvent = {
      id: 4,
      at: new Date(Date.now() - 30_000).toISOString(),
      kind: "agent_action",
      runtimeId: "ollama",
      modelId: "qwen3:8b",
      text: "Claude Code pediu: carregar qwen3:8b",
      agent: { client: "Claude Code", tool: "load_model", action: "carregar qwen3:8b" },
    };
    expect(eventDetails(asked)).toEqual(["via load_model"]);
    render(<HistoryView events={[asked, loaded]} snapshot={null} onClear={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "MCP" }));
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      expect.stringContaining("Claude Code pediu: carregar qwen3:8b"),
    ]);
    cleanup();
    render(<ActivityMenu events={[asked, loaded]} onOpenHistory={vi.fn()} />);
    expect(screen.getByLabelText("2 novas")).toBeTruthy();
  });

  it("say how long the group of calls lasted", () => {
    const [detail] = eventDetails(queried(2, "Cursor"));
    expect(detail).toMatch(/^de \d\d:\d\d a \d\d:\d\d$/);
    const oneMinute = queried(3, "Cursor");
    oneMinute.mcp!.since = oneMinute.at;
    expect(eventDetails(oneMinute)).toEqual([]);
  });

  it("don't show in the top-bar Atividade nor count as new", () => {
    localStorage.clear();
    render(<ActivityMenu events={[queried(3, "Cursor"), loaded]} onOpenHistory={vi.fn()} />);
    const btn = screen.getByRole("button", { name: /Atividade/ });
    expect(btn.textContent).toContain("qwen3:8b carregado");
    expect(btn.textContent).not.toContain("consultou");
    expect(screen.getByLabelText("1 novas")).toBeTruthy();
    fireEvent.click(btn);
    expect(screen.queryByText(/consultou via MCP/)).toBeNull();
  });
});

// The Agentes tab (ADR-0011, ADR-0012, ADR-0013): logic, the hook and the screen, by role and accessible name.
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
import { AgentsConfig } from "../src/components/AgentsConfig.tsx";
import { useDashboard } from "../src/hooks/useDashboard.ts";
import { eventDetails } from "../src/logic/history.ts";
import { clientConfigs, sessionsLabel } from "../src/logic/integrations.ts";
import {
  agentsOn,
  agentTrafficText,
  fmtCompact,
  fmtTokens,
  gatewayConfigs,
  localDay,
  servingText,
  tokenTotals,
} from "../src/logic/agents.ts";
import { AgentUsage } from "../src/components/AgentUsage.tsx";

afterEach(cleanup);

const URL_MCP = "http://127.0.0.1:4317/mcp";
const view = (over: Partial<SettingsView["mcp"]> = {}): SettingsView => ({
  mcp: { level: "off", url: URL_MCP, sessions: [], ...over },
  gateway: { enabled: false, allowLoad: false, url: "http://127.0.0.1:4317/gateway" },
  llamacpp: { serverPath: null, modelDirs: [] },
  context: { ollama: null, lmstudio: null },
  updates: { check: null, skipped: null },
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

describe("Agentes: configuração", () => {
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
    fireEvent.click(screen.getByRole("tab", { name: "Agentes" }));
    expect(screen.getByRole("heading", { name: "Agentes" })).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: "Servidor MCP" })).toBeTruthy();
  });

  const checked = () =>
    within(screen.getByRole("radiogroup", { name: "Servidor MCP" }))
      .getAllByRole("radio")
      .filter((r) => r.getAttribute("aria-checked") === "true")
      .map((r) => r.textContent);

  it("is off by default, says /mcp answers 404, and offers the three levels (ADR-0012)", async () => {
    const onLevel = vi.fn(async () => null);
    render(
      <AgentsConfig settings={view()} snapshot={null} onGateway={vi.fn()} onMcpLevel={onLevel} />,
    );
    const group = screen.getByRole("radiogroup", { name: "Servidor MCP" });
    expect(
      within(group)
        .getAllByRole("radio")
        .map((r) => r.textContent),
    ).toEqual(["Desligado", "Só leitura", "Controle"]);
    expect(checked()).toEqual(["Desligado"]);
    expect(
      within(screen.getByRole("region", { name: "Servidor MCP" })).getByText(
        "Desligado: o endereço responde 404",
      ),
    ).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("radio", { name: "Só leitura" })));
    expect(onLevel).toHaveBeenCalledWith("read");
  });

  it("arrow keys move through the levels, like a radio group", async () => {
    const onLevel = vi.fn(async () => null);
    render(
      <AgentsConfig
        settings={view({ level: "read" })}
        snapshot={null}
        onGateway={vi.fn()}
        onMcpLevel={onLevel}
      />,
    );
    const read = screen.getByRole("radio", { name: "Só leitura" });
    expect(read.tabIndex).toBe(0);
    expect(screen.getByRole("radio", { name: "Controle" }).tabIndex).toBe(-1);
    await act(async () => fireEvent.keyDown(read, { key: "ArrowRight" }));
    expect(onLevel).toHaveBeenLastCalledWith("control");
  });

  it("at Controle, says agents also run Ações and that each one shows", () => {
    render(
      <AgentsConfig
        settings={view({ level: "control" })}
        snapshot={null}
        onGateway={vi.fn()}
        onMcpLevel={vi.fn()}
      />,
    );
    expect(checked()).toEqual(["Controle"]);
    expect(screen.getByText(/também ligam, desligam, carregam, descarregam e testam/)).toBeTruthy();
    expect(screen.queryByText(/Pelo MCP nada liga/)).toBeNull();
  });

  it("shows the address, the agents connected and that it only reads", () => {
    render(
      <AgentsConfig
        settings={view({
          level: "read",
          sessions: [
            { client: "Claude Code", startedAt: "2026-12-05T10:00:00Z", lastAt: "x" },
            { client: "Cursor", startedAt: "2026-12-05T10:05:00Z", lastAt: "x" },
          ],
        })}
        snapshot={null}
        onGateway={vi.fn()}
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
    render(
      <AgentsConfig
        settings={view()}
        snapshot={null}
        onGateway={vi.fn()}
        onMcpLevel={vi.fn(async () => "Sem conexão.")}
      />,
    );
    await act(async () => fireEvent.click(screen.getByRole("radio", { name: "Controle" })));
    expect(screen.getByRole("alert").textContent).toBe("Sem conexão.");
  });

  it("copies each agent's config, picked by name", async () => {
    const writeText = vi.fn(async () => {});
    Object.assign(navigator, { clipboard: { writeText } });
    render(
      <AgentsConfig settings={view()} snapshot={null} onGateway={vi.fn()} onMcpLevel={vi.fn()} />,
    );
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

describe("Agentes: Gateway (ADR-0013)", () => {
  const GW = "http://127.0.0.1:4317/gateway";
  const day = (d: string, agent: string, modelId: string, input: number, output: number) => ({
    day: d,
    agent,
    runtimeId: "ollama",
    modelId,
    requests: 1,
    inputTokens: input,
    outputTokens: output,
    durationMs: 1000,
  });

  it("adds today and the last 7 days, by agent and by model", () => {
    const now = Date.parse("2026-12-05T12:00:00");
    const t = tokenTotals(
      [
        day("2026-11-20", "aider", "qwen3:8b", 999, 999),
        day("2026-12-01", "opencode", "qwen3:8b", 100, 50),
        day("2026-12-05", "claude-code", "qwen3:8b", 1000, 500),
        day("2026-12-05", "opencode", "llama3:8b", 10, 5),
      ],
      now,
    );
    expect(t.today).toEqual({ requests: 2, inputTokens: 1010, outputTokens: 505 });
    expect(t.week).toEqual({ requests: 3, inputTokens: 1110, outputTokens: 555 });
    expect(t.byAgent.map((a) => a.agent)).toEqual(["claude-code", "opencode"]);
    expect(t.byModel.map((m) => m.modelId)).toEqual(["qwen3:8b", "llama3:8b"]);
    expect(fmtTokens(32, true)).toBe("≈ 32");
    expect(fmtCompact(164_716)).toBe("164,7 mil");
  });

  it("has a config for each agent, with the agent's name as the key", () => {
    const configs = gatewayConfigs(GW, "ollama", "qwen3:8b");
    expect(configs.map((c) => c.name)).toEqual([
      "Claude Code",
      "OpenCode",
      "Aider",
      "Continue",
      "Cline",
      "Outro",
    ]);
    const text = (id: string) => configs.find((c) => c.id === id)!.snippets[0]!.text;
    expect(text("gw-claude-code")).toContain(`$env:ANTHROPIC_BASE_URL = "${GW}/ollama"`);
    expect(text("gw-claude-code")).toContain(`$env:ANTHROPIC_AUTH_TOKEN = "claude-code"`);
    expect(JSON.parse(text("gw-opencode"))).toMatchObject({
      provider: {
        reator: {
          npm: "@ai-sdk/openai-compatible",
          options: { baseURL: `${GW}/ollama/v1`, apiKey: "opencode" },
          models: { "qwen3:8b": {} },
        },
      },
    });
    expect(text("gw-aider")).toBe(
      `aider --openai-api-base ${GW}/ollama/v1 --openai-api-key aider --model openai/qwen3:8b`,
    );
  });

  it("knows which agents use a model now, with or without Ollama's tag", () => {
    const live = (agent: string, modelId: string) => ({
      id: 1,
      at: "x",
      agent,
      runtimeId: "ollama",
      modelId,
      api: "openai" as const,
      outputTokens: 0,
      firstTokenMs: null,
      tokensPerSecond: null,
    });
    expect(
      agentsOn(
        [live("aider", "llama3"), live("aider", "llama3:latest")],
        "ollama",
        "llama3:latest",
      ),
    ).toEqual(["aider"]);
    expect(agentsOn([live("aider", "qwen3:8b")], "lmstudio", "qwen3:8b")).toEqual([]);
  });

  it("switches the Gateway and lets it load models, from the configuration", async () => {
    const onGateway = vi.fn(async () => null);
    render(
      <AgentsConfig settings={view()} snapshot={null} onMcpLevel={vi.fn()} onGateway={onGateway} />,
    );
    const gw = screen.getByRole("region", { name: "Gateway" });
    expect(within(gw).getByText("Desligado: o endereço responde 404")).toBeTruthy();
    await act(async () =>
      fireEvent.click(
        within(screen.getByRole("radiogroup", { name: "Gateway" })).getByRole("radio", {
          name: "Ligado",
        }),
      ),
    );
    expect(onGateway).toHaveBeenLastCalledWith({ enabled: true });
    await act(async () =>
      fireEvent.click(
        within(screen.getByRole("radiogroup", { name: "Modelo fora da memória" })).getByRole(
          "radio",
          { name: "Carregar" },
        ),
      ),
    );
    expect(onGateway).toHaveBeenLastCalledWith({ allowLoad: true });
  });

  it("shows the Gateway configs with a loaded model's name", () => {
    const snapshot = {
      runtimes: [
        {
          id: "ollama",
          models: [{ id: "qwen3:8b", kind: "chat", loaded: { totalBytes: 1 } }],
        },
      ],
    } as never;
    render(
      <AgentsConfig
        settings={view()}
        snapshot={snapshot}
        onMcpLevel={vi.fn()}
        onGateway={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Gateway" }));
    fireEvent.click(screen.getByRole("button", { name: "Aider" }));
    expect(
      screen.getByRole("button", {
        name: `Copiar Terminal: aider --openai-api-base http://127.0.0.1:4317/gateway/ollama/v1 --openai-api-key aider --model openai/qwen3:8b`,
      }),
    ).toBeTruthy();
  });

  it("Uso: live requests, totals and the latest requests", () => {
    const now = Date.now();
    const usage = {
      live: [
        {
          id: 3,
          at: new Date(now).toISOString(),
          agent: "opencode",
          runtimeId: "ollama",
          modelId: "qwen3:8b",
          api: "openai" as const,
          outputTokens: 40,
          firstTokenMs: 300,
          tokensPerSecond: 21.5,
        },
      ],
      recent: [
        {
          id: 2,
          at: new Date(now - 60_000).toISOString(),
          agent: "aider",
          runtimeId: "ollama",
          modelId: "qwen3:8b",
          api: "openai" as const,
          kind: "chat" as const,
          inputTokens: 1200,
          outputTokens: 32,
          firstTokenMs: 400,
          tokensPerSecond: 30,
          durationMs: 1500,
          estimated: true,
          outcome: "cancelled" as const,
          status: 200,
        },
      ],
      days: [{ ...day(localDay(now), "aider", "qwen3:8b", 1200, 32) }],
    };
    render(<AgentUsage usage={usage} snapshot={null} gatewayOn onConfigure={vi.fn()} now={now} />);
    const live = screen.getByRole("list", { name: "Pedidos em andamento" });
    expect(live.textContent).toMatch(/opencode.*qwen3:8b.*21,5 tokens\/s/);
    const byAgent = screen.getByRole("table", { name: "Tokens por agente, 7 dias" });
    expect(within(byAgent).getByRole("rowheader", { name: "aider" })).toBeTruthy();
    expect(within(byAgent).getByText("1.200")).toBeTruthy();
    const recent = screen.getByRole("list", { name: "Últimos pedidos" });
    expect(recent.textContent).toMatch(/saída ≈ 32.*cancelado \(200\)/);
  });

  it("Uso says the Gateway is off and leads to the configuration", () => {
    const onConfigure = vi.fn();
    render(<AgentUsage usage={null} snapshot={null} gatewayOn={false} onConfigure={onConfigure} />);
    expect(screen.getByText(/O Gateway está desligado/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Configurar" }));
    expect(onConfigure).toHaveBeenCalled();
  });

  it("Desempenho says which agents the local AI is serving", () => {
    const l = {
      id: 1,
      at: "x",
      agent: "opencode",
      runtimeId: "ollama",
      modelId: "qwen3:8b",
      api: "openai" as const,
      outputTokens: 0,
      firstTokenMs: null,
      tokensPerSecond: null,
    };
    const snap = { runtimes: [{ id: "ollama", displayName: "Ollama" }] } as never;
    expect(servingText([], snap)).toBeNull();
    expect(servingText([l, { ...l, id: 2 }], snap)).toBe("Atendendo opencode (qwen3:8b no Ollama)");
  });

  it("a Teste de modelo warns while an agent uses the same model", () => {
    expect(agentTrafficText(["opencode"])).toBe(
      "opencode está usando este modelo pelo Gateway agora: o teste divide a máquina e mede menos que o normal.",
    );
  });
});

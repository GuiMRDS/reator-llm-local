// Screen tests: render the real components and drive them like a user would.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityEvent, Metrics, RuntimeView, Snapshot } from "@reator-llm-local/shared";
import { ActivityMenu } from "../src/components/ActivityMenu.tsx";
import { DashboardView, type DashboardViewProps } from "../src/components/DashboardView.tsx";
import { HistoryView } from "../src/components/HistoryView.tsx";
import { PerformanceView } from "../src/components/PerformanceView.tsx";
import { ServersView } from "../src/components/ServersView.tsx";

const runtime = (over: Partial<RuntimeView> = {}): RuntimeView => ({
  id: "ollama",
  displayName: "Ollama",
  processPerModel: false,
  state: "running",
  externallyStarted: false,
  installPath: "C:/Ollama/ollama.exe",
  error: null,
  pendingAction: null,
  models: [
    {
      id: "qwen3:8b",
      sizeBytes: 5e9,
      family: "qwen3",
      parameterSize: "8.2B",
      quantization: "Q4_K_M",
      kind: "chat",
      loaded: null,
    },
  ],
  ...over,
});

const snapshot = (...runtimes: RuntimeView[]): Snapshot => ({
  runtimes,
  system: { totalRamBytes: 16e9, freeRamBytes: 8e9 },
  updatedAt: "now",
});

const ev = (id: number, kind: ActivityEvent["kind"], text: string, extra = {}): ActivityEvent => ({
  id,
  at: new Date(Date.now() - (10 - id) * 60_000).toISOString(),
  kind,
  runtimeId: "ollama",
  text,
  ...extra,
});

const sample = (sec: number): Metrics => ({
  at: new Date(Date.now() - (60 - sec) * 1000).toISOString(),
  cpu: { percent: 20, cores: 12, physicalCores: 6, name: "Ryzen", speedGhz: 3.6, baseGhz: 3.6 },
  system: { processes: 300, threads: 5000, handles: 170000, uptimeSeconds: 3600 },
  ram: {
    totalBytes: 16e9,
    usedBytes: 8e9,
    committedBytes: 9e9,
    commitLimitBytes: 20e9,
    cachedBytes: 2e9,
  },
  disk: { percent: 3, readBytesPerSec: 0, writeBytesPerSec: 0 },
  network: { sendBytesPerSec: 100, receiveBytesPerSec: 100 },
  gpu: { name: "GPU X", percent: 10, vramTotalBytes: 8e9, vramUsedBytes: 2e9, sharedUsedBytes: 0 },
  runtimes: [
    {
      runtimeId: "ollama",
      processes: 2,
      cpuPercent: 3,
      memoryBytes: 1e9,
      gpuPercent: 80,
      vramBytes: 5e9,
    },
  ],
});

beforeEach(() => localStorage.clear());
afterEach(cleanup);

function renderDashboard(over: Partial<DashboardViewProps> = {}) {
  const props: DashboardViewProps = {
    snapshot: snapshot(runtime()),
    connected: true,
    notices: [],
    events: [],
    metrics: [],
    onAction: vi.fn(),
    onDismissNotice: vi.fn(),
    onClearHistory: vi.fn(),
    servers: [],
    onRefreshServers: vi.fn(),
    onAddServer: vi.fn(async () => null),
    onRemoveServer: vi.fn(),
    ...over,
  };
  render(<DashboardView {...props} />);
  return props;
}

describe("Controle", () => {
  it("runtime and model buttons send the right Actions", () => {
    const props = renderDashboard({
      snapshot: snapshot(
        runtime({ state: "stopped" }),
        runtime({ id: "lmstudio", displayName: "LM Studio", models: [] }),
      ),
    });
    const ollama = screen.getByRole("article", { name: "Ollama" });
    fireEvent.click(within(ollama).getByRole("button", { name: /Ligar/ }));
    expect(props.onAction).toHaveBeenCalledWith({ kind: "start", runtimeId: "ollama" });
    // Stopped runtime: no buttons on its models, only what to do.
    const row = screen.getByLabelText("qwen3:8b");
    expect(within(row).queryByRole("button")).toBeNull();
    expect(row.textContent).toContain("Ligue o Ollama.");
  });

  it("loads a model when its runtime is on", () => {
    const props = renderDashboard();
    fireEvent.click(
      within(screen.getByLabelText("qwen3:8b")).getByRole("button", { name: /Carregar/ }),
    );
    expect(props.onAction).toHaveBeenCalledWith({
      kind: "load",
      runtimeId: "ollama",
      modelId: "qwen3:8b",
    });
  });

  it("tabs switch between Controle, Desempenho and Histórico", () => {
    renderDashboard();
    fireEvent.click(screen.getByRole("tab", { name: "Desempenho" }));
    expect(screen.getByText("Coletando a primeira leitura do computador…")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Histórico" }));
    expect(screen.getByRole("heading", { name: "Histórico" })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Controle" }));
    expect(screen.getByRole("article", { name: "Ollama" })).toBeTruthy();
  });
});

describe("Cancelar", () => {
  it("while a runtime starts, Desligar becomes Cancelar", () => {
    const props = renderDashboard({
      snapshot: snapshot(runtime({ state: "starting", pendingAction: { kind: "start" } })),
    });
    const card = screen.getByRole("article", { name: "Ollama" });
    expect(within(card).queryByRole("button", { name: /Desligar/ })).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: /Cancelar/ }));
    expect(props.onAction).toHaveBeenCalledWith({ kind: "cancel", runtimeId: "ollama" });
  });

  it("while a model loads, its row offers Cancelar", () => {
    const props = renderDashboard({
      snapshot: snapshot(runtime({ pendingAction: { kind: "load", modelId: "qwen3:8b" } })),
    });
    const row = screen.getByLabelText("qwen3:8b");
    fireEvent.click(within(row).getByRole("button", { name: /Cancelar/ }));
    expect(props.onAction).toHaveBeenCalledWith({ kind: "cancel", runtimeId: "ollama" });
  });

  it("no Cancelar when nothing is starting or loading", () => {
    renderDashboard();
    expect(screen.queryByRole("button", { name: /Cancelar/ })).toBeNull();
  });
});

describe("Atividade (top bar)", () => {
  const events = [
    ev(2, "running", "Ollama ligado", { durationMs: 9000 }),
    ev(1, "starting", "Ollama ligando"),
  ];

  it("shows the latest event and how many are new; opening marks them seen", () => {
    const onOpenHistory = vi.fn();
    render(<ActivityMenu events={events} onOpenHistory={onOpenHistory} />);
    const button = screen.getByRole("button", { name: /Atividade/ });
    expect(button.textContent).toContain("Ollama ligado");
    expect(screen.getByLabelText("2 novas")).toBeTruthy();

    fireEvent.click(button);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("ligou em 9 s")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByLabelText("2 novas")).toBeNull();

    fireEvent.click(button);
    fireEvent.click(screen.getByRole("button", { name: /Ver histórico completo/ }));
    expect(onOpenHistory).toHaveBeenCalledOnce();
  });
});

describe("Histórico", () => {
  const events = [
    ev(3, "unloaded", "qwen3:8b saiu da memória", {
      modelId: "qwen3:8b",
      durationMs: 600_000,
      activeMs: 60_000,
    }),
    ev(2, "loaded", "qwen3:8b carregado · 5,2 GB", { modelId: "qwen3:8b", bytes: 5.6e9 }),
  ];

  it("shows usage per model and the timeline details", () => {
    render(<HistoryView events={events} snapshot={snapshot(runtime())} onClear={vi.fn()} />);
    expect(screen.getByText("1×")).toBeTruthy();
    expect(screen.getByText("ficou 10 min na memória")).toBeTruthy();
    expect(screen.getByText("em uso 1 min")).toBeTruthy();
  });

  it("clearing asks for confirmation first", () => {
    const onClear = vi.fn();
    render(<HistoryView events={events} snapshot={snapshot(runtime())} onClear={onClear} />);
    fireEvent.click(screen.getByRole("button", { name: /Limpar histórico/ }));
    expect(onClear).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    fireEvent.click(screen.getByRole("button", { name: /Limpar histórico/ }));
    fireEvent.click(screen.getByRole("button", { name: /Apagar 2 eventos/ }));
    expect(onClear).toHaveBeenCalledOnce();
  });
});

describe("Desempenho", () => {
  it("lists the machine and the local agent; picking one shows its detail", () => {
    render(
      <PerformanceView
        snapshot={snapshot(runtime())}
        metrics={[sample(0), sample(30), sample(59)]}
      />,
    );
    // Two columns, side by side: the computer and the local AI, each with its own pick.
    const machine = screen.getByRole("region", { name: "Computador" });
    const ai = screen.getByRole("region", { name: "IA local" });
    for (const name of ["CPU", "Memória", "Disco", "Rede", "GPU 0"]) {
      expect(within(machine).getByText(name, { selector: ".rail-text b" })).toBeTruthy();
    }
    for (const name of ["Toda a IA", "Ollama"]) {
      expect(within(ai).getByText(name, { selector: ".rail-text b" })).toBeTruthy();
    }
    expect(within(machine).getByRole("heading", { level: 2 }).textContent).toBe("CPU");
    expect(within(ai).getByRole("heading", { level: 2 }).textContent).toBe("Toda a IA");
    // "Toda a IA": the AI's GPU share (80%) against the whole machine.
    expect(within(ai).getByText("80%", { selector: ".stage-readout b" })).toBeTruthy();
    fireEvent.click(within(ai).getByText("Ollama", { selector: ".rail-text b" }));
    expect(within(ai).getByRole("heading", { level: 2 }).textContent).toBe("Ollama");
    // Picking in one column never changes the other.
    expect(within(machine).getByRole("heading", { level: 2 }).textContent).toBe("CPU");
  });
});

describe("Acessibilidade", () => {
  it("tabs are real tabs: selected state, panel link and arrow keys", () => {
    renderDashboard();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual([
      "true",
      "false",
      "false",
      "false",
      "false",
      "false",
    ]);
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe("tab-control");
    fireEvent.keyDown(tabs[0]!, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Desempenho" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(document.activeElement?.id).toBe("tab-usage");
    fireEvent.keyDown(screen.getByRole("tab", { name: "Desempenho" }), { key: "End" });
    expect(screen.getByRole("tab", { name: "Agentes" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(screen.getByRole("tab", { name: "Agentes" }), { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Controle" }).getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  it("filter chips say which one is on", () => {
    renderDashboard();
    expect(screen.getByRole("button", { name: "Todos" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Chat" }));
    expect(screen.getByRole("button", { name: "Chat" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Todos" }).getAttribute("aria-pressed")).toBe(
      "false",
    );
  });

  it("every chart can be read as a table, newest first", () => {
    render(
      <PerformanceView
        snapshot={snapshot(runtime())}
        metrics={[sample(0), sample(30), sample(59)]}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: "Tabela" })[0]!);
    const table = screen.getByRole("table");
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(4); // header + 3 samples
    expect(rows[1]!.textContent).toContain("agora");
    expect(rows[1]!.textContent).toContain("20%");
    fireEvent.click(screen.getByRole("button", { name: "Gráfico" }));
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("Servidores", () => {
  const ollama = {
    url: "http://127.0.0.1:11434",
    name: "Ollama",
    source: "known" as const,
    runtimeId: "ollama",
    online: true,
    apis: ["ollama" as const, "openai" as const],
    version: "0.32.15",
    models: ["qwen3:8b", "nomic-embed-text:latest"],
    checkedAt: "x",
  };
  const remote = {
    ...ollama,
    url: "http://192.168.0.50:8000",
    name: "192.168.0.50:8000",
    source: "manual" as const,
    runtimeId: null,
    online: false,
    apis: [],
    version: null,
    models: [],
  };

  it("checks on open, shows addresses to copy and models; only added ones can be removed", () => {
    const onRefresh = vi.fn();
    const onRemove = vi.fn();
    const writeText = vi.fn(async () => {});
    Object.assign(navigator, { clipboard: { writeText } });
    render(
      <ServersView
        servers={[remote, ollama]}
        onRefresh={onRefresh}
        onAdd={vi.fn()}
        onRemove={onRemove}
      />,
    );
    expect(onRefresh).toHaveBeenCalledOnce();

    const row = screen.getByRole("article", { name: "Ollama" });
    expect(within(row).getByText("controlado pelo Reator · v0.32.15")).toBeTruthy();
    expect(within(row).getByText("qwen3:8b")).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: /Copiar Compatível com OpenAI/ }));
    expect(writeText).toHaveBeenCalledWith("http://127.0.0.1:11434/v1");
    expect(within(row).queryByRole("button", { name: /Remover/ })).toBeNull();

    const other = screen.getByRole("article", { name: "192.168.0.50:8000" });
    expect(within(other).getByText("sem resposta")).toBeTruthy();
    expect(within(other).getByText(/outra máquina/)).toBeTruthy();
    fireEvent.click(within(other).getByRole("button", { name: /Remover/ }));
    expect(onRemove).toHaveBeenCalledWith("http://192.168.0.50:8000");
  });

  it("adding an invalid address shows the reason next to the field", async () => {
    const onAdd = vi.fn(async () => "Endereço inválido. Use algo como http://192.168.0.50:11434");
    render(<ServersView servers={[]} onRefresh={vi.fn()} onAdd={onAdd} onRemove={vi.fn()} />);
    fireEvent.change(screen.getByRole("textbox", { name: /Endereço/ }), {
      target: { value: "ftp://x" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));
    expect(onAdd).toHaveBeenCalledWith("ftp://x");
    expect((await screen.findByRole("alert")).textContent).toMatch(/Endereço inválido/);
  });

  it("is a tab of its own", () => {
    renderDashboard();
    fireEvent.click(screen.getByRole("tab", { name: "Servidores" }));
    expect(screen.getByRole("heading", { name: "Servidores" })).toBeTruthy();
  });
});

describe("a Runtime run by a system service (ADR-0019)", () => {
  it("can't be switched off here, and the card says how to do it", () => {
    renderDashboard({
      snapshot: snapshot(
        runtime({
          externallyStarted: true,
          service: { manager: "systemd", name: "ollama.service" },
        }),
      ),
    });
    const card = screen.getByRole("article", { name: "Ollama" });
    const stop = within(card).getByRole("button", { name: "Desligar" });
    expect((stop as HTMLButtonElement).disabled).toBe(true);
    expect(stop.getAttribute("aria-describedby")).toBe("service-ollama");
    const note = card.querySelector("#service-ollama")!;
    expect(note.textContent).toContain("Serviço do sistema (ollama.service, pelo systemd)");
    expect(within(card).getByText("sudo systemctl stop ollama.service")).toBeTruthy();
    // Loading and testing still work.
    expect(
      within(screen.getByLabelText("qwen3:8b")).getByRole("button", { name: /Carregar/ }),
    ).toBeTruthy();
  });

  it("the command fits each service manager", async () => {
    const { stopCommand } = await import("../src/logic/service.ts");
    expect(stopCommand({ manager: "systemd-user", name: "ollama.service" })).toBe(
      "systemctl --user stop ollama.service",
    );
    expect(stopCommand({ manager: "launchd", name: "homebrew.mxcl.ollama" })).toBe(
      "brew services stop ollama",
    );
    expect(stopCommand({ manager: "launchd", name: "com.example.ollama" })).toBe(
      "launchctl bootout gui/$(id -u)/com.example.ollama",
    );
  });

  it("Desligar works as before when no service runs it", () => {
    const props = renderDashboard();
    const card = screen.getByRole("article", { name: "Ollama" });
    fireEvent.click(within(card).getByRole("button", { name: "Desligar" }));
    expect(props.onAction).toHaveBeenCalledWith({ kind: "stop", runtimeId: "ollama" });
    expect(card.querySelector(".core-service")).toBeNull();
  });
});

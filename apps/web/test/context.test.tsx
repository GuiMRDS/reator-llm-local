// The context limit of Ollama and LM Studio (ADR-0017): none by default, chosen in Configurar.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RuntimeView, SettingsView, Snapshot } from "@reator-llm-local/shared";
import { DashboardView, type DashboardViewProps } from "../src/components/DashboardView.tsx";
import { LIMIT_CHOICES, limitNote } from "../src/logic/context.ts";

afterEach(cleanup);

const runtime = (over: Partial<RuntimeView> = {}): RuntimeView => ({
  id: "ollama",
  displayName: "Ollama",
  processPerModel: false,
  state: "stopped",
  externallyStarted: false,
  installPath: "C:/Ollama/ollama.exe",
  error: null,
  pendingAction: null,
  models: [],
  ...over,
});

const snapshot = (...runtimes: RuntimeView[]): Snapshot => ({
  runtimes,
  system: { totalRamBytes: 16e9, freeRamBytes: 8e9 },
  updatedAt: "now",
});

const settings = (ollama: number | null = null): SettingsView => ({
  mcp: { level: "off", url: "http://127.0.0.1:4317/mcp", sessions: [] },
  gateway: { enabled: false, allowLoad: false, url: "http://127.0.0.1:4317/gateway" },
  llamacpp: { serverPath: null, modelDirs: [] },
  context: { ollama, lmstudio: null },
  updates: { check: null, skipped: null },
});

function renderDashboard(over: Partial<DashboardViewProps> = {}) {
  const props: DashboardViewProps = {
    snapshot: snapshot(
      runtime(),
      runtime({ id: "lmstudio", displayName: "LM Studio", installPath: "C:/lms.exe" }),
    ),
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
    settings: settings(),
    onContextLimit: vi.fn(async () => null),
    ...over,
  };
  render(<DashboardView {...props} />);
  return props;
}

describe("Contexto do Ollama e do LM Studio", () => {
  it("starts at the model's maximum and saves a limit", async () => {
    const props = renderDashboard();
    fireEvent.click(screen.getByRole("button", { name: "Configurar Ollama" }));
    const dialog = screen.getByRole("dialog", { name: "Configurar Ollama" });
    const select = within(dialog).getByRole<HTMLSelectElement>("combobox", {
      name: "Contexto do Ollama",
    });
    expect(select.selectedOptions[0]!.textContent).toBe("Máximo do modelo (padrão)");
    expect(select.getAttribute("aria-describedby")).toBeTruthy();
    fireEvent.change(select, { target: { value: "8192" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(props.onContextLimit).toHaveBeenCalledWith("ollama", 8192));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("goes back to no limit, and shows a problem without closing", async () => {
    const props = renderDashboard({
      settings: settings(8192),
      onContextLimit: vi.fn(async () => "Contexto mínimo: 2.048 tokens."),
    });
    fireEvent.click(screen.getByRole("button", { name: "Configurar Ollama" }));
    const dialog = screen.getByRole("dialog", { name: "Configurar Ollama" });
    const select = within(dialog).getByRole("combobox", { name: "Contexto do Ollama" });
    expect((select as HTMLSelectElement).value).toBe("8192");
    fireEvent.change(select, { target: { value: "" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(props.onContextLimit).toHaveBeenCalledWith("ollama", null));
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Contexto mínimo: 2.048 tokens.",
    );
  });

  it("LM Studio has the same choice", async () => {
    const props = renderDashboard();
    fireEvent.click(screen.getByRole("button", { name: "Configurar LM Studio" }));
    const dialog = screen.getByRole("dialog", { name: "Configurar LM Studio" });
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Contexto do LM Studio" }), {
      target: { value: "32768" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(props.onContextLimit).toHaveBeenCalledWith("lmstudio", 32768));
  });

  it("says when the choice takes effect", () => {
    expect(LIMIT_CHOICES.map((c) => c.value)).toEqual([null, 32768, 16384, 8192, 4096]);
    expect(limitNote(runtime())).not.toMatch(/Desligue/);
    expect(limitNote(runtime({ state: "running" }))).toMatch(/Desligue e ligue o Ollama/);
    expect(limitNote(runtime({ state: "running", externallyStarted: true }))).toMatch(
      /já estava ligado quando o Reator abriu/,
    );
    expect(limitNote(runtime({ id: "lmstudio" }))).toMatch(/próximos modelos carregados/);
  });
});

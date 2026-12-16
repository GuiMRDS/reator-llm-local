// llama.cpp in the Controle tab (ADR-0014): no "Ligar", Carregar while off, the Configurar dialog.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RuntimeView, SettingsView, Snapshot } from "@reator-llm-local/shared";
import { DashboardView, type DashboardViewProps } from "../src/components/DashboardView.tsx";
import { addFolder, cleanPath } from "../src/logic/llamacpp.ts";

afterEach(cleanup);

const llama = (over: Partial<RuntimeView> = {}): RuntimeView => ({
  id: "llamacpp",
  displayName: "llama.cpp",
  processPerModel: true,
  state: "stopped",
  externallyStarted: false,
  installPath: "C:\\llama\\llama-server.exe",
  error: null,
  pendingAction: null,
  models: [
    {
      id: "gguf/Qwen3-8B-Q4_K_M.gguf",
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

const settings = (dirs: string[] = ["D:\\Modelos\\gguf"]): SettingsView => ({
  mcp: { level: "off", url: "http://127.0.0.1:4317/mcp", sessions: [] },
  gateway: { enabled: false, allowLoad: false, url: "http://127.0.0.1:4317/gateway" },
  llamacpp: { serverPath: null, modelDirs: dirs },
  context: { ollama: null, lmstudio: null },
  updates: { check: null, skipped: null },
});

function renderDashboard(over: Partial<DashboardViewProps> = {}) {
  const props: DashboardViewProps = {
    snapshot: snapshot(llama()),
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
    onLlamaCpp: vi.fn(async () => null),
    ...over,
  };
  render(<DashboardView {...props} />);
  return props;
}

describe("llama.cpp card", () => {
  it("has Configurar instead of Ligar, and Carregar works while it is off", () => {
    const props = renderDashboard();
    const card = screen.getByRole("article", { name: "llama.cpp" });
    expect(within(card).queryByRole("button", { name: /Ligar/ })).toBeNull();
    expect(within(card).getByRole("button", { name: "Configurar llama.cpp" })).toBeTruthy();
    const row = screen.getByLabelText("gguf/Qwen3-8B-Q4_K_M.gguf");
    fireEvent.click(within(row).getByRole("button", { name: /Carregar/ }));
    expect(props.onAction).toHaveBeenCalledWith({
      kind: "load",
      runtimeId: "llamacpp",
      modelId: "gguf/Qwen3-8B-Q4_K_M.gguf",
    });
  });

  it("not installed: says how, and Configurar is still there", () => {
    renderDashboard({ snapshot: snapshot(llama({ state: "not_installed", models: [] })) });
    const card = screen.getByRole("article", { name: "llama.cpp" });
    expect(within(card).getByText(/Aponte o llama-server ou instale-o/)).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Configurar llama.cpp" })).toBeTruthy();
  });

  it("shows why Windows refused the executable", () => {
    renderDashboard({
      snapshot: snapshot(llama({ state: "error", error: "O Windows bloqueou este llama-server" })),
    });
    expect(screen.getByText("O Windows bloqueou este llama-server")).toBeTruthy();
  });
});

describe("Configurar llama.cpp", () => {
  const open = () => {
    fireEvent.click(screen.getByRole("button", { name: "Configurar llama.cpp" }));
    return screen.getByRole("dialog", { name: "Configurar llama.cpp" });
  };

  it("opens as a modal dialog with focus inside, and Esc closes it giving focus back", () => {
    renderDashboard();
    const opener = screen.getByRole("button", { name: "Configurar llama.cpp" });
    opener.focus();
    const dlg = open();
    expect(dlg.getAttribute("aria-modal")).toBe("true");
    expect(dlg.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(dlg, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("adds and removes folders, refuses a repeated one, and saves the cleaned values", async () => {
    const props = renderDashboard();
    const dlg = open();
    const folder = within(dlg).getByRole("textbox", { name: "Nova pasta de modelos" });
    fireEvent.change(folder, { target: { value: "d:\\modelos\\GGUF\\" } });
    fireEvent.click(within(dlg).getByRole("button", { name: "Adicionar pasta" }));
    expect(within(dlg).getByRole("alert").textContent).toBe("Esta pasta já está na lista.");

    fireEvent.change(folder, { target: { value: '"E:\\Outros modelos"' } });
    fireEvent.keyDown(folder, { key: "Enter" });
    fireEvent.click(within(dlg).getByRole("button", { name: "Remover D:\\Modelos\\gguf" }));
    fireEvent.change(within(dlg).getByRole("textbox", { name: "Caminho do llama-server" }), {
      target: { value: '  "C:\\llama\\llama-server.exe" ' },
    });
    fireEvent.click(within(dlg).getByRole("button", { name: "Salvar" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(props.onLlamaCpp).toHaveBeenCalledWith({
      serverPath: "C:\\llama\\llama-server.exe",
      modelDirs: ["E:\\Outros modelos"],
    });
  });

  it("keeps the dialog open with the Daemon's reason when saving fails", async () => {
    renderDashboard({ onLlamaCpp: vi.fn(async () => "Pasta não encontrada: X:\\nada") });
    const dlg = open();
    fireEvent.click(within(dlg).getByRole("button", { name: "Salvar" }));
    expect((await within(dlg).findByRole("alert")).textContent).toBe(
      "Pasta não encontrada: X:\\nada",
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("an empty path means: look in PATH and the winget folder", async () => {
    const props = renderDashboard();
    fireEvent.click(within(open()).getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(props.onLlamaCpp).toHaveBeenCalledWith({
        serverPath: null,
        modelDirs: ["D:\\Modelos\\gguf"],
      }),
    );
  });
});

describe("llama.cpp settings rules", () => {
  it("cleans a path copied from Explorer and adds folders once", () => {
    expect(cleanPath('  "C:\\a b\\x.exe" ')).toBe("C:\\a b\\x.exe");
    expect(addFolder([], "  ")).toEqual({ dirs: [], error: "Informe o caminho da pasta." });
    expect(addFolder(["C:\\m"], "c:\\M\\").error).toBe("Esta pasta já está na lista.");
    expect(addFolder(["C:\\m"], "D:\\n")).toEqual({ dirs: ["C:\\m", "D:\\n"], error: null });
  });
});

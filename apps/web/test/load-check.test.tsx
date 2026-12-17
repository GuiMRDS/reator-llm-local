// Before an Ollama or LM Studio load at full context (ADR-0017): confirm when it won't fit.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LoadCheck, RuntimeView, Snapshot } from "@reator-llm-local/shared";
import { DashboardView, type DashboardViewProps } from "../src/components/DashboardView.tsx";

afterEach(cleanup);

const GB = 2 ** 30;
const MODEL = "qwen3:30b";

const ollama = (): RuntimeView => ({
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
      id: MODEL,
      sizeBytes: 18 * GB,
      family: "qwen3moe",
      parameterSize: "30.5B",
      quantization: "Q4_K_M",
      kind: "chat",
      loaded: null,
    },
  ],
});

const LMS_MODEL = "qwen/qwen3-30b";
const lmstudio = (): RuntimeView => ({
  ...ollama(),
  id: "lmstudio",
  displayName: "LM Studio",
  externallyStarted: true,
  installPath: "C:/Users/u/.lmstudio/bin/lms.exe",
  models: [{ ...ollama().models[0]!, id: LMS_MODEL }],
});

const snapshot = (): Snapshot => ({
  runtimes: [ollama(), lmstudio()],
  system: { totalRamBytes: 16 * GB, freeRamBytes: 8 * GB },
  updatedAt: "now",
});

const tooBig: LoadCheck = {
  contextLength: 262144,
  needBytes: 42 * GB,
  freeBytes: 14 * GB,
  fits: false,
  suggestedLimit: 32768,
};

function renderDashboard(over: Partial<DashboardViewProps> = {}) {
  const props: DashboardViewProps = {
    snapshot: snapshot(),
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
    loadCheck: vi.fn(async () => tooBig),
    onLimitAndReload: vi.fn(async () => null),
    ...over,
  };
  render(<DashboardView {...props} />);
  return props;
}

const clickLoad = () =>
  fireEvent.click(within(screen.getByLabelText(MODEL)).getByRole("button", { name: /Carregar/ }));
const load = { kind: "load", runtimeId: "ollama", modelId: MODEL };

describe("Ollama: carregar no contexto máximo", () => {
  it("fits (or unknown): loads at once", async () => {
    for (const check of [{ ...tooBig, fits: true, suggestedLimit: null }, null]) {
      const props = renderDashboard({ loadCheck: vi.fn(async () => check) });
      clickLoad();
      await waitFor(() => expect(props.onAction).toHaveBeenCalledWith(load));
      expect(screen.queryByRole("dialog")).toBeNull();
      cleanup();
    }
  });

  it("too big: says why, and loads only when confirmed", async () => {
    const props = renderDashboard();
    clickLoad();
    const dialog = await screen.findByRole("dialog", { name: "Memória insuficiente" });
    expect(dialog.textContent).toMatch(
      /Com 262\.144 tokens de contexto, qwen3:30b deve ocupar cerca de 42 GB; há 14 GB livres/,
    );
    expect(props.onAction).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Carregar assim mesmo" }));
    expect(props.onAction).toHaveBeenCalledWith(load);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("offers the largest limit that fits, restarting Ollama to apply it", async () => {
    const props = renderDashboard();
    clickLoad();
    const dialog = await screen.findByRole("dialog", { name: "Memória insuficiente" });
    expect(dialog.textContent).toMatch(/Reiniciar desliga o Ollama/);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Limitar a 32.768 tokens e reiniciar o Ollama" }),
    );
    await waitFor(() =>
      expect(props.onLimitAndReload).toHaveBeenCalledWith("ollama", 32768, MODEL),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("no limit fits: only 'assim mesmo' or cancel", async () => {
    const props = renderDashboard({
      loadCheck: vi.fn(async () => ({ ...tooBig, suggestedLimit: null })),
    });
    clickLoad();
    const dialog = await screen.findByRole("dialog", { name: "Memória insuficiente" });
    expect(within(dialog).queryByRole("button", { name: /Limitar/ })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancelar" }));
    expect(props.onAction).not.toHaveBeenCalled();
  });
});

describe("LM Studio: carregar no contexto máximo", () => {
  const clickLmsLoad = () =>
    fireEvent.click(
      within(screen.getByLabelText(LMS_MODEL)).getByRole("button", { name: /Carregar/ }),
    );
  const lmsLoad = { kind: "load", runtimeId: "lmstudio", modelId: LMS_MODEL };

  it("asks the Daemon about LM Studio, and loads at once when it fits or is unknown", async () => {
    for (const check of [{ ...tooBig, fits: true, suggestedLimit: null }, null]) {
      const loadCheck = vi.fn(async () => check);
      const props = renderDashboard({ loadCheck });
      clickLmsLoad();
      await waitFor(() => expect(props.onAction).toHaveBeenCalledWith(lmsLoad));
      expect(loadCheck).toHaveBeenCalledWith("lmstudio", LMS_MODEL);
      expect(screen.queryByRole("dialog")).toBeNull();
      cleanup();
    }
  });

  it("too big: the same choice, and the limit goes on the load without restarting", async () => {
    const props = renderDashboard();
    clickLmsLoad();
    const dialog = await screen.findByRole("dialog", { name: "Memória insuficiente" });
    expect(dialog.textContent).toMatch(/Nada é desligado/);
    expect(dialog.textContent).not.toMatch(/Reiniciar/);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Limitar a 32.768 tokens e carregar" }),
    );
    await waitFor(() =>
      expect(props.onLimitAndReload).toHaveBeenCalledWith("lmstudio", 32768, LMS_MODEL),
    );
  });

  it("Carregar assim mesmo loads on LM Studio", async () => {
    const props = renderDashboard();
    clickLmsLoad();
    const dialog = await screen.findByRole("dialog", { name: "Memória insuficiente" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Carregar assim mesmo" }));
    expect(props.onAction).toHaveBeenCalledWith(lmsLoad);
  });
});

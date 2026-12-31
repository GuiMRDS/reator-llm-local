// The next step shown while there is no model: decided by the situation, one at a time.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RuntimeView, SettingsView, Snapshot } from "@reator-llm-local/shared";
import { DashboardView } from "../src/components/DashboardView.tsx";
import { modelToDownload } from "../src/logic/first-step.ts";

const rt = (id: string, displayName: string, over: Partial<RuntimeView> = {}): RuntimeView => ({
  id,
  displayName,
  processPerModel: id === "llamacpp",
  state: "not_installed",
  externallyStarted: false,
  installPath: null,
  error: null,
  pendingAction: null,
  models: [],
  ...over,
});
const three = (
  ollama: Partial<RuntimeView> = {},
  lmstudio: Partial<RuntimeView> = {},
  llamacpp: Partial<RuntimeView> = {},
): Snapshot => ({
  runtimes: [
    rt("ollama", "Ollama", ollama),
    rt("lmstudio", "LM Studio", lmstudio),
    rt("llamacpp", "llama.cpp", llamacpp),
  ],
  system: { totalRamBytes: 16e9, freeRamBytes: 8e9 },
  updatedAt: "now",
});
const settings = {
  llamacpp: { serverPath: null, modelDirs: [] },
  context: { ollama: null, lmstudio: null },
} as unknown as SettingsView;

const ui = (snapshot: Snapshot, onAction = vi.fn()) => (
  <DashboardView
    snapshot={snapshot}
    settings={settings}
    connected
    notices={[]}
    events={[]}
    metrics={[]}
    onAction={onAction}
    onDismissNotice={vi.fn()}
    onClearHistory={vi.fn()}
    servers={[]}
    onRefreshServers={vi.fn()}
    onAddServer={vi.fn(async () => null)}
    onRemoveServer={vi.fn()}
  />
);
const show = (snapshot: Snapshot) => {
  const onAction = vi.fn();
  const view = render(ui(snapshot, onAction));
  return { onAction, update: (s: Snapshot) => view.rerender(ui(s, onAction)) };
};
const step = (name: string) => within(screen.getByRole("region", { name }));

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe("Próximo passo", () => {
  it("nothing installed: the official sites, never an install button", () => {
    show(three());
    const s = step("Instale um runtime para começar");
    const links = s.getAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual([
      "https://ollama.com/download",
      "https://lmstudio.ai/download",
      "https://github.com/ggml-org/llama.cpp",
    ]);
    expect(links.every((l) => l.getAttribute("target") === "_blank")).toBe(true);
    expect(s.queryByRole("button")).toBeNull();
    // Each absent card has its own link too.
    const card = screen.getByRole("article", { name: "LM Studio" });
    expect(within(card).getByRole("link").getAttribute("href")).toBe(
      "https://lmstudio.ai/download",
    );
  });

  it("Ollama off: one button, that starts it", () => {
    const { onAction } = show(three({ state: "stopped" }));
    fireEvent.click(
      step("Ligue o Ollama para baixar um modelo").getByRole("button", {
        name: "Ligar o Ollama",
      }),
    );
    expect(onAction).toHaveBeenCalledExactlyOnceWith({ kind: "start", runtimeId: "ollama" });
  });

  it("Ollama starting: says the first time takes a while", () => {
    show(three({ state: "starting", pendingAction: { kind: "start" } }));
    const s = step("Ligue o Ollama para baixar um modelo");
    expect(s.getByRole<HTMLButtonElement>("button", { name: "Ligando…" }).disabled).toBe(true);
    expect(s.getByRole("status").textContent).toContain("cerca de um minuto");
  });

  it("Ollama on: downloads the suggestion only after a click, with its size", () => {
    const { onAction } = show(three({ state: "running" }));
    const s = step("Baixe seu primeiro modelo");
    expect(s.getByRole("status").textContent).toBe("Cerca de 1,3 GB para baixar.");
    expect(onAction).not.toHaveBeenCalled();
    fireEvent.click(s.getByRole("button", { name: "Baixar" }));
    expect(onAction).toHaveBeenCalledExactlyOnceWith({
      kind: "pull",
      runtimeId: "ollama",
      modelId: "qwen3:1.7b",
    });
  });

  it("another model: says the size isn't known yet, and refuses what isn't a name", () => {
    const { onAction } = show(three({ state: "running" }));
    const s = step("Baixe seu primeiro modelo");
    const input = s.getByRole("textbox", { name: "Nome do modelo" });
    const button = s.getByRole<HTMLButtonElement>("button", { name: "Baixar" });
    fireEvent.change(input, { target: { value: "qwen3 8b; rm" } });
    expect(button.disabled).toBe(true);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    fireEvent.change(input, { target: { value: " gemma3:4b " } });
    expect(s.getByRole("status").textContent).toContain("O tamanho aparece quando");
    fireEvent.click(button);
    expect(onAction).toHaveBeenCalledExactlyOnceWith({
      kind: "pull",
      runtimeId: "ollama",
      modelId: "gemma3:4b",
    });
  });

  it("downloading: progress and Cancelar; cancelled, the typed name is still there", () => {
    const { onAction, update } = show(three({ state: "running" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Nome do modelo" }), {
      target: { value: "gemma3:4b" },
    });
    update(
      three({
        state: "running",
        pendingAction: {
          kind: "pull",
          modelId: "gemma3:4b",
          progress: { completed: 1024 ** 3, total: 2 * 1024 ** 3, status: "pulling" },
        },
      }),
    );
    const s = step("Baixando gemma3:4b");
    expect(s.getByRole("status").textContent).toContain("50%");
    fireEvent.click(s.getByRole("button", { name: "Cancelar" }));
    expect(onAction).toHaveBeenCalledExactlyOnceWith({ kind: "cancel", runtimeId: "ollama" });
    update(three({ state: "running" }));
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Nome do modelo" });
    expect(input.value).toBe("gemma3:4b");
  });

  it("only LM Studio and llama.cpp: where their models come from", () => {
    show(three({}, { state: "stopped" }, { state: "stopped" }));
    const s = step("Falta um modelo");
    expect(s.getByText(/^LM Studio:/)).toBeTruthy();
    fireEvent.click(s.getByRole("button", { name: "Escolher a pasta" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("any model anywhere: the list as always, and an empty filter says it is the filter", () => {
    show(
      three(
        {},
        {
          state: "stopped",
          models: [
            {
              id: "m",
              sizeBytes: 1,
              family: null,
              parameterSize: null,
              quantization: null,
              kind: "chat",
              loaded: null,
            },
          ],
        },
      ),
    );
    expect(screen.queryByText("Próximo passo")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Embedding" }));
    expect(screen.getByText("Nenhum modelo neste filtro.")).toBeTruthy();
  });
});

it("accepts the names Ollama accepts", () => {
  expect(modelToDownload(" hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M ")).toBe(
    "hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M",
  );
  expect(modelToDownload("")).toBeNull();
  expect(modelToDownload("../x")).toBeNull();
});

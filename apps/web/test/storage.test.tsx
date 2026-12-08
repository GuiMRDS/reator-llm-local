import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ActivityEvent,
  RuntimeView,
  Snapshot,
  StorageView as Storage,
} from "@reator-llm-local/shared";
import { HistoryView } from "../src/components/HistoryView.tsx";
import { StorageView } from "../src/components/StorageView.tsx";
import {
  commandWithRepo,
  driveShares,
  driveWarning,
  recoverOption,
  pullsNow,
} from "../src/logic/storage.ts";

afterEach(cleanup);

const runtime = (over: Partial<RuntimeView>): RuntimeView => ({
  id: "ollama",
  displayName: "Ollama",
  processPerModel: false,
  state: "running",
  externallyStarted: false,
  installPath: null,
  error: null,
  pendingAction: null,
  models: [],
  ...over,
});
const snap = (...runtimes: RuntimeView[]): Snapshot => ({
  runtimes,
  system: { totalRamBytes: 1, freeRamBytes: 1 },
  updatedAt: "now",
});

const storage: Storage = {
  drives: [
    { root: "C:\\", totalBytes: 250e9, freeBytes: 13e9, modelsBytes: 5.5e9, low: true },
    { root: "D:\\", totalBytes: 1024e9, freeBytes: 813e9, modelsBytes: 24e9, low: false },
  ],
  models: [
    {
      runtimeId: "llamacpp",
      modelId: "gguf/Qwen3-8B-Q4_K_M.gguf",
      sizeBytes: 5e9,
      freedBytes: 5e9,
      drive: "D:\\",
      reinstall: {
        command: `hf download unsloth/Qwen3-8B-GGUF Qwen3-8B-Q4_K_M.gguf --local-dir D:\\Modelos\\gguf`,
        repo: "unsloth/Qwen3-8B-GGUF",
        guessed: true,
      },
      blocked: null,
    },
    {
      runtimeId: "ollama",
      modelId: "qwen3:8b",
      sizeBytes: 5.2e9,
      freedBytes: 5.2e9,
      drive: "C:\\",
      reinstall: { command: "ollama pull qwen3:8b", repo: null, guessed: false },
      blocked: "Descarregue antes de apagar.",
    },
  ],
  removed: [
    {
      id: 7,
      runtimeId: "ollama",
      modelId: "nomic-embed-text:latest",
      sizeBytes: 274e6,
      removedAt: "2026-12-07T18:43:00",
      how: "reator",
      reinstall: { command: "ollama pull nomic-embed-text:latest", repo: null, guessed: false },
      recovery: "pull",
    },
    {
      id: 8,
      runtimeId: "llamacpp",
      modelId: "gguf/Qwen3-30B-A3B-Q4_K_M.gguf",
      sizeBytes: 18.5e9,
      removedAt: "2026-12-07T19:47:00",
      how: "reator",
      reinstall: {
        command: "hf download unsloth/Qwen3-30B-A3B-GGUF Qwen3-30B-A3B-Q4_K_M.gguf",
        repo: "unsloth/Qwen3-30B-A3B-GGUF",
        guessed: false,
      },
      recovery: "recycle",
    },
  ],
  pullable: ["ollama"],
  recoverable: ["ollama", "llamacpp"],
};

describe("Armazenamento (logic)", () => {
  it("splits a drive's bar and warns when it runs low", () => {
    const s = driveShares(storage.drives[0]!);
    expect(s.models).toBeCloseTo(0.022);
    expect(s.free).toBeCloseTo(0.052);
    expect(s.models + s.other + s.free).toBeCloseTo(1);
    expect(driveWarning(storage.drives[0]!)).toBe("Pouco espaço no disco C: 12 GB livres (5%).");
    expect(driveWarning(storage.drives[1]!)).toBeNull();
  });

  it("puts the repository the user typed into the command", () => {
    expect(commandWithRepo(storage.models[0]!, "bartowski/Qwen_Qwen3-8B-GGUF")).toBe(
      "hf download bartowski/Qwen_Qwen3-8B-GGUF Qwen3-8B-Q4_K_M.gguf --local-dir D:\\Modelos\\gguf",
    );
  });

  it("downloading again needs Ollama on and free; progress reads as a share", () => {
    const e = storage.removed[0]!;
    expect(recoverOption(e, snap(runtime({ state: "stopped" })))).toMatchObject({
      label: "Baixar de novo",
      ok: false,
      hint: "Ligue o Ollama para baixar.",
    });
    expect(recoverOption(e, snap(runtime({})))).toMatchObject({ ok: true, hint: null });
    // A GGUF in the Recycle Bin comes back with the Runtime off; a download names its size.
    const gguf = storage.removed[1]!;
    expect(recoverOption(gguf, null)).toEqual({
      label: "Restaurar da Lixeira",
      ok: true,
      hint: null,
      action: { kind: "recover", runtimeId: "llamacpp", modelId: gguf.modelId },
    });
    expect(recoverOption({ ...gguf, recovery: "download" }, null)).toMatchObject({
      label: "Baixar do Hugging Face (17 GB)",
      action: { repo: "unsloth/Qwen3-30B-A3B-GGUF" },
    });
    expect(recoverOption({ ...gguf, recovery: "command" }, null)).toMatchObject({
      label: null,
      action: null,
    });
    const pulling = runtime({
      pendingAction: {
        kind: "pull",
        modelId: "qwen3:8b",
        progress: { status: "pulling", completed: 2.1e9, total: 5e9 },
      },
    });
    expect(pullsNow(snap(pulling))).toEqual([
      {
        runtimeId: "ollama",
        modelId: "qwen3:8b",
        fraction: 0.42,
        text: "Baixando · 42% (2,0 GB de 4,7 GB)",
      },
    ]);
  });
});

describe("Armazenamento (screen)", () => {
  it("deletes only after confirming, with the repository the user corrected", () => {
    const onAction = vi.fn();
    render(
      <StorageView
        storage={storage}
        snapshot={snap(runtime({}), runtime({ id: "llamacpp", displayName: "llama.cpp" }))}
        onAction={onAction}
        onRefresh={vi.fn()}
        onForget={vi.fn()}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain("Pouco espaço no disco C:");
    // A loaded model can't be deleted.
    expect(screen.getByRole("button", { name: "Apagar qwen3:8b" }).hasAttribute("disabled")).toBe(
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Apagar gguf/Qwen3-8B-Q4_K_M.gguf" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Lixeira do Windows");
    expect(dialog.textContent).toContain("Palpite a partir do arquivo");
    const repo = within(dialog).getByRole("textbox", { name: /Repositório/ });
    fireEvent.change(repo, { target: { value: "not a repo" } });
    const confirm = within(dialog).getByRole("button", { name: /Mover para a Lixeira/ });
    expect(confirm.hasAttribute("disabled")).toBe(true);
    fireEvent.change(repo, { target: { value: "bartowski/Qwen_Qwen3-8B-GGUF" } });
    expect(dialog.textContent).toContain("hf download bartowski/Qwen_Qwen3-8B-GGUF");
    expect(onAction).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    expect(onAction).toHaveBeenCalledWith({
      kind: "delete",
      runtimeId: "llamacpp",
      modelId: "gguf/Qwen3-8B-Q4_K_M.gguf",
      repo: "bartowski/Qwen_Qwen3-8B-GGUF",
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Removidos: copy the command, download again with Ollama on, forget", () => {
    const onAction = vi.fn();
    const onForget = vi.fn();
    render(
      <StorageView
        storage={storage}
        snapshot={snap(runtime({}))}
        onAction={onAction}
        onRefresh={vi.fn()}
        onForget={onForget}
      />,
    );
    const list = screen.getByRole("list", { name: "Removidos" });
    expect(list.textContent).toContain("Apagado pelo Reator");
    expect(
      within(list).getByRole("button", { name: /Copiar Comando: ollama pull nomic-embed-text/ }),
    ).toBeTruthy();
    fireEvent.click(
      within(list).getByRole("button", { name: "Baixar de novo: nomic-embed-text:latest" }),
    );
    expect(onAction).toHaveBeenCalledWith({
      kind: "recover",
      runtimeId: "ollama",
      modelId: "nomic-embed-text:latest",
    });
    fireEvent.click(within(list).getByRole("button", { name: /^Restaurar da Lixeira/ }));
    expect(onAction).toHaveBeenLastCalledWith({
      kind: "recover",
      runtimeId: "llamacpp",
      modelId: "gguf/Qwen3-30B-A3B-Q4_K_M.gguf",
    });
    fireEvent.click(within(list).getByRole("button", { name: "Esquecer nomic-embed-text:latest" }));
    expect(onForget).toHaveBeenCalledWith(7);
  });

  it("a download in progress shows its share and can be cancelled", () => {
    const onAction = vi.fn();
    render(
      <StorageView
        storage={storage}
        snapshot={snap(
          runtime({
            pendingAction: {
              kind: "pull",
              modelId: "nomic-embed-text:latest",
              progress: { status: "pulling", completed: 1, total: 4 },
            },
          }),
        )}
        onAction={onAction}
        onRefresh={vi.fn()}
        onForget={vi.fn()}
      />,
    );
    expect(screen.getByText(/Baixando · 25%/)).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Baixar de novo: nomic-embed-text:latest" })
        .hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(onAction).toHaveBeenCalledWith({ kind: "cancel", runtimeId: "ollama" });
  });
});

describe("Histórico: Recuperar (ADR-0016)", () => {
  it("the newest deletion of a model in Removidos offers its way back", () => {
    const onAction = vi.fn();
    const ev = (id: number, kind: ActivityEvent["kind"], modelId: string) => ({
      id,
      at: `2026-12-07T19:4${id}:00.000Z`,
      kind,
      runtimeId: "llamacpp",
      modelId,
      text: `${modelId} ${kind === "deleted" ? "apagado do disco" : "carregado"}`,
    });
    render(
      <HistoryView
        events={[
          ev(3, "deleted", "gguf/Qwen3-30B-A3B-Q4_K_M.gguf"),
          ev(2, "loaded", "gguf/Qwen3-30B-A3B-Q4_K_M.gguf"),
          ev(1, "deleted", "gguf/Qwen3-30B-A3B-Q4_K_M.gguf"),
          ev(0, "deleted", "gguf/other.gguf"),
        ]}
        snapshot={snap(runtime({ id: "llamacpp", displayName: "llama.cpp" }))}
        onClear={vi.fn()}
        removed={storage.removed}
        onAction={onAction}
      />,
    );
    const buttons = screen.getAllByRole("button", { name: /^Restaurar da Lixeira/ });
    expect(buttons).toHaveLength(1); // once per model; "other" is no longer in Removidos
    fireEvent.click(buttons[0]!);
    expect(onAction).toHaveBeenCalledWith({
      kind: "recover",
      runtimeId: "llamacpp",
      modelId: "gguf/Qwen3-30B-A3B-Q4_K_M.gguf",
    });
  });
});

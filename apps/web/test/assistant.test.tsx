// Assistente de memória on screen (ADR-0015): profiles as a radio group, the command, the
// confirmation, nothing-fits, Carregar with the chosen profile, Testar agora.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AssistantProfile,
  AssistantView,
  RuntimeView,
  Snapshot,
} from "@reator-llm-local/shared";
import { DashboardView, type DashboardViewProps } from "../src/components/DashboardView.tsx";
import {
  budgetLine,
  contextChoices,
  estimateLine,
  machineLine,
  measuredLine,
  memoryLine,
} from "../src/logic/assistant.ts";
import { loadRiskText } from "../src/logic/context.ts";

afterEach(cleanup);

const GB = 1024 ** 3;
const MODEL = "gguf/Qwen3-30B-A3B-Q4_K_M.gguf";

const runtime = (loaded = false): RuntimeView => ({
  id: "llamacpp",
  displayName: "llama.cpp",
  processPerModel: true,
  state: loaded ? "running" : "stopped",
  externallyStarted: false,
  installPath: "C:\\llama\\llama-server.exe",
  error: null,
  pendingAction: null,
  models: [
    {
      id: MODEL,
      sizeBytes: 18.5e9,
      family: "qwen3moe",
      parameterSize: "30.5B",
      quantization: "Q4_K_M",
      kind: "chat",
      loaded: loaded
        ? { totalBytes: null, vramBytes: null, ramBytes: null, expiresAt: null }
        : null,
    },
  ],
});

const snapshot = (loaded = false): Snapshot => ({
  runtimes: [runtime(loaded)],
  system: { totalRamBytes: 16e9, freeRamBytes: 8e9 },
  updatedAt: "now",
});

const profile = (over: Partial<AssistantProfile> = {}): AssistantProfile => ({
  kind: "experts_ram",
  title: "Experts na RAM",
  placement: "Atenção e partes densas na GPU; experts de 40 de 48 camadas na RAM.",
  profile: { gpuLayers: "all", cpuMoeLayers: 40, contextSize: 8192, kvCache: "f16" },
  vramBytes: 6 * GB,
  ramBytes: 4 * GB,
  diskBytes: 0,
  tokensPerSecond: 22.4,
  speed: "alta",
  calibrated: false,
  warnings: [],
  needsConfirm: false,
  command: '& "C:\\llama\\llama-server.exe" -m D:\\m.gguf --n-cpu-moe 40',
  measured: null,
  ...over,
});

const view = (over: Partial<AssistantView> = {}): AssistantView => ({
  modelId: MODEL,
  model: {
    name: "Qwen3-30B-A3B",
    architecture: "qwen3moe",
    parameters: 30.5e9,
    layers: 48,
    contextLength: 40960,
    quantization: "Q4_K_M",
    moe: { experts: 128, activeExperts: 8 },
    totalBytes: 18.5 * GB,
    expertBytes: 17.5 * GB,
    kvBytes: 0.75 * GB,
  },
  machine: {
    gpuName: "AMD Radeon RX 7600",
    vramFreeBytes: 7.5 * GB,
    vramTotalBytes: 8 * GB,
    ramFreeBytes: 10 * GB,
    ramTotalBytes: 16 * GB,
    disk: "nvme",
    vramBudgetBytes: 6.6 * GB,
    ramBudgetBytes: 8 * GB,
  },
  contextSize: 8192,
  kvCache: "f16",
  profiles: [
    profile(),
    profile({
      kind: "experts_disk",
      title: "Experts no disco",
      placement: "Atenção na GPU; experts lidos do disco quando a RAM não basta.",
      profile: { gpuLayers: "all", cpuMoeLayers: 48, contextSize: 8192, kvCache: "f16" },
      ramBytes: 8 * GB,
      diskBytes: 9 * GB,
      tokensPerSecond: 1.6,
      speed: "baixa",
      warnings: ["Muito lento: pode levar segundos por palavra."],
      needsConfirm: true,
      command: '& "C:\\llama\\llama-server.exe" -m D:\\m.gguf --n-cpu-moe 48',
    }),
  ],
  verdict: null,
  lastWorking: null,
  lastChosen: null,
  largestFit: null,
  ...over,
});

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
    assistant: vi.fn(async () => view()),
    onLoadProfile: vi.fn(async () => null),
    ...over,
  };
  const { rerender } = render(<DashboardView {...props} />);
  return Object.assign(props, {
    rerender: (more: Partial<DashboardViewProps>) =>
      rerender(<DashboardView {...props} {...more} />),
  });
}

async function openAssistant() {
  fireEvent.click(screen.getByRole("button", { name: `Assistente de memória: ${MODEL}` }));
  const dialog = await screen.findByRole("dialog", { name: "Assistente de memória" });
  await within(dialog).findAllByRole("radio");
  return dialog;
}

describe("Assistente de memória: screen", () => {
  it("lists the profiles fastest first, with memory, speed, warnings and the command", async () => {
    const props = renderDashboard();
    const dialog = await openAssistant();
    // No context asked: the model's own maximum (ADR-0017).
    expect(props.assistant).toHaveBeenCalledWith({ modelId: MODEL, kvCache: "f16" });
    const radios = within(dialog).getAllByRole("radio");
    expect(radios).toHaveLength(2);
    expect((radios[0] as HTMLInputElement).checked).toBe(true);
    expect(within(dialog).getByText("Velocidade alta")).toBeTruthy();
    expect(within(dialog).getByText("Muito lento: pode levar segundos por palavra.")).toBeTruthy();
    expect(
      within(dialog).getByRole("button", {
        name: /Copiar Comando do llama-server: .*--n-cpu-moe 40/,
      }),
    ).toBeTruthy();
  });

  it("loads with the chosen profile", async () => {
    const props = renderDashboard();
    const dialog = await openAssistant();
    fireEvent.click(within(dialog).getByRole("button", { name: "Carregar com este perfil" }));
    await waitFor(() =>
      expect(props.onLoadProfile).toHaveBeenCalledWith(
        "llamacpp",
        MODEL,
        view().profiles[0]!.profile,
      ),
    );
  });

  it("a heavy profile waits for the confirmation of the RAM it takes", async () => {
    const props = renderDashboard();
    const dialog = await openAssistant();
    fireEvent.click(within(dialog).getAllByRole("radio")[1]!);
    const load = within(dialog).getByRole<HTMLButtonElement>("button", {
      name: "Carregar com este perfil",
    });
    expect(load.disabled).toBe(true);
    expect(within(dialog).getByRole("button", { name: /--n-cpu-moe 48/ })).toBeTruthy();
    fireEvent.click(
      within(dialog).getByRole("checkbox", {
        name: /Entendo que este perfil vai usar 8,0 GB de RAM/,
      }),
    );
    expect(load.disabled).toBe(false);
    fireEvent.click(load);
    await waitFor(() =>
      expect(props.onLoadProfile).toHaveBeenCalledWith(
        "llamacpp",
        MODEL,
        view().profiles[1]!.profile,
      ),
    );
  });

  it("nothing fits: says why and offers nothing to load", async () => {
    renderDashboard({
      assistant: vi.fn(async () =>
        view({ profiles: [], verdict: "Não cabe nesta máquina: o modelo precisa de 19 GB." }),
      ),
    });
    fireEvent.click(screen.getByRole("button", { name: `Assistente de memória: ${MODEL}` }));
    const dialog = await screen.findByRole("dialog", { name: "Assistente de memória" });
    expect(await within(dialog).findByText(/^Não cabe nesta máquina/)).toBeTruthy();
    expect(within(dialog).queryAllByRole("radio")).toHaveLength(0);
    expect(
      within(dialog).getByRole<HTMLButtonElement>("button", { name: "Carregar com este perfil" })
        .disabled,
    ).toBe(true);
  });

  it("asks again when the context or the cache change", async () => {
    const props = renderDashboard();
    const dialog = await openAssistant();
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Contexto" }), {
      target: { value: "16384" },
    });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Cache KV menor/ }));
    await waitFor(() =>
      expect(props.assistant).toHaveBeenLastCalledWith({
        modelId: MODEL,
        contextSize: 16384,
        kvCache: "q8_0",
      }),
    );
  });

  it("loaded: Testar agora opens the Teste de modelo of the model", async () => {
    const toggle = vi.fn();
    const { rerender, modelTest } = renderDashboard({
      modelTest: {
        target: null,
        state: null,
        toggle,
        close: vi.fn(),
        run: vi.fn(),
        cancel: vi.fn(),
      } as unknown as DashboardViewProps["modelTest"],
    });
    const dialog = await openAssistant();
    // The model reaches memory while the Assistente is open (the row's icon goes away).
    rerender({ snapshot: snapshot(true), modelTest });
    fireEvent.click(within(dialog).getByRole("button", { name: "Testar agora" }));
    expect(toggle).toHaveBeenCalledWith({
      kind: "runtime",
      runtimeId: "llamacpp",
      modelId: MODEL,
      embedding: false,
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("plain Carregar: the user's last choice, or the full context when it fits on the GPU; else the Assistente", async () => {
    const loadsDirectly = async (v: AssistantView) => {
      const props = renderDashboard({ assistant: vi.fn(async () => v) });
      fireEvent.click(screen.getByRole("button", { name: "Carregar" }));
      await waitFor(() =>
        expect(props.onAction).toHaveBeenCalledWith({
          kind: "load",
          runtimeId: "llamacpp",
          modelId: MODEL,
        }),
      );
      cleanup();
    };
    await loadsDirectly(view({ lastChosen: view().profiles[0]!.profile }));
    await loadsDirectly(view({ profiles: [profile({ kind: "gpu", title: "Tudo na GPU" })] }));
    // Only an old default (8k) that worked: not the user's choice, the Assistente opens.
    renderDashboard({
      assistant: vi.fn(async () => view({ lastWorking: view().profiles[0]!.profile })),
    });
    fireEvent.click(screen.getByRole("button", { name: "Carregar" }));
    expect(await screen.findByRole("dialog", { name: "Assistente de memória" })).toBeTruthy();
  });

  it("the maximum doesn't fit: says why and offers the largest context that does", async () => {
    const props = renderDashboard({
      assistant: vi.fn(async (q: { contextSize?: number }) =>
        q.contextSize === undefined
          ? view({
              contextSize: 40960,
              largestFit: 22528,
              profiles: [],
              verdict: "Não cabe nesta máquina.",
            })
          : view({ contextSize: q.contextSize }),
      ),
    });
    fireEvent.click(screen.getByRole("button", { name: `Assistente de memória: ${MODEL}` }));
    const dialog = await screen.findByRole("dialog", { name: "Assistente de memória" });
    await within(dialog).findByRole("status");
    // Nothing fits at the maximum: one explanation, not the generic "não cabe" too.
    expect(within(dialog).getAllByRole("status")).toHaveLength(1);
    expect(within(dialog).getByRole("status").textContent).toMatch(
      /Com 40\.960 tokens de contexto o modelo não cabe inteiro na GPU.*O maior contexto que cabe é 22\.528 tokens/,
    );
    const ctx = within(dialog).getByRole<HTMLSelectElement>("combobox", { name: "Contexto" });
    expect(ctx.value).toBe("40960");
    expect([...ctx.options].map((o) => o.textContent)).toContain(
      "Maior que cabe na GPU (22.528 tokens)",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Usar 22.528 tokens" }));
    await waitFor(() =>
      expect(props.assistant).toHaveBeenLastCalledWith({
        modelId: MODEL,
        contextSize: 22528,
        kvCache: "f16",
      }),
    );
  });

  it("opens on the user's own last choice", async () => {
    const chosen = { ...view().profiles[0]!.profile, contextSize: 16384, kvCache: "q8_0" as const };
    const props = renderDashboard({
      assistant: vi.fn(async () => view({ lastChosen: chosen })),
    });
    await openAssistant();
    await waitFor(() =>
      expect(props.assistant).toHaveBeenLastCalledWith({
        modelId: MODEL,
        contextSize: 16384,
        kvCache: "q8_0",
      }),
    );
  });
});

describe("Assistente de memória: words", () => {
  it("unified memory is one figure, never VRAM + RAM (ADR-0020)", () => {
    const p = profile({ vramBytes: 0, ramBytes: 5.6 * GB });
    expect(memoryLine(p, true)).toBe("Memória unificada 5,6 GB");
    const v = view();
    const mac = { ...v, machine: { ...v.machine, vramTotalBytes: 11 * GB, unified: true } };
    expect(machineLine(mac)).toBe(
      "Memória unificada livre 10 GB de 16 GB · a GPU usa até 11 GB · disco SSD NVMe",
    );
    expect(budgetLine(mac)).toContain("a CPU e a GPU dividem a mesma memória");
    const check = {
      contextLength: 8192,
      needBytes: 9 * GB,
      freeBytes: 8 * GB,
      fits: false,
      suggestedLimit: null,
    };
    expect(loadRiskText({ ...check, unified: true }, "m")).toContain("(memória unificada, já");
    expect(loadRiskText(check, "m")).toContain("(VRAM + RAM, já");
  });

  it("formats memory, estimate and what was measured in pt-BR", () => {
    const p = view().profiles[1]!;
    expect(memoryLine(p)).toBe("VRAM 6,0 GB · RAM 8,0 GB · 9,0 GB lidos do disco");
    expect(estimateLine(p)).toBe("≈ 1,6 tok/s estimados");
    expect(estimateLine({ ...p, tokensPerSecond: 47.4, calibrated: true })).toBe(
      "≈ 47 tok/s estimados (ajustados pelos seus testes)",
    );
    expect(measuredLine(p)).toBeNull();
    expect(
      measuredLine({
        ...p,
        measured: { outcome: "ok", tokensPerSecond: 47.42, error: null, at: "x" },
      }),
    ).toBe("Medido aqui: 47,4 tok/s");
    expect(
      measuredLine({
        ...p,
        measured: { outcome: "failed", tokensPerSecond: null, error: "Sem memória", at: "x" },
      }),
    ).toBe("Falhou aqui: Sem memória");
  });

  it("offers the model's maximum first, the largest that fits, then the smaller fixed ones", () => {
    expect(contextChoices(16384).map((c) => c.label)).toEqual([
      "Máximo do modelo (16.384 tokens)",
      "8.192 tokens",
      "4.096 tokens",
    ]);
    expect(contextChoices(40960, 22528).map((c) => c.value)).toEqual([
      40960, 32768, 22528, 16384, 8192, 4096,
    ]);
    expect(contextChoices(40960, 8192).map((c) => c.value)).toEqual([
      40960, 32768, 16384, 8192, 4096,
    ]);
    expect(contextChoices(null)).toHaveLength(4);
  });
});

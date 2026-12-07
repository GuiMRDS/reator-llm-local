// Teste de modelo in the web UI (ADR-0010): pure rules, the hook that runs the stream, and
// the card driven like a user would (roles and accessible names only).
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
import {
  ModelTestSummary,
  type ActivityEvent,
  type LocalServer,
  type ModelTestEvent,
  type ModelTestResult,
  type RuntimeView,
  type Snapshot,
} from "@reator-llm-local/shared";
import { DaemonError, type DaemonClient } from "../src/api/daemon-client.ts";
import { DashboardView, type DashboardViewProps } from "../src/components/DashboardView.tsx";
import { HistoryView } from "../src/components/HistoryView.tsx";
import { ServersView } from "../src/components/ServersView.tsx";
import { useDashboard } from "../src/hooks/useDashboard.ts";
import type { ModelTest } from "../src/hooks/useModelTest.ts";
import { eventDetails, modelUsage } from "../src/logic/history.ts";
import {
  applyTestEvent,
  fmtMs,
  idleTest,
  resultHeadline,
  resultMetrics,
  runningTest,
  type TestState,
} from "../src/logic/model-test.ts";
import { modelControls } from "../src/logic/present.ts";

afterEach(cleanup);

const result = (over: Partial<ModelTestResult> = {}): ModelTestResult => ({
  testKind: "chat",
  outcome: "ok",
  reason: null,
  firstTokenMs: 310,
  tokensPerSecond: 42.46,
  tokens: 2,
  totalMs: 1840,
  estimated: false,
  dimensions: null,
  reasoningOnly: false,
  mayLoad: false,
  ...over,
});

const runtime = (over: Partial<RuntimeView> = {}): RuntimeView => ({
  id: "ollama",
  displayName: "Ollama",
  processPerModel: false,
  state: "running",
  externallyStarted: false,
  installPath: null,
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
      loaded: { totalBytes: 6e9, vramBytes: 5e9, ramBytes: 1e9, expiresAt: null },
    },
    {
      id: "nomic-embed-text:latest",
      sizeBytes: 2.7e8,
      family: "nomic-bert",
      parameterSize: "137M",
      quantization: "F16",
      kind: "embedding",
      loaded: { totalBytes: 6e8, vramBytes: 6e8, ramBytes: 0, expiresAt: null },
    },
    {
      id: "llama3.2:3b",
      sizeBytes: 2e9,
      family: "llama",
      parameterSize: "3.2B",
      quantization: "Q4_K_M",
      kind: "chat",
      loaded: null,
    },
  ],
  ...over,
});

const snapshot = (r: RuntimeView): Snapshot => ({
  runtimes: [r],
  system: { totalRamBytes: 16e9, freeRamBytes: 8e9 },
  updatedAt: "now",
});

describe("rules", () => {
  it("Testar only on a loaded model with the Runtime free; says why otherwise", () => {
    const r = runtime();
    expect(modelControls(r, r.models[0]!)).toMatchObject({ canTest: true, testHint: null });
    expect(modelControls(r, r.models[2]!)).toMatchObject({
      canTest: false,
      testHint: "Carregue o modelo para testar.",
    });
    const testing = runtime({ pendingAction: { kind: "test", modelId: "qwen3:8b" } });
    expect(modelControls(testing, testing.models[0]!)).toMatchObject({
      canTest: false,
      canUnload: false,
      pending: "testing",
    });
  });

  it("applies stream lines: tokens add up, reasoning is flagged, the result ends it", () => {
    let s: TestState = runningTest;
    s = applyTestEvent(s, { type: "reasoning" });
    s = applyTestEvent(s, { type: "token", text: "O" });
    s = applyTestEvent(s, { type: "token", text: "K" });
    expect(s).toMatchObject({ phase: "running", answer: "OK", reasoning: true });
    s = applyTestEvent(s, { type: "result", result: result() });
    expect(s.phase).toBe("done");
  });

  it("numbers in pt-BR, ≈ when estimated", () => {
    expect(fmtMs(310)).toBe("310 ms");
    expect(fmtMs(1840)).toBe("1,8 s");
    expect(fmtMs(12_400)).toBe("12 s");
    expect(resultMetrics(result())).toEqual([
      { label: "1º token", value: "310 ms" },
      { label: "Velocidade", value: "42,5 tokens/s" },
      { label: "Tokens gerados", value: "2" },
      { label: "Tempo total", value: "1,8 s" },
    ]);
    expect(resultMetrics(result({ estimated: true }))[1]!.value).toBe("≈ 42,5 tokens/s");
    expect(
      resultMetrics(result({ testKind: "embedding", dimensions: 768, firstTokenMs: null })),
    ).toEqual([
      { label: "Dimensões", value: "768" },
      { label: "Tempo total", value: "1,8 s" },
    ]);
    expect(resultHeadline(result({ outcome: "failed", reason: "O servidor não respondeu." }))).toBe(
      "O servidor não respondeu.",
    );
  });

  it("Histórico: details of a tested event and the last speed per model", () => {
    const tested = (id: number, at: string, test: Partial<ModelTestResult>): ActivityEvent => {
      const summary = ModelTestSummary.parse(result(test));
      return {
        id,
        at,
        kind: "tested",
        runtimeId: "ollama",
        modelId: "qwen3:8b",
        text: "qwen3:8b testado",
        test: summary,
      };
    };
    expect(eventDetails(tested(1, "x", {}))).toEqual([
      "1º token em 310 ms",
      "2 tokens",
      "total 1,8 s",
    ]);
    expect(eventDetails(tested(1, "x", { outcome: "failed", reason: "Sem memória." }))).toEqual([
      "Sem memória.",
    ]);
    // Newest first: the failed test after the good one doesn't erase the last speed.
    const events = [
      tested(3, "2026-12-03T10:05:00Z", { outcome: "failed", tokensPerSecond: null }),
      tested(2, "2026-12-03T10:04:00Z", { tokensPerSecond: 50 }),
      tested(1, "2026-12-03T10:00:00Z", { tokensPerSecond: 10 }),
    ];
    const [row] = modelUsage(events, [runtime()], Date.parse("2026-12-03T10:10:00Z"));
    expect(row).toMatchObject({ modelId: "qwen3:8b", lastSpeed: "50,0 tokens/s", loads: 0 });
  });
});

/** A client whose test streams are scripted (or held open until the signal aborts). */
function fakeClient(script: () => AsyncIterable<ModelTestEvent>) {
  const calls: unknown[][] = [];
  const performed: unknown[] = [];
  const client: DaemonClient = {
    connect: () => () => {},
    async perform(a) {
      performed.push(a);
    },
    async clearActivity() {},
    async storage() {
      return { drives: [], models: [], removed: [], pullable: [] };
    },
    async forgetRemoved() {},
    async clearUsage() {},
    async refreshServers() {},
    async addServer() {},
    async removeServer() {},
    async saveSettings() {},
    testModel(...args) {
      calls.push(["model", ...args]);
      return script();
    },
    testServer(...args) {
      calls.push(["server", ...args]);
      return script();
    },
  };
  return { client, calls, performed };
}

const tick = () => act(() => new Promise((r) => setTimeout(r, 0)));

describe("useModelTest (through useDashboard)", () => {
  it("runs the stream into the open card's state", async () => {
    const f = fakeClient(async function* () {
      yield { type: "token", text: "OK" };
      yield { type: "result", result: result() };
    });
    const { result: h } = renderHook(() => useDashboard(f.client));
    act(() =>
      h.current.modelTest.toggle({
        kind: "runtime",
        runtimeId: "ollama",
        modelId: "qwen3:8b",
        embedding: false,
      }),
    );
    act(() => h.current.modelTest.run("Diga OK"));
    await tick();
    expect(h.current.modelTest.state).toMatchObject({ phase: "done", answer: "OK" });
    expect(f.calls[0]!.slice(0, 4)).toEqual(["model", "ollama", "qwen3:8b", "Diga OK"]);
  });

  it("a refusal from the Daemon becomes ❌ with its message", async () => {
    const f = fakeClient(async function* () {
      yield* [];
      throw new DaemonError("not_allowed", "Carregue o modelo para testar.");
    });
    const { result: h } = renderHook(() => useDashboard(f.client));
    act(() =>
      h.current.modelTest.toggle({
        kind: "runtime",
        runtimeId: "ollama",
        modelId: "x",
        embedding: false,
      }),
    );
    act(() => h.current.modelTest.run("oi"));
    await tick();
    expect(h.current.modelTest.state.result).toMatchObject({
      outcome: "failed",
      reason: "Carregue o modelo para testar.",
    });
  });

  it("Cancelar aborts the request and sends the cancel Ação; the result says cancelled", async () => {
    let signal: AbortSignal | null = null;
    const f = fakeClient(async function* () {
      yield { type: "token", text: "O" };
      await new Promise((_, reject) =>
        signal!.addEventListener("abort", () => reject(new Error("aborted"))),
      );
    });
    const { result: h } = renderHook(() => useDashboard(f.client));
    act(() =>
      h.current.modelTest.toggle({
        kind: "runtime",
        runtimeId: "ollama",
        modelId: "qwen3:8b",
        embedding: false,
      }),
    );
    act(() => h.current.modelTest.run("oi"));
    signal = f.calls[0]![4] as AbortSignal;
    await tick();
    act(() => h.current.modelTest.cancel());
    await tick();
    expect(signal.aborted).toBe(true);
    expect(f.performed).toEqual([{ kind: "cancel", runtimeId: "ollama" }]);
    expect(h.current.modelTest.state.result).toMatchObject({ outcome: "cancelled" });
  });
});

/** A ModelTest for screen tests: real state shape, spied callbacks. */
function modelTestProp(over: Partial<ModelTest> = {}): ModelTest {
  return {
    target: null,
    state: idleTest,
    toggle: vi.fn(),
    close: vi.fn(),
    run: vi.fn(),
    cancel: vi.fn(),
    ...over,
  };
}

function renderControle(modelTest: ModelTest, r = runtime()) {
  const props: DashboardViewProps = {
    snapshot: snapshot(r),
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
    modelTest,
  };
  return render(<DashboardView {...props} />);
}

const chatTarget = {
  kind: "runtime" as const,
  runtimeId: "ollama",
  modelId: "qwen3:8b",
  embedding: false,
};

describe("Controle: the test card", () => {
  it("Testar is off (with the reason) on a model that isn't loaded", () => {
    const mt = modelTestProp();
    renderControle(mt);
    const off = screen.getByRole("button", { name: "Testar llama3.2:3b" });
    expect(off.getAttribute("aria-disabled")).toBe("true");
    expect(off.getAttribute("title")).toBe("Carregue o modelo para testar.");
    fireEvent.click(off);
    expect(mt.toggle).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Testar qwen3:8b" }));
    expect(mt.toggle).toHaveBeenCalledWith(chatTarget);
  });

  it("opens with the default question, focused; Enviar sends it", () => {
    const mt = modelTestProp({ target: chatTarget });
    renderControle(mt);
    const card = screen.getByRole("region", { name: "Teste de modelo: qwen3:8b" });
    const field = within(card).getByRole("textbox", { name: "Pergunta de teste" });
    expect((field as HTMLTextAreaElement).value).toBe("Responda apenas: OK");
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute("maxlength")).toBe("500");
    expect(within(card).getByText("19/500 caracteres")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Testar qwen3:8b" }).getAttribute("aria-expanded"),
    ).toBe("true");
    fireEvent.change(field, { target: { value: "  Diga oi  " } });
    fireEvent.click(within(card).getByRole("button", { name: "Enviar" }));
    expect(mt.run).toHaveBeenCalledWith("Diga oi");
  });

  it("an empty question can't be sent", () => {
    const mt = modelTestProp({ target: chatTarget });
    renderControle(mt);
    fireEvent.change(screen.getByRole("textbox", { name: "Pergunta de teste" }), {
      target: { value: "   " },
    });
    expect(screen.getByRole("button", { name: "Enviar" }).hasAttribute("disabled")).toBe(true);
  });

  it("while streaming: the answer grows, Enviar is Cancelar, Escape cancels", () => {
    const mt = modelTestProp({
      target: chatTarget,
      state: { ...runningTest, answer: "O" },
    });
    renderControle(mt, runtime({ pendingAction: { kind: "test", modelId: "qwen3:8b" } }));
    expect(screen.getByRole("log", { name: "Resposta do modelo" }).textContent).toBe("O");
    expect(screen.getByRole("status").textContent).toContain("Testando…");
    expect(screen.queryByRole("button", { name: "Enviar" })).toBeNull();
    const row = screen.getByLabelText("qwen3:8b");
    expect(within(row).getByText("testando…")).toBeTruthy();
    expect(
      within(row)
        .getByRole("button", { name: /Descarregar/ })
        .hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.keyDown(screen.getByRole("button", { name: "Cancelar" }), { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(mt.cancel).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Pergunta de teste" }), {
      key: "Escape",
    });
    expect(mt.cancel).toHaveBeenCalledTimes(2);
  });

  it("✅ with the numbers in pt-BR, announced in a live region", () => {
    const mt = modelTestProp({
      target: chatTarget,
      state: { phase: "done", answer: "OK", reasoning: false, result: result() },
    });
    renderControle(mt);
    const status = screen.getByRole("status");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.textContent).toContain("O modelo respondeu.");
    expect(status.textContent).toContain("42,5 tokens/s");
    expect(status.textContent).toContain("310 ms");
    expect(status.textContent).toContain("1,8 s");
  });

  it("❌ shows the reason; reasoning-only says so in place of an answer", () => {
    const failed = modelTestProp({
      target: chatTarget,
      state: {
        ...idleTest,
        phase: "done",
        result: result({ outcome: "failed", reason: "O modelo não respondeu em 60 s." }),
      },
    });
    const { unmount } = renderControle(failed);
    expect(screen.getByRole("status").textContent).toContain("O modelo não respondeu em 60 s.");
    unmount();
    renderControle(
      modelTestProp({
        target: chatTarget,
        state: {
          phase: "done",
          answer: "",
          reasoning: true,
          result: result({ reasoningOnly: true }),
        },
      }),
    );
    expect(screen.getByRole("log").textContent).toBe(
      "O modelo só gerou raciocínio dentro do limite de 64 tokens.",
    );
  });

  it("an embedding model gets the fixed sentence and its dimensions", () => {
    const target = {
      kind: "runtime" as const,
      runtimeId: "ollama",
      modelId: "nomic-embed-text:latest",
      embedding: true,
    };
    const mt = modelTestProp({
      target,
      state: {
        ...idleTest,
        phase: "done",
        result: result({ testKind: "embedding", dimensions: 768, firstTokenMs: null }),
      },
    });
    renderControle(mt);
    const card = screen.getByRole("region", { name: /nomic-embed-text/ });
    expect(within(card).queryByRole("textbox")).toBeNull();
    expect(card.textContent).toContain("O Reator confere se este modelo gera embeddings.");
    expect(within(card).getByRole("status").textContent).toContain("768");
    fireEvent.click(within(card).getByRole("button", { name: "Testar embedding" }));
    expect(mt.run).toHaveBeenCalledWith("O Reator confere se este modelo gera embeddings.");
  });

  it("Escape closes an idle card; Fechar teste too", () => {
    const mt = modelTestProp({ target: chatTarget });
    renderControle(mt);
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Fechar teste" }));
    expect(mt.close).toHaveBeenCalledTimes(2);
  });
});

describe("Servidores: Testar conexão", () => {
  const remote: LocalServer = {
    url: "http://192.168.0.50:8080",
    name: "192.168.0.50:8080",
    source: "manual",
    runtimeId: null,
    online: true,
    apis: ["openai"],
    version: null,
    models: ["llama-3.2-3b", "qwen2.5-7b"],
    checkedAt: "x",
  };
  const view = (mt: ModelTest) =>
    render(
      <ServersView
        servers={[remote]}
        onRefresh={vi.fn()}
        onAdd={vi.fn(async () => null)}
        onRemove={vi.fn()}
        modelTest={mt}
      />,
    );

  it("lists the server's models; picking one opens the card for it", () => {
    const mt = modelTestProp();
    view(mt);
    fireEvent.click(screen.getByRole("button", { name: "Testar conexão" }));
    const picker = screen.getByRole("combobox", { name: "Modelo para testar" });
    expect(
      within(picker)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Escolha um dos 2 modelos", "llama-3.2-3b", "qwen2.5-7b"]);
    fireEvent.change(picker, { target: { value: "qwen2.5-7b" } });
    expect(mt.toggle).toHaveBeenCalledWith({
      kind: "server",
      url: remote.url,
      serverName: remote.name,
      modelId: "qwen2.5-7b",
      mayLoad: true,
    });
  });

  it("warns that the server may load the model, and says the test sends a question", () => {
    const mt = modelTestProp({
      target: {
        kind: "server",
        url: remote.url,
        serverName: remote.name,
        modelId: "llama-3.2-3b",
        mayLoad: true,
      },
    });
    view(mt);
    const card = screen.getByRole("region", { name: "Teste de modelo: llama-3.2-3b" });
    expect(card.textContent).toContain("ele pode carregar o modelo para responder");
    fireEvent.click(within(card).getByRole("button", { name: "Enviar" }));
    expect(mt.run).toHaveBeenCalledWith("Responda apenas: OK");
    expect(screen.getByText(/envia uma pergunta curta ao modelo escolhido/)).toBeTruthy();
  });

  it("offline servers or servers without models have no test", () => {
    render(
      <ServersView
        servers={[{ ...remote, online: false }]}
        onRefresh={vi.fn()}
        onAdd={vi.fn(async () => null)}
        onRemove={vi.fn()}
        modelTest={modelTestProp()}
      />,
    );
    expect(screen.queryByRole("button", { name: "Testar conexão" })).toBeNull();
  });
});

describe("Histórico", () => {
  it("shows tested events and the last speed per model", () => {
    const event: ActivityEvent = {
      id: 1,
      at: new Date().toISOString(),
      kind: "tested",
      runtimeId: "ollama",
      modelId: "qwen3:8b",
      text: "qwen3:8b testado · 42,5 tokens/s",
      test: {
        testKind: "chat",
        outcome: "ok",
        reason: null,
        firstTokenMs: 310,
        tokensPerSecond: 42.46,
        tokens: 2,
        totalMs: 1840,
        estimated: false,
        dimensions: null,
      },
    };
    render(<HistoryView events={[event]} snapshot={snapshot(runtime())} onClear={vi.fn()} />);
    expect(screen.getByText("qwen3:8b testado · 42,5 tokens/s")).toBeTruthy();
    expect(screen.getByText("1º token em 310 ms")).toBeTruthy();
    expect(screen.getByText("Último teste")).toBeTruthy();
    expect(screen.getByText("42,5 tokens/s")).toBeTruthy();
  });
});

describe("daemon client", () => {
  it("reads NDJSON split across chunks, URL-encodes ids, and turns refusals into DaemonError", async () => {
    const { createDaemonClient } = await import("../src/api/daemon-client.ts");
    const enc = new TextEncoder();
    const parts = [
      '{"type":"tok',
      'en","text":"OK"}\n{"type":"result","result":',
      JSON.stringify(result()) + "}\n",
    ];
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("ghost")) {
        return new Response(
          JSON.stringify({ error: "not_found", message: "Modelo desconhecido" }),
          {
            status: 404,
          },
        );
      }
      return new Response(
        new ReadableStream({
          start(c) {
            for (const p of parts) c.enqueue(enc.encode(p));
            c.close();
          },
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const client = createDaemonClient("");
      const out: ModelTestEvent[] = [];
      const signal = new AbortController().signal;
      for await (const e of client.testModel("lmstudio", "qwen/qwen3-4b", "oi", signal))
        out.push(e);
      expect(out.map((e) => e.type)).toEqual(["token", "result"]);
      expect(fetchMock.mock.calls[0]![0]).toBe("/api/models/lmstudio/qwen%2Fqwen3-4b/test");
      const refused = (async () => {
        for await (const _ of client.testModel("ollama", "ghost", "oi", signal)) void _;
      })();
      await expect(refused).rejects.toMatchObject({
        code: "not_found",
        message: "Modelo desconhecido",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

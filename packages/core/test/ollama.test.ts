import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import path from "node:path";
import { OllamaProvider, manifestPathToModelId } from "../src/adapters/ollama.ts";
import { createRecordingCommandRunner, type RecordingCommandRunner } from "../src/testing/index.ts";
import { fixture, fixtureDir, startFakeHttp } from "./helpers/fake-http.ts";

const EXE = process.execPath; // any file that exists

describe("OllamaProvider", () => {
  let http: Awaited<ReturnType<typeof startFakeHttp>>;
  let runner: RecordingCommandRunner;
  let loaded: unknown[];
  let provider: OllamaProvider;

  beforeEach(async () => {
    loaded = [];
    http = await startFakeHttp({
      "GET /api/version": () => ({ json: fixture("ollama", "version.json") }),
      "GET /api/tags": () => ({ json: fixture("ollama", "tags.json") }),
      "GET /api/ps": () => ({
        json: loaded.length
          ? fixture("ollama", "ps-loaded.json")
          : fixture("ollama", "ps-empty.json"),
      }),
      "POST /api/generate": (b) => {
        if (b.model === "missing")
          return { status: 404, json: { error: "model 'missing' not found" } };
        return { json: { done: true, done_reason: b.keep_alive === 0 ? "unload" : "load" } };
      },
      "POST /api/embed": () => ({ json: { embeddings: [] } }),
    });
    runner = createRecordingCommandRunner();
    provider = new OllamaProvider({
      baseUrl: http.baseUrl,
      exeCandidates: ["C:\\nope\\ollama.exe", EXE],
      modelsDir: fixtureDir("ollama", "models"),
      runner,
      timeouts: { startMs: 500, stopMs: 500 },
      pollIntervalMs: 10,
    });
    await provider.detect();
  });
  afterEach(() => http.close());

  it("detects the first existing executable", async () => {
    expect(await provider.detect()).toEqual({ installed: true, path: EXE });
    const missing = new OllamaProvider({ exeCandidates: ["C:\\nope.exe"], modelsDir: "x", runner });
    expect(await missing.detect()).toEqual({ installed: false, path: null });
  });

  it("lists models from the API with kind, family, quantization", async () => {
    const models = await provider.listModels();
    expect(models).toEqual([
      {
        id: "nomic-embed-text:latest",
        sizeBytes: 274302450,
        family: "nomic-bert",
        parameterSize: "137M",
        quantization: "F16",
        kind: "embedding",
      },
      {
        id: "qwen3:8b",
        sizeBytes: 5225388164,
        family: "qwen3",
        parameterSize: "8.2B",
        quantization: "Q4_K_M",
        kind: "chat",
      },
    ]);
  });

  it("lists models from disk when stopped (same ids and sizes, kind unknown)", async () => {
    const online = await provider.listModels();
    http.state.up = false;
    const offline = await provider.listModels();
    expect(offline.map((m) => [m.id, m.sizeBytes, m.family, m.quantization, m.kind])).toEqual(
      online.map((m) => [m.id, m.sizeBytes, m.family, m.quantization, "unknown"]),
    );
  });

  it("maps manifest paths to Ollama model names", () => {
    expect(manifestPathToModelId(["registry.ollama.ai", "library", "qwen3", "8b"])).toBe(
      "qwen3:8b",
    );
    expect(manifestPathToModelId(["registry.ollama.ai", "me", "x", "latest"])).toBe("me/x:latest");
    expect(manifestPathToModelId(["hf.co", "org", "repo", "Q4"])).toBe("hf.co/org/repo:Q4");
    expect(manifestPathToModelId(["too", "short"])).toBeNull();
  });

  it("status: running externally, with loaded instances split into VRAM/RAM, 'never' expiry", async () => {
    loaded = [1];
    const s = await provider.status();
    expect(s.running).toBe(true);
    expect(s.externallyStarted).toBe(true);
    expect(s.instances.find((i) => i.modelId === "qwen3:8b")).toEqual({
      modelId: "qwen3:8b",
      totalBytes: 5578204118,
      vramBytes: 5578204118,
      ramBytes: 0,
      expiresAt: null,
      contextLength: 4096,
    });
  });

  it("status: stopped when the API doesn't answer", async () => {
    http.state.up = false;
    expect(await provider.status()).toEqual({
      running: false,
      externallyStarted: false,
      instances: [],
      crash: null,
    });
  });

  it("start spawns `ollama serve` and resolves when the API answers; it then counts as ours", async () => {
    http.state.up = false;
    runner.onSpawn = () => setTimeout(() => (http.state.up = true), 30);
    await provider.start();
    expect(runner.calls).toEqual([`spawn ${EXE} serve`]);
    expect((await provider.status()).externallyStarted).toBe(false);
    // No limit by default: each model gets its own maximum (ADR-0017).
    expect(runner.spawnEnvs).toEqual([{ OLLAMA_CONTEXT_LENGTH: "1048576" }]);
  });

  it("start passes the user's context limit, and keeps the user's own variable for 'máximo'", async () => {
    let limit: number | null = 8192;
    const p = new OllamaProvider({
      baseUrl: http.baseUrl,
      exeCandidates: [EXE],
      modelsDir: fixtureDir("ollama", "models"),
      runner,
      contextLimit: () => limit,
    });
    await p.detect();
    await p.start();
    expect(runner.spawnEnvs.at(-1)).toEqual({ OLLAMA_CONTEXT_LENGTH: "8192" });
    limit = null;
    vi.stubEnv("OLLAMA_CONTEXT_LENGTH", "65536");
    try {
      await p.start();
      expect(runner.spawnEnvs.at(-1)).toEqual({});
      limit = 4096;
      await p.start();
      expect(runner.spawnEnvs.at(-1)).toEqual({ OLLAMA_CONTEXT_LENGTH: "4096" });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("start fails with stderr when the process exits early, and reports the crash", async () => {
    http.state.up = false;
    runner.onSpawn = () =>
      setTimeout(() => runner.exitLast(1, "Error: listen tcp: bind: address in use"), 10);
    await expect(provider.start()).rejects.toThrow(/código 1: Error: listen tcp/);
    expect((await provider.status()).crash?.message).toMatch(/address in use/);
  });

  it("start succeeds when another Ollama takes the port first; it then isn't ours", async () => {
    http.state.up = false;
    runner.onSpawn = () =>
      setTimeout(() => {
        runner.exitLast(
          1,
          "Error: listen tcp 127.0.0.1:11434: bind: Only one usage of each socket",
        );
        setTimeout(() => (http.state.up = true), 50);
      }, 10);
    await provider.start();
    expect(await provider.status()).toMatchObject({
      running: true,
      externallyStarted: true,
      crash: null,
    });
  });

  it("start times out and kills what it spawned", async () => {
    http.state.up = false;
    await expect(provider.start()).rejects.toThrow(/não respondeu/);
    expect(runner.calls[1]).toMatch(/^killTree \d+$/);
  });

  it("stop kills only its own process tree when it started Ollama", async () => {
    http.state.up = false;
    runner.onSpawn = () => setTimeout(() => (http.state.up = true), 10);
    await provider.start();
    runner.onKill = () => (http.state.up = false);
    await provider.stop();
    expect(runner.calls.slice(1)).toEqual([expect.stringMatching(/^killTree \d+$/)]);
    expect((await provider.status()).crash).toBeNull();
  });

  it("stop kills the tray app and the server when Ollama was started externally", async () => {
    runner.onKill = (t) => {
      if (t === EXE) http.state.up = false;
    };
    await provider.stop();
    // The tray first (it would start the server again), then every server candidate.
    const tray = (f: string) => path.win32.join(path.win32.dirname(f), "ollama app.exe");
    const exes = ["C:\\nope\\ollama.exe", EXE];
    expect(runner.calls).toEqual([`killAll ${[...exes.map(tray), ...exes].join(" | ")}`]);
  });

  it("stop ends the paths the Platform gives, and no tray app where there is none", async () => {
    const linux = new OllamaProvider({
      baseUrl: http.baseUrl,
      exeCandidates: [EXE],
      trayCandidates: [],
      modelsDir: fixtureDir("ollama", "models"),
      runner,
      timeouts: { stopMs: 500 },
      pollIntervalMs: 10,
    });
    runner.onKill = (t) => {
      if (t === EXE) http.state.up = false;
    };
    await linux.stop();
    expect(runner.calls).toEqual([`killAll ${EXE}`]);
  });

  it("an Ollama run by a system service is shown, but never switched off (ADR-0019)", async () => {
    runner.service = { manager: "systemd", name: "ollama.service" };
    const s = await provider.status();
    expect(s).toMatchObject({
      running: true,
      externallyStarted: true,
      service: { manager: "systemd", name: "ollama.service" },
    });
    await expect(provider.stop()).rejects.toThrow(
      "O Ollama roda como serviço do sistema (ollama.service, pelo systemd); o Reator não desliga serviços.",
    );
    expect(runner.calls.some((c) => c.startsWith("killAll"))).toBe(false);
  });

  it("stop fails if the API keeps answering", async () => {
    await expect(provider.stop()).rejects.toThrow(/ainda responde/);
  });

  it("load/unload a chat model via /api/generate with keep_alive -1 / 0", async () => {
    await provider.load("qwen3:8b");
    await provider.unload("qwen3:8b");
    const posts = http.state.requests.filter((r) => r.method === "POST");
    expect(posts.map((r) => [r.url, r.body])).toEqual([
      ["/api/generate", { model: "qwen3:8b", keep_alive: -1 }],
      ["/api/generate", { model: "qwen3:8b", keep_alive: 0 }],
    ]);
  });

  it("load an embedding model via /api/embed", async () => {
    await provider.load("nomic-embed-text:latest");
    const post = http.state.requests.find((r) => r.method === "POST")!;
    expect(post).toMatchObject({
      url: "/api/embed",
      body: { model: "nomic-embed-text:latest", input: [], keep_alive: -1 },
    });
  });

  it("load surfaces the Runtime's error message", async () => {
    await expect(provider.load("missing")).rejects.toThrow("model 'missing' not found");
  });
});

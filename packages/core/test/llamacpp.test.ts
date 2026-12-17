import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ExecutionProfile, ModelTestEvent } from "@reator-llm-local/shared";
import {
  ActionCancelledError,
  LlamaCppProvider,
  LLAMACPP_BLOCKED_MESSAGE,
  checkLlamaCppSettings,
  explainLlamaServerFailure,
  type LlamaCppConfig,
} from "../src/index.ts";
import { createRecordingCommandRunner, type RecordingCommandRunner } from "../src/testing/index.ts";
import { startFakeHttp } from "./helpers/fake-http.ts";
import { buildGguf, modelSpec } from "./helpers/gguf-writer.ts";

const EXE = process.execPath; // any file that exists: the runner is a fake
const dense = modelSpec({ layers: 2, embd: 256, heads: 4, kvHeads: 2, ffn: 256, vocab: 256 });
const embed = modelSpec({
  arch: "bert",
  layers: 1,
  embd: 256,
  heads: 4,
  kvHeads: 4,
  ffn: 256,
  vocab: 256,
  extra: { "bert.pooling_type": { u32: 1 } },
});

describe("LlamaCppProvider (ADR-0014)", () => {
  let dir: string;
  let models: string;
  let http: Awaited<ReturnType<typeof startFakeHttp>>;
  let runner: RecordingCommandRunner;
  let config: LlamaCppConfig;
  let provider: LlamaCppProvider;
  /** What the fake llama-server says: its model file, and whether it is still loading. */
  let served: { file: string; loading: boolean };
  let port: number;

  const make = () =>
    new LlamaCppProvider({
      config: () => config,
      candidates: [EXE],
      runner,
      stateFile: path.join(dir, "llamacpp.json"),
      ports: [port, port],
      isPortFree: () => Promise.resolve(true),
      timeouts: { probeMs: 500, loadBaseMs: 400, loadPerGbMs: 0, stopMs: 300 },
      pollIntervalMs: 10,
    });

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "reator-llamacpp-"));
    models = path.join(dir, "gguf");
    await mkdir(path.join(models, "qwen"), { recursive: true });
    await writeFile(path.join(models, "qwen", "Dense-Q4_K_M.gguf"), buildGguf(dense));
    await writeFile(path.join(models, "embed.gguf"), buildGguf(embed));
    await writeFile(path.join(models, "mmproj-F16.gguf"), buildGguf(dense));
    await writeFile(path.join(models, "Big-00001-of-00002.gguf"), buildGguf(dense));
    await writeFile(path.join(models, "Big-00002-of-00002.gguf"), buildGguf(dense));
    served = { file: "", loading: false };
    http = await startFakeHttp({
      "GET /health": () =>
        served.loading
          ? { status: 503, json: { error: { message: "Loading model" } } }
          : { json: { status: "ok" } },
      "GET /props": () => ({ json: { model_path: served.file } }),
      "POST /v1/chat/completions": () => ({
        chunks: [
          `data: ${JSON.stringify({ choices: [{ delta: { content: "OK" } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 1 } })}\n\n`,
          "data: [DONE]\n\n",
        ],
      }),
    });
    port = Number(new URL(http.baseUrl).port);
    runner = createRecordingCommandRunner();
    // The fake process "serves" the file it was given; killing it closes the port.
    runner.onSpawn = (_file, args) => {
      served.file = args[args.indexOf("-m") + 1]!;
      http.state.up = true;
    };
    runner.onKill = () => {
      http.state.up = false;
    };
    http.state.up = false;
    config = { serverPath: null, modelDirs: [models] };
    provider = make();
    await provider.detect();
  });
  afterEach(async () => {
    await http.close();
    await rm(dir, { recursive: true, force: true });
  });

  const spawned = () => runner.calls.filter((c) => c.startsWith("spawn "));
  const PROFILE: ExecutionProfile = {
    gpuLayers: 10,
    cpuMoeLayers: 2,
    contextSize: 4096,
    kvCache: "q8_0",
  };

  it("finds the executable and checks once that Windows lets it run", async () => {
    expect(await provider.detect()).toEqual({ installed: true, path: EXE, error: null });
    expect(runner.calls.filter((c) => c.includes("--list-devices"))).toHaveLength(1);
  });

  it("explains a blocked executable (Smart App Control)", async () => {
    runner.onRun(EXE, { exitCode: null, spawnError: "UNKNOWN" });
    const p = make();
    expect(await p.detect()).toMatchObject({ installed: true, error: LLAMACPP_BLOCKED_MESSAGE });
    await expect(p.load("gguf/qwen/Dense-Q4_K_M.gguf")).rejects.toThrow(/Windows bloqueou/);
    expect(spawned()).toEqual([]);
  });

  it("is not installed without a llama-server", async () => {
    config = { serverPath: path.join(dir, "nope", "llama-server.exe"), modelDirs: [] };
    expect(await make().detect()).toEqual({ installed: false, path: null });
  });

  it("lists the library: one entry per model, read from the GGUF header", async () => {
    const list = await provider.listModels();
    expect(list.map((m) => m.id)).toEqual([
      "gguf/Big-00001-of-00002.gguf",
      "gguf/embed.gguf",
      "gguf/qwen/Dense-Q4_K_M.gguf",
    ]);
    const d = list.find((m) => m.id.endsWith("Dense-Q4_K_M.gguf"))!;
    expect(d).toMatchObject({ family: "qwen3", quantization: "Q4_K_M", kind: "chat" });
    expect(list.find((m) => m.id === "gguf/embed.gguf")?.kind).toBe("embedding");
    const one = buildGguf(dense).length;
    expect(list[0]!.sizeBytes).toBe(2 * one);
  });

  it("loads with the default profile: its own process, on its own port", async () => {
    await provider.load("gguf/qwen/Dense-Q4_K_M.gguf");
    const [call] = spawned();
    expect(call).toContain(`-m ${path.join(models, "qwen", "Dense-Q4_K_M.gguf")}`);
    expect(call).toContain(`--host 127.0.0.1 --port ${port} -a gguf/qwen/Dense-Q4_K_M.gguf`);
    expect(call).toContain("--fit off -c 40960 -np 1 -ngl all");
    const st = await provider.status();
    expect(st).toMatchObject({ running: true, externallyStarted: false, crash: null });
    expect(st.instances.map((i) => i.modelId)).toEqual(["gguf/qwen/Dense-Q4_K_M.gguf"]);
    expect(st.instances[0]!.contextLength).toBe(40960);
    expect(provider.baseUrlFor("gguf/qwen/Dense-Q4_K_M.gguf")).toBe(http.baseUrl);
    const saved = JSON.parse(await readFile(path.join(dir, "llamacpp.json"), "utf8")) as unknown[];
    expect(saved).toHaveLength(1);
  });

  it("loads with the profile it is given", async () => {
    await provider.load("gguf/qwen/Dense-Q4_K_M.gguf", undefined, { profile: PROFILE });
    expect(spawned()[0]).toContain(
      "-c 4096 -np 1 -ngl 10 --n-cpu-moe 2 -ctk q8_0 -ctv q8_0 -fa on",
    );
  });

  it("tells the Assistente what each load did, and a plain load uses the remembered profile", async () => {
    const results: { profile: ExecutionProfile; error: string | null; chosen: boolean }[] = [];
    const p = new LlamaCppProvider({
      config: () => config,
      candidates: [EXE],
      runner,
      stateFile: path.join(dir, "llamacpp.json"),
      ports: [port, port],
      isPortFree: () => Promise.resolve(true),
      timeouts: { probeMs: 500, loadBaseMs: 400, loadPerGbMs: 0, stopMs: 300 },
      pollIntervalMs: 10,
      rememberedProfile: () => PROFILE,
      onLoadResult: ({ profile, error, chosen }) => results.push({ profile, error, chosen }),
    });
    await p.detect();
    await p.load("gguf/qwen/Dense-Q4_K_M.gguf");
    expect(spawned()[0]).toContain("-ngl 10 --n-cpu-moe 2");
    expect(p.profileOf("gguf/qwen/Dense-Q4_K_M.gguf")).toEqual(PROFILE);
    await p.unload("gguf/qwen/Dense-Q4_K_M.gguf");

    const answers = runner.onSpawn;
    runner.onSpawn = () => setTimeout(() => runner.exitLast(1, "ErrorOutOfDeviceMemory"), 20);
    await expect(p.load("gguf/qwen/Dense-Q4_K_M.gguf")).rejects.toThrow(/Sem memória/);
    // A profile sent with the Ação was picked in the Assistente: the user's choice (ADR-0017).
    runner.onSpawn = answers;
    await p.load("gguf/qwen/Dense-Q4_K_M.gguf", undefined, { profile: PROFILE });
    expect(results).toEqual([
      { profile: PROFILE, error: null, chosen: false },
      {
        profile: PROFILE,
        error: "Sem memória para este perfil: tente um mais econômico.",
        chosen: false,
      },
      { profile: PROFILE, error: null, chosen: true },
    ]);
  });

  it("shows the exact command of a profile before loading, and the GGUF summary", async () => {
    const cmd = await provider.previewCommand("gguf/qwen/Dense-Q4_K_M.gguf", PROFILE);
    expect(cmd).toContain(`--port ${port} -a gguf/qwen/Dense-Q4_K_M.gguf --fit off -c 4096`);
    expect(cmd).toContain("--n-cpu-moe 2 -ctk q8_0 -ctv q8_0 -fa on");
    expect(spawned()).toEqual([]);
    const d = await provider.describe("gguf/qwen/Dense-Q4_K_M.gguf");
    expect(d?.summary?.layers).toBe(2);
    expect(await provider.describe("gguf/nope.gguf")).toBeNull();
  });

  it("waits while llama-server reads the model (503) and answers once it is ready", async () => {
    served.loading = true;
    const loading = provider.load("gguf/qwen/Dense-Q4_K_M.gguf");
    await new Promise((r) => setTimeout(r, 60));
    expect((await provider.status()).instances).toEqual([]);
    served.loading = false;
    await loading;
    expect((await provider.status()).running).toBe(true);
  });

  it("a process that dies while loading explains why and leaves nothing behind", async () => {
    runner.onSpawn = () => {
      setTimeout(
        () =>
          runner.exitLast(
            1,
            "load_tensors: ggml_vulkan: Device memory allocation of size 5000000000 failed.\nErrorOutOfDeviceMemory",
          ),
        20,
      );
    };
    await expect(provider.load("gguf/qwen/Dense-Q4_K_M.gguf")).rejects.toThrow(
      "Sem memória para este perfil: tente um mais econômico.",
    );
    expect(JSON.parse(await readFile(path.join(dir, "llamacpp.json"), "utf8"))).toEqual([]);
  });

  it("Cancelar ends the process it started and throws ActionCancelledError", async () => {
    runner.onSpawn = () => {}; // never answers
    const controller = new AbortController();
    const loading = provider.load("gguf/qwen/Dense-Q4_K_M.gguf", controller.signal);
    setTimeout(() => controller.abort(), 30);
    await expect(loading).rejects.toBeInstanceOf(ActionCancelledError);
    expect(
      runner.calls.some((c) => c.startsWith("killPid ") && c.endsWith(path.basename(EXE))),
    ).toBe(true);
    expect((await provider.status()).instances).toEqual([]);
  });

  it("gives up after the time limit, ending the process", async () => {
    runner.onSpawn = () => {};
    await expect(provider.load("gguf/qwen/Dense-Q4_K_M.gguf")).rejects.toThrow(/não respondeu/);
    expect(runner.calls.some((c) => c.startsWith("killPid "))).toBe(true);
  });

  it("unload ends the process by pid and image name; stop ends them all", async () => {
    await provider.load("gguf/qwen/Dense-Q4_K_M.gguf");
    await provider.unload("gguf/qwen/Dense-Q4_K_M.gguf");
    expect(runner.calls.at(-1)).toMatch(/^killPid \d+ /);
    expect((await provider.status()).running).toBe(false);

    await provider.load("gguf/qwen/Dense-Q4_K_M.gguf");
    await provider.stop();
    expect((await provider.status()).instances).toEqual([]);
  });

  it("a process that dies on its own is a crash, with the reason from its log", async () => {
    await provider.load("gguf/qwen/Dense-Q4_K_M.gguf");
    http.state.up = false;
    const st = await provider.status();
    expect(st.running).toBe(false);
    expect(st.crash?.message).toMatch(/^gguf\/qwen\/Dense-Q4_K_M\.gguf: /);
  });

  it("a stranger on the port is not our model", async () => {
    await provider.load("gguf/qwen/Dense-Q4_K_M.gguf");
    served.file = "C:/other/model.gguf";
    expect((await provider.status()).instances).toEqual([]);
  });

  it("finds its processes again after a Daemon restart", async () => {
    await provider.load("gguf/qwen/Dense-Q4_K_M.gguf");
    const again = make();
    await again.detect();
    expect((await again.status()).instances.map((i) => i.modelId)).toEqual([
      "gguf/qwen/Dense-Q4_K_M.gguf",
    ]);
  });

  it("Teste de modelo goes to the model's own server, under its id", async () => {
    await provider.load("gguf/qwen/Dense-Q4_K_M.gguf");
    const events: ModelTestEvent[] = [];
    for await (const e of provider.testModel("gguf/qwen/Dense-Q4_K_M.gguf", {
      prompt: "Responda apenas: OK",
      maxTokens: 64,
    })) {
      events.push(e);
    }
    expect(events.at(-1)).toMatchObject({ type: "result", result: { outcome: "ok", tokens: 1 } });
    const req = http.state.requests.find((r) => r.url === "/v1/chat/completions");
    expect((req?.body as { model: string }).model).toBe("gguf/qwen/Dense-Q4_K_M.gguf");
  });

  it("refuses a model that isn't in the folders", async () => {
    await expect(provider.load("gguf/nope.gguf")).rejects.toThrow(/não encontrado/);
  });

  it("deleting sends every part to the Recycle Bin, never a model it serves (ADR-0016)", async () => {
    await provider.listModels();
    await provider.deleteModel("gguf/Big-00001-of-00002.gguf");
    expect(runner.calls.filter((c) => c.startsWith("recycle"))).toEqual([
      `recycle ${path.join(models, "Big-00001-of-00002.gguf")} | ${path.join(models, "Big-00002-of-00002.gguf")}`,
    ]);
    await provider.load("gguf/qwen/Dense-Q4_K_M.gguf");
    await expect(provider.deleteModel("gguf/qwen/Dense-Q4_K_M.gguf")).rejects.toThrow(
      /Descarregue/,
    );
    await expect(provider.deleteModel("gguf/nope.gguf")).rejects.toThrow(/não encontrado/);
    expect(runner.calls.filter((c) => c.startsWith("recycle"))).toHaveLength(1);
  });

  it("the way back of a GGUF: hf download with the repository guessed from its header", async () => {
    await writeFile(
      path.join(models, "Qwen3-8B-Q4_K_M.gguf"),
      buildGguf(
        modelSpec({
          layers: 1,
          embd: 256,
          heads: 4,
          kvHeads: 2,
          ffn: 256,
          vocab: 256,
          extra: {
            "general.repo_url": { str: "https://huggingface.co/unsloth" },
            "general.basename": { str: "Qwen3-8B" },
          },
        }),
      ),
    );
    const d = await provider.modelDisk("gguf/Qwen3-8B-Q4_K_M.gguf");
    expect(d).toMatchObject({
      dir: models,
      reinstall: {
        repo: "unsloth/Qwen3-8B-GGUF",
        guessed: true,
        command: expect.stringMatching(
          /^hf download unsloth\/Qwen3-8B-GGUF Qwen3-8B-Q4_K_M\.gguf --local-dir /,
        ),
      },
    });
    const fixed = await provider.modelDisk("gguf/Qwen3-8B-Q4_K_M.gguf", "me/mine");
    expect(fixed?.reinstall).toMatchObject({ repo: "me/mine", guessed: false });
  });
});

describe("explainLlamaServerFailure", () => {
  it("names memory, Windows blocking, and otherwise the error lines", () => {
    expect(explainLlamaServerFailure("ggml_vulkan: ErrorOutOfDeviceMemory")).toMatch(/Sem memória/);
    expect(explainLlamaServerFailure("cudaMalloc failed: out of memory")).toMatch(/Sem memória/);
    expect(
      explainLlamaServerFailure("Uma política de Controle de Aplicativo bloqueou este arquivo"),
    ).toBe(LLAMACPP_BLOCKED_MESSAGE);
    expect(
      explainLlamaServerFailure(
        "main: loading\nllama_model_load: error loading model: bad magic\nbye",
      ),
    ).toBe("llama_model_load: error loading model: bad magic");
    expect(explainLlamaServerFailure("")).toMatch(/sem dizer/);
  });
});

describe("checkLlamaCppSettings", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "reator-llamacfg-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("only accepts an existing llama-server and existing folders", async () => {
    const exe = path.join(dir, "llama-server.exe");
    await writeFile(exe, "");
    const other = path.join(dir, "calc.exe");
    await writeFile(other, "");
    const ok = { serverPath: exe, modelDirs: [dir] };
    expect(await checkLlamaCppSettings(ok, "win32")).toBeNull();
    expect(await checkLlamaCppSettings({ serverPath: null, modelDirs: [] }, "win32")).toBeNull();
    expect(await checkLlamaCppSettings({ ...ok, serverPath: other }, "win32")).toMatch(
      /llama-server\.exe/,
    );
    expect(await checkLlamaCppSettings({ ...ok, serverPath: "llama-server.exe" }, "win32")).toMatch(
      /caminho completo/,
    );
    expect(
      await checkLlamaCppSettings(
        { ...ok, serverPath: path.join(dir, "x", "llama-server.exe") },
        "win32",
      ),
    ).toMatch(/não encontrado/);
    expect(
      await checkLlamaCppSettings({ ...ok, modelDirs: [path.join(dir, "nope")] }, "win32"),
    ).toMatch(/Pasta não encontrada/);
    expect(
      await checkLlamaCppSettings({ ...ok, modelDirs: [dir, dir.toUpperCase()] }, "win32"),
    ).toMatch(/duas vezes/);
  });

  it("on Linux and macOS: llama-server has no .exe, and Linux keeps the case of names", async () => {
    const exe = path.join(dir, "llama-server");
    await writeFile(exe, "");
    const ok = { serverPath: exe, modelDirs: [dir] };
    expect(await checkLlamaCppSettings(ok, "linux")).toBeNull();
    expect(await checkLlamaCppSettings(ok, "darwin")).toBeNull();
    const windowsName = path.join(dir, "llama-server.exe");
    await writeFile(windowsName, "");
    expect(await checkLlamaCppSettings({ ...ok, serverPath: windowsName }, "linux")).toMatch(
      /precisa ser o llama-server\./,
    );
    const upper = path.join(dir, "Llama-Server");
    await writeFile(upper, "").catch(() => {}); // same file as `exe` where names ignore case
    expect(await checkLlamaCppSettings({ ...ok, serverPath: upper }, "linux")).toMatch(
      /precisa ser o llama-server\./,
    );
    expect(await checkLlamaCppSettings({ ...ok, serverPath: upper }, "darwin")).toBeNull();
    // Two folders differing only in case: one folder on macOS, two on Linux (if both exist).
    expect(
      await checkLlamaCppSettings({ ...ok, modelDirs: [dir, dir.toUpperCase()] }, "darwin"),
    ).toMatch(/duas vezes/);
    // On Linux the second one is another folder: accepted, or "not found" where it doesn't exist.
    expect(
      (await checkLlamaCppSettings({ ...ok, modelDirs: [dir, dir.toUpperCase()] }, "linux")) ?? "",
    ).not.toMatch(/duas vezes/);
  });
});

import { createHash } from "node:crypto";
// Recovering removed models (ADR-0016): the Recycle Bin's own files, the Hugging Face download,
// the llama.cpp Provider and the Supervisor's "recover" Ação.
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ActionCancelledError,
  LlamaCppProvider,
  createSupervisor,
  diskChange,
  type LlamaCppConfig,
  type SupervisorEvent,
} from "../src/index.ts";
import { downloadFromHf, locate } from "../src/hf-download.ts";
import { listRecycled, parseRecycleInfo, restoreRecycled } from "../src/recycle-bin.ts";
import {
  FakeProvider,
  createRecordingCommandRunner,
  fakeModel,
  type RecordingCommandRunner,
} from "../src/testing/index.ts";
import { buildGguf, modelSpec } from "./helpers/gguf-writer.ts";

const dirs: string[] = [];
const tempDir = async (prefix: string) => {
  const d = await mkdtemp(path.join(os.tmpdir(), prefix));
  dirs.push(d);
  return d;
};
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
  vi.unstubAllGlobals();
});

/** A `$I` file as Windows 10+ writes it (version 2). */
function infoV2(original: string, size: number, deletedAt: Date): Buffer {
  const name = Buffer.from(`${original}\0`, "utf16le");
  const head = Buffer.alloc(28);
  head.writeBigUInt64LE(2n, 0);
  head.writeBigUInt64LE(BigInt(size), 8);
  head.writeBigUInt64LE(BigInt(deletedAt.getTime() + 11_644_473_600_000) * 10_000n, 16);
  head.writeUInt32LE(name.length / 2, 24);
  return Buffer.concat([head, name]);
}

describe("the Recycle Bin's files", () => {
  it("reads where a file came from, its size and when (versions 2 and 1)", () => {
    const when = new Date("2026-12-07T22:47:54.000Z");
    expect(parseRecycleInfo(infoV2("D:\\Modelos\\gguf\\a.gguf", 18_556_686_912, when))).toEqual({
      original: "D:\\Modelos\\gguf\\a.gguf",
      sizeBytes: 18_556_686_912,
      deletedAt: when.toISOString(),
    });
    const v1 = Buffer.alloc(24 + 520);
    v1.writeBigUInt64LE(1n, 0);
    v1.writeBigUInt64LE(5n, 8);
    v1.writeBigUInt64LE(BigInt(when.getTime() + 11_644_473_600_000) * 10_000n, 16);
    v1.write("C:\\x.gguf", 24, "utf16le");
    expect(parseRecycleInfo(v1)?.original).toBe("C:\\x.gguf");
    expect(parseRecycleInfo(Buffer.from("nope"))).toBeNull();
  });

  it("lists only GGUFs from the given folders, restores them and never overwrites", async () => {
    const root = await tempDir("reator-bin-");
    const models = path.join(root, "models");
    const bin = path.join(root, "$Recycle.Bin", "S-1-5-21");
    await mkdir(models, { recursive: true });
    await mkdir(bin, { recursive: true });
    const original = path.join(models, "a.gguf");
    await writeFile(path.join(bin, "$IAB12.gguf"), infoV2(original, 4, new Date()));
    await writeFile(path.join(bin, "$RAB12.gguf"), "GGUF");
    // From another folder, and not a model: both ignored.
    await writeFile(
      path.join(bin, "$ICD34.gguf"),
      infoV2(path.join(root, "x.gguf"), 1, new Date()),
    );
    await writeFile(path.join(bin, "$RCD34.gguf"), "x");
    await writeFile(
      path.join(bin, "$IEF56.txt"),
      infoV2(path.join(models, "n.txt"), 1, new Date()),
    );

    const found = await listRecycled([models], () => path.join(root, "$Recycle.Bin"));
    expect(found).toMatchObject([{ original, sizeBytes: 4 }]);

    await writeFile(original, "already here");
    await expect(restoreRecycled(found)).rejects.toThrow(/Já existe/);
    expect(await readFile(original, "utf8")).toBe("already here");

    await rm(original);
    await restoreRecycled(found);
    expect(await readFile(original, "utf8")).toBe("GGUF");
    expect((await readdir(bin)).sort()).toEqual(["$ICD34.gguf", "$IEF56.txt", "$RCD34.gguf"]);
    await expect(
      restoreRecycled([{ ...found[0]!, binPath: path.join(models, "evil.gguf") }]),
    ).rejects.toThrow(/Não é um arquivo de modelo da Lixeira/);
  });
});

/** A Hugging Face that serves a tree listing and files (byte chunks). */
function fakeHf(
  files: Record<string, Buffer>,
  opts: { failOn?: string; served?: Record<string, Buffer> } = {},
) {
  const asked: string[] = [];
  const fn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    asked.push(url);
    if (url.includes("/api/models/")) {
      if (url.includes("/nobody/")) return new Response("{}", { status: 404 });
      return Response.json(
        Object.entries(files).map(([p, b]) => ({
          type: "file",
          path: p,
          size: 1,
          lfs: { size: b.length, oid: createHash("sha256").update(b).digest("hex") },
        })),
      );
    }
    const p = decodeURIComponent(url.split("/resolve/main/")[1] ?? "");
    const body = opts.served?.[p] ?? files[p];
    if (!body || p === opts.failOn) return new Response("no", { status: 500 });
    const signal = init?.signal;
    const stream = new ReadableStream<Uint8Array>({
      async pull(c) {
        if (signal?.aborted) return c.error(new DOMException("aborted", "AbortError"));
        c.enqueue(body.subarray(0, 2));
        c.enqueue(body.subarray(2));
        c.close();
      },
    });
    return new Response(stream, { status: 200 });
  });
  return { fetch: fn as unknown as typeof fetch, asked };
}

describe("downloading from Hugging Face", () => {
  it("finds files in subfolders, writes .part then the file, reports progress", async () => {
    const dir = await tempDir("reator-hf-");
    const hf = fakeHf({
      "README.md": Buffer.from("r"),
      "Q4/m-00001-of-00002.gguf": Buffer.from("AAAA"),
      "Q4/m-00002-of-00002.gguf": Buffer.from("BBBBBB"),
    });
    const progress: string[] = [];
    await downloadFromHf({
      repo: "unsloth/M-GGUF",
      targets: [path.join(dir, "m-00001-of-00002.gguf"), path.join(dir, "m-00002-of-00002.gguf")],
      signal: new AbortController().signal,
      onProgress: (p) => progress.push(`${p.completed}/${p.total} ${p.status}`),
      fetch: hf.fetch,
      free: async () => 1e12,
    });
    expect((await readdir(dir)).sort()).toEqual(["m-00001-of-00002.gguf", "m-00002-of-00002.gguf"]);
    expect(progress.at(-1)).toBe("10/10 parte 2 de 2");
    expect(hf.asked[1]).toBe(
      "https://huggingface.co/unsloth/M-GGUF/resolve/main/Q4/m-00001-of-00002.gguf",
    );
  });

  it("refuses before writing: bad names, files missing, no room, unknown repository", async () => {
    const dir = await tempDir("reator-hf-");
    const hf = fakeHf({ "a.gguf": Buffer.from("AAAA") });
    const base = {
      repo: "u/r",
      signal: new AbortController().signal,
      onProgress: () => {},
      fetch: hf.fetch,
    };
    await expect(downloadFromHf({ ...base, targets: [path.join(dir, "x.exe")] })).rejects.toThrow(
      /Só arquivos .gguf/,
    );
    await expect(downloadFromHf({ ...base, targets: [path.join(dir, "b.gguf")] })).rejects.toThrow(
      /não está no repositório u\/r/,
    );
    await expect(
      downloadFromHf({ ...base, targets: [path.join(dir, "a.gguf")], free: async () => 1000 }),
    ).rejects.toThrow(/Falta espaço/);
    await expect(
      downloadFromHf({ ...base, repo: "nobody/r", targets: [path.join(dir, "a.gguf")] }),
    ).rejects.toThrow(/não existe no Hugging Face/);
    await expect(
      downloadFromHf({ ...base, repo: "a b", targets: [path.join(dir, "a.gguf")] }),
    ).rejects.toThrow(/inválido/);
    expect(await readdir(dir)).toEqual([]);
    expect(
      locate(
        [
          { path: "x/a.gguf", sizeBytes: 1, sha256: null },
          { path: "a.gguf", sizeBytes: 1, sha256: null },
        ],
        ["A.gguf"],
        "u/r",
      )[0]!.path,
    ).toBe("a.gguf");
  });

  it("refuses a file whose SHA-256 isn't the one Hugging Face lists, and leaves nothing", async () => {
    const dir = await tempDir("reator-hf-");
    const files = {
      "m-00001-of-00002.gguf": Buffer.from("AAAA"),
      "m-00002-of-00002.gguf": Buffer.from("BBBB"),
    };
    // Same size, other bytes: only the hash can tell.
    const hf = fakeHf(files, { served: { "m-00002-of-00002.gguf": Buffer.from("BBBX") } });
    await expect(
      downloadFromHf({
        repo: "u/r",
        targets: Object.keys(files).map((f) => path.join(dir, f)),
        signal: new AbortController().signal,
        onProgress: () => {},
        fetch: hf.fetch,
        free: async () => null,
      }),
    ).rejects.toThrow(
      "O arquivo m-00002-of-00002.gguf baixado não confere com o do Hugging Face (SHA-256).",
    );
    expect(await readdir(dir)).toEqual([]);
  });

  it("a failure or a cancel leaves nothing behind, not even the parts already done", async () => {
    const dir = await tempDir("reator-hf-");
    const files = {
      "m-00001-of-00002.gguf": Buffer.from("AAAA"),
      "m-00002-of-00002.gguf": Buffer.from("BBBB"),
    };
    const targets = Object.keys(files).map((f) => path.join(dir, f));
    const failing = fakeHf(files, { failOn: "m-00002-of-00002.gguf" });
    await expect(
      downloadFromHf({
        repo: "u/r",
        targets,
        signal: new AbortController().signal,
        onProgress: () => {},
        fetch: failing.fetch,
        free: async () => null,
      }),
    ).rejects.toThrow(/respondeu 500/);
    expect(await readdir(dir)).toEqual([]);

    const ac = new AbortController();
    await expect(
      downloadFromHf({
        repo: "u/r",
        targets,
        signal: ac.signal,
        onProgress: () => ac.abort(),
        fetch: fakeHf(files).fetch,
        free: async () => null,
      }),
    ).rejects.toBeInstanceOf(ActionCancelledError);
    expect(await readdir(dir)).toEqual([]);
  });

  it("never writes over a file that appeared while it was downloading (ADR-0016)", async () => {
    const dir = await tempDir("reator-hf-");
    const target = path.join(dir, "a.gguf");
    let placed = false;
    await expect(
      downloadFromHf({
        repo: "u/r",
        targets: [target],
        signal: new AbortController().signal,
        // Someone else (LM Studio, the user) puts a file with the same name there meanwhile.
        onProgress: () => {
          if (!placed) writeFileSync(target, "theirs");
          placed = true;
        },
        fetch: fakeHf({ "a.gguf": Buffer.from("AAAA") }).fetch,
        free: async () => null,
      }),
    ).rejects.toThrow("Já existe a.gguf na pasta: o arquivo não foi substituído.");
    expect(await readdir(dir)).toEqual(["a.gguf"]);
    expect(await readFile(target, "utf8")).toBe("theirs");
  });
});

describe("llama.cpp: Recuperar a GGUF (ADR-0016)", () => {
  let dir: string;
  let models: string;
  let runner: RecordingCommandRunner;
  let provider: LlamaCppProvider;
  const dense = buildGguf(
    modelSpec({ layers: 2, embd: 256, heads: 4, kvHeads: 2, ffn: 256, vocab: 256 }),
  );

  beforeEach(async () => {
    dir = await tempDir("reator-recover-");
    models = path.join(dir, "gguf");
    await mkdir(models, { recursive: true });
    await writeFile(path.join(models, "Big-00001-of-00002.gguf"), dense);
    await writeFile(path.join(models, "Big-00002-of-00002.gguf"), dense);
    runner = createRecordingCommandRunner();
    // The fake Recycle Bin moves the files for real, so the folders tell the truth.
    runner.onRecycle = (files) => void Promise.all(files.map((f) => rm(f)));
    runner.onUnrecycle = (files) => void Promise.all(files.map((f) => writeFile(f, dense)));
    const config: LlamaCppConfig = { serverPath: null, modelDirs: [models] };
    provider = new LlamaCppProvider({
      config: () => config,
      candidates: [process.execPath],
      runner,
      stateFile: path.join(dir, "llamacpp.json"),
      ports: [1, 1],
      isPortFree: () => Promise.resolve(true),
    });
    await provider.detect();
    await provider.listModels();
  });

  it("from the Recycle Bin: every part back where it was", async () => {
    const id = "gguf/Big-00001-of-00002.gguf";
    await provider.deleteModel(id);
    await new Promise((r) => setTimeout(r, 20));
    expect(await provider.recoveryOf(id)).toBe("recycle");
    const how = await provider.recoverModel(id, {
      signal: new AbortController().signal,
      onProgress: () => {},
    });
    expect(how).toBe("recycle");
    expect(runner.calls.at(-1)).toBe(
      `unrecycle ${path.join(models, "Big-00001-of-00002.gguf")} | ${path.join(models, "Big-00002-of-00002.gguf")}`,
    );
    await new Promise((r) => setTimeout(r, 20));
    expect((await provider.listModels()).map((m) => m.id)).toContain(id);
  });

  it("not in the Recycle Bin: downloaded from the repository; without one, refused", async () => {
    const id = "gguf/Big-00001-of-00002.gguf";
    await provider.deleteModel(id);
    runner.bin = []; // the user emptied the Recycle Bin
    await new Promise((r) => setTimeout(r, 20));
    expect(await provider.recoveryOf(id)).toBeNull();
    expect(await provider.recoveryOf(id, "unsloth/Big-GGUF")).toBe("download");
    await expect(
      provider.recoverModel(id, { signal: new AbortController().signal, onProgress: () => {} }),
    ).rejects.toThrow(/não estão na Lixeira/);
    vi.stubGlobal(
      "fetch",
      fakeHf({ "Big-00001-of-00002.gguf": dense, "Big-00002-of-00002.gguf": dense }).fetch,
    );
    const how = await provider.recoverModel(id, {
      repo: "unsloth/Big-GGUF",
      signal: new AbortController().signal,
      onProgress: () => {},
    });
    expect(how).toBe("download");
    expect((await provider.listModels()).map((m) => m.id)).toContain(id);
    // Already on the disk: nothing is written over it.
    await expect(
      provider.recoverModel(id, {
        repo: "unsloth/Big-GGUF",
        signal: new AbortController().signal,
        onProgress: () => {},
      }),
    ).rejects.toThrow(/já está no disco/);
  });

  it("never outside its folders", async () => {
    await expect(
      provider.recoverModel("gguf/../../x.gguf", {
        signal: new AbortController().signal,
        onProgress: () => {},
      }),
    ).rejects.toThrow(/Não é um modelo das pastas/);
    expect(await provider.recoveryOf("other/x.gguf", "u/r")).toBeNull();
  });
});

describe("Supervisor: recover (ADR-0016)", () => {
  const system = () => ({ totalRamBytes: 1, freeRamBytes: 1 });

  it("brings a GGUF back from the Recycle Bin, says how, and refuses one on the disk", async () => {
    const p = new FakeProvider({
      id: "llamacpp",
      processPerModel: true,
      recovers: true,
      models: [fakeModel("a.gguf")],
    });
    const s = createSupervisor({ providers: [p], systemMemory: system });
    const events: SupervisorEvent[] = [];
    s.subscribe((e) => events.push(e));
    await s.start();
    await expect(
      s.perform({ kind: "recover", runtimeId: "llamacpp", modelId: "a.gguf" }),
    ).rejects.toThrow(/já está no disco/);
    await s.perform({ kind: "delete", runtimeId: "llamacpp", modelId: "a.gguf" });
    await s.perform({ kind: "recover", runtimeId: "llamacpp", modelId: "a.gguf" });
    expect(events.filter((e) => e.type === "recovered")).toMatchObject([
      { runtimeId: "llamacpp", modelId: "a.gguf", how: "recycle", model: { id: "a.gguf" } },
    ]);
    await s.dispose();
  });

  it("a download shows its progress, holds the Runtime and can be cancelled", async () => {
    const p = new FakeProvider({ id: "llamacpp", processPerModel: true, recovers: true });
    const s = createSupervisor({ providers: [p], systemMemory: system });
    await s.start();
    p.hold("recover");
    const running = s.perform({
      kind: "recover",
      runtimeId: "llamacpp",
      modelId: "b.gguf",
      repo: "u/B-GGUF",
    });
    await vi.waitFor(() =>
      expect(s.getSnapshot().runtimes[0]!.pendingAction?.progress).toBeTruthy(),
    );
    expect(s.getSnapshot().runtimes[0]!.pendingAction).toMatchObject({
      kind: "recover",
      modelId: "b.gguf",
    });
    await expect(s.perform({ kind: "load", runtimeId: "llamacpp", modelId: "x" })).rejects.toThrow(
      /já está executando/,
    );
    await s.perform({ kind: "cancel", runtimeId: "llamacpp" });
    await expect(running).rejects.toThrow(/Cancelado: recuperar b.gguf/);
    expect(p.calls).toContain("cancelled:download:u/B-GGUF:b.gguf");
    await s.dispose();
  });

  it("Ollama: recovering is downloading again, with Ollama on and a valid name", async () => {
    const p = new FakeProvider({ id: "ollama", diskNeedsRunning: true });
    const s = createSupervisor({ providers: [p], systemMemory: system });
    const events: SupervisorEvent[] = [];
    s.subscribe((e) => events.push(e));
    await s.start();
    await expect(
      s.perform({ kind: "recover", runtimeId: "ollama", modelId: "q:8b" }),
    ).rejects.toThrow(/Ligue o/);
    await s.perform({ kind: "start", runtimeId: "ollama" });
    await expect(
      s.perform({ kind: "recover", runtimeId: "ollama", modelId: "x; rm" }),
    ).rejects.toThrow(/inválido/);
    await s.perform({ kind: "recover", runtimeId: "ollama", modelId: "q:8b" });
    expect(p.calls).toContain("pull:q:8b");
    expect(events.find((e) => e.type === "recovered")).toMatchObject({ how: "pull" });
    await s.dispose();
  });
});

describe("Histórico text", () => {
  it("says where the model came back from", () => {
    const base = {
      kind: "recovered" as const,
      runtimeId: "llamacpp",
      modelId: "a.gguf",
      sizeBytes: 18_556_686_912,
    };
    expect(diskChange({ ...base, how: "recycle" }).text).toBe(
      "a.gguf recuperado da Lixeira · 17 GB",
    );
    expect(diskChange({ ...base, how: "download" }).text).toBe(
      "a.gguf baixado de novo do Hugging Face · 17 GB",
    );
    expect(diskChange({ ...base, how: "pull" }).text).toBe("a.gguf baixado de novo · 17 GB");
  });
});

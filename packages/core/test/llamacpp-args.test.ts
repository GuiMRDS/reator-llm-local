import { describe, expect, it } from "vitest";
import type { ExecutionProfile } from "@reator-llm-local/shared";
import { buildLlamaServerArgs, defaultProfile, formatCommand } from "../src/index.ts";

const target = {
  modelFile: "D:/Modelos/gguf/Qwen3-30B-A3B-Q4_K_M.gguf",
  alias: "gguf/q.gguf",
  port: 4400,
};
const FIXED = [
  "-m",
  target.modelFile,
  "--host",
  "127.0.0.1",
  "--port",
  "4400",
  "-a",
  "gguf/q.gguf",
  "--fit",
  "off",
];
const p = (over: Partial<ExecutionProfile>): ExecutionProfile => ({
  gpuLayers: "all",
  cpuMoeLayers: 0,
  contextSize: 8192,
  kvCache: "f16",
  ...over,
});

/** Every Perfil de execução becomes exactly these arguments (ADR-0014). */
describe("buildLlamaServerArgs", () => {
  it("Tudo na GPU", () => {
    expect(buildLlamaServerArgs(p({}), target)).toEqual([
      ...FIXED,
      "-c",
      "8192",
      "-np",
      "1",
      "-ngl",
      "all",
    ]);
  });

  it("Experts na RAM: every layer on the GPU but the experts of the first N", () => {
    expect(buildLlamaServerArgs(p({ cpuMoeLayers: 30 }), target)).toEqual([
      ...FIXED,
      "-c",
      "8192",
      "-np",
      "1",
      "-ngl",
      "all",
      "--n-cpu-moe",
      "30",
    ]);
  });

  it("Parcial: only some layers on the GPU", () => {
    expect(buildLlamaServerArgs(p({ gpuLayers: 17, contextSize: 16384 }), target)).toEqual([
      ...FIXED,
      "-c",
      "16384",
      "-np",
      "1",
      "-ngl",
      "17",
    ]);
  });

  it("Experts no disco: all experts off the GPU, mmap left on (no --no-mmap, no --mlock)", () => {
    const args = buildLlamaServerArgs(p({ cpuMoeLayers: 48 }), target);
    expect(args.slice(-2)).toEqual(["--n-cpu-moe", "48"]);
    expect(args).not.toContain("--no-mmap");
    expect(args).not.toContain("--mlock");
  });

  it("q8_0 cache asks for flash attention too", () => {
    expect(buildLlamaServerArgs(p({ kvCache: "q8_0" }), target).slice(-6)).toEqual([
      "-ctk",
      "q8_0",
      "-ctv",
      "q8_0",
      "-fa",
      "on",
    ]);
  });

  it("never uses options outside the confirmed list", () => {
    const allowed = new Set([
      "-m",
      "--host",
      "--port",
      "-a",
      "--fit",
      "-c",
      "-np",
      "-ngl",
      "--n-cpu-moe",
      "-ctk",
      "-ctv",
      "-fa",
    ]);
    const all = buildLlamaServerArgs(
      p({ cpuMoeLayers: 3, gpuLayers: 10, kvCache: "q8_0" }),
      target,
    );
    const flags = all.filter((a, i) => a.startsWith("-") && !/^-?\d/.test(a) && i % 2 === 0);
    expect(flags.every((f) => allowed.has(f))).toBe(true);
  });

  it("refuses a profile outside the schema and a bad port", () => {
    expect(() => buildLlamaServerArgs(p({ contextSize: 10 }), target)).toThrow();
    expect(() => buildLlamaServerArgs(p({ gpuLayers: -1 }), target)).toThrow();
    expect(() => buildLlamaServerArgs({ ...p({}), kvCache: "q4_0" as never }, target)).toThrow();
    expect(() => buildLlamaServerArgs(p({}), { ...target, port: 70000 })).toThrow();
  });
});

describe("defaultProfile", () => {
  it("is everything on the GPU at the model's own maximum context (ADR-0017)", () => {
    expect(defaultProfile(40960)).toEqual(p({ contextSize: 40960 }));
    expect(defaultProfile(2048).contextSize).toBe(2048);
    expect(defaultProfile(null).contextSize).toBe(8192);
  });
});

describe("formatCommand", () => {
  it("quotes what PowerShell needs quoted, on Windows", () => {
    const cmd = formatCommand(
      "C:\\Program Files\\llama\\llama-server.exe",
      ["-m", "D:\\Meus Modelos\\a.gguf", "-c", "8192"],
      "win32",
    );
    expect(cmd).toBe(
      '& "C:\\Program Files\\llama\\llama-server.exe" -m "D:\\Meus Modelos\\a.gguf" -c 8192',
    );
    expect(formatCommand("C:\\l\\llama-server.exe", ["-m", "D:\\m\\a.gguf"], "win32")).toBe(
      '& "C:\\l\\llama-server.exe" -m D:\\m\\a.gguf',
    );
  });

  it("quotes what a POSIX shell needs quoted, on Linux and macOS", () => {
    for (const platform of ["linux", "darwin"] as const) {
      expect(
        formatCommand(
          "/opt/homebrew/bin/llama-server",
          ["-m", "/Users/ana/Meus Modelos/a.gguf", "-a", "gguf/it's.gguf", "-c", "8192"],
          platform,
        ),
      ).toBe(
        "/opt/homebrew/bin/llama-server -m '/Users/ana/Meus Modelos/a.gguf' -a 'gguf/it'\\''s.gguf' -c 8192",
      );
    }
    expect(formatCommand("/a b/llama-server", ["--host", "127.0.0.1"], "linux")).toBe(
      "'/a b/llama-server' --host 127.0.0.1",
    );
  });
});

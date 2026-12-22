import { describe, expect, it } from "vitest";
import { HostInfo } from "@reator-llm-local/shared";
import { createPlatform, osOf } from "../src/platform.ts";

// Each system is built from made-up inputs, so all three are checked on any machine.
const windows = (env: Record<string, string> = {}, packages: string[] = []) =>
  createPlatform({
    platform: "win32",
    env: { LOCALAPPDATA: "C:\\Users\\Ana\\AppData\\Local", Path: "C:\\bin", ...env },
    home: "C:\\Users\\Ana",
    tmp: "C:\\Users\\Ana\\AppData\\Local\\Temp",
    readdir: () => packages,
    exists: () => false,
  });
const linux = (env: Record<string, string> = {}, existing: string[] = []) =>
  createPlatform({
    platform: "linux",
    env: { PATH: "/usr/bin:/home/ana/bin", ...env },
    home: "/home/ana",
    tmp: "/tmp",
    exists: (p) => existing.includes(p),
  });
const macos = (env: Record<string, string> = {}) =>
  createPlatform({
    platform: "darwin",
    env: { PATH: "/usr/bin:/bin", ...env },
    home: "/Users/ana",
    tmp: "/var/folders/x",
  });

describe("Platform (ADR-0019)", () => {
  it("names the system", () => {
    expect(osOf("win32")).toBe("windows");
    expect(osOf("darwin")).toBe("macos");
    expect(osOf("linux")).toBe("linux");
    expect(osOf("freebsd")).toBe("linux");
  });

  it("only Apple Silicon has one memory for CPU and GPU (ADR-0020)", () => {
    const at = (platform: NodeJS.Platform, arch: string) =>
      createPlatform({ platform, arch, env: {}, home: "/h", tmp: "/t", readdir: () => [] })
        .unifiedMemory;
    expect(at("darwin", "arm64")).toBe(true);
    expect(at("darwin", "x64")).toBe(false);
    expect(at("linux", "arm64")).toBe(false);
    expect(at("win32", "x64")).toBe(false);
  });

  it("keeps Windows exactly as before 2.0", () => {
    const w = windows({}, ["ggml.llamacpp_Microsoft.Winget.Source_8wekyb3d8bbwe", "other"]);
    expect(w.dataBase).toBe("C:\\Users\\Ana\\AppData\\Local");
    expect(w.logDir).toBe("C:\\Users\\Ana\\AppData\\Local\\Temp\\reator-llm-local");
    expect(w.ollama).toEqual({
      executables: [
        "C:\\Users\\Ana\\AppData\\Local\\Programs\\Ollama\\ollama.exe",
        "C:\\bin\\ollama.exe",
      ],
      companions: [
        "C:\\Users\\Ana\\AppData\\Local\\Programs\\Ollama\\ollama app.exe",
        "C:\\bin\\ollama app.exe",
      ],
      modelsDir: "C:\\Users\\Ana\\.ollama\\models",
    });
    expect(w.lmstudio).toEqual({
      executables: ["C:\\Users\\Ana\\.lmstudio\\bin\\lms.exe", "C:\\bin\\lms.exe"],
      modelsDir: "C:\\Users\\Ana\\.lmstudio\\models",
    });
    const winget = "C:\\Users\\Ana\\AppData\\Local\\Microsoft\\WinGet";
    expect(w.llamacpp.executables).toEqual([
      `${winget}\\Links\\llama-server.exe`,
      `${winget}\\Packages\\ggml.llamacpp_Microsoft.Winget.Source_8wekyb3d8bbwe\\llama-server.exe`,
      "C:\\bin\\llama-server.exe",
    ]);
    expect(w.host.trash).toEqual({ name: "Lixeira", gender: "f", of: "do Windows" });
    expect(w.host.llamacpp.install).toBe("winget install ggml.llamacpp");
    expect(w.host.llamacpp.signedBuild?.example).toMatch(/\.lmstudio.*llama-server\.exe$/);
  });

  it("uses OLLAMA_MODELS and a missing LOCALAPPDATA like before", () => {
    const w = createPlatform({
      platform: "win32",
      env: { OLLAMA_MODELS: "D:\\ollama" },
      home: "C:\\Users\\Ana",
      tmp: "C:\\T",
      readdir: () => [],
    });
    expect(w.dataBase).toBe("C:\\Users\\Ana\\AppData\\Local");
    expect(w.ollama.modelsDir).toBe("D:\\ollama");
  });

  it("follows XDG on Linux, ignoring relative values as the spec says", () => {
    expect(linux().dataBase).toBe("/home/ana/.local/share");
    expect(linux().logDir).toBe("/home/ana/.local/state/reator-llm-local/logs");
    const xdg = linux({ XDG_DATA_HOME: "/data/ana", XDG_STATE_HOME: "/state/ana" });
    expect(xdg.dataBase).toBe("/data/ana");
    expect(xdg.logDir).toBe("/state/ana/reator-llm-local/logs");
    expect(linux({ XDG_DATA_HOME: "rel/dir" }).dataBase).toBe("/home/ana/.local/share");
  });

  it("finds Linux executables without .exe, Homebrew included, and no tray app", () => {
    const l = linux();
    expect(l.ollama.executables).toEqual([
      "/usr/local/bin/ollama",
      "/usr/bin/ollama",
      "/home/ana/.local/bin/ollama",
      "/home/ana/bin/ollama",
    ]);
    expect(l.ollama).toMatchObject({ companions: [] });
    expect(l.lmstudio.executables[0]).toBe("/home/ana/.lmstudio/bin/lms");
    expect(l.llamacpp.executables).toContain("/home/linuxbrew/.linuxbrew/bin/llama-server");
    expect(l.llamacpp.executables).toContain("/home/ana/bin/llama-server");
    expect(l.llamacpp.executables.every((f) => !f.endsWith(".exe"))).toBe(true);
  });

  it("reads the Ollama service's models when the user has none of their own", () => {
    const service = "/usr/share/ollama/.ollama/models";
    expect(linux().ollama.modelsDir).toBe("/home/ana/.ollama/models");
    expect(linux({}, [service]).ollama.modelsDir).toBe(service);
    expect(linux({}, [service, "/home/ana/.ollama/models"]).ollama.modelsDir).toBe(
      "/home/ana/.ollama/models",
    );
    expect(linux({ OLLAMA_MODELS: "/m" }, [service]).ollama.modelsDir).toBe("/m");
  });

  it("uses Library on macOS and looks inside Ollama.app and Homebrew, PATH or not", () => {
    const m = macos();
    expect(m.dataBase).toBe("/Users/ana/Library/Application Support");
    expect(m.logDir).toBe("/Users/ana/Library/Logs/reator-llm-local");
    expect(m.ollama.executables.slice(0, 3)).toEqual([
      "/Applications/Ollama.app/Contents/Resources/ollama",
      "/Users/ana/Applications/Ollama.app/Contents/Resources/ollama",
      "/opt/homebrew/bin/ollama",
    ]);
    expect(m.ollama.companions).toEqual([
      "/Applications/Ollama.app/Contents/MacOS/Ollama",
      "/Users/ana/Applications/Ollama.app/Contents/MacOS/Ollama",
    ]);
    expect(m.llamacpp.executables).toContain("/opt/homebrew/bin/llama-server");
  });

  it("gives each system its words, valid for the shared schema", () => {
    for (const p of [windows(), linux(), macos()]) expect(HostInfo.parse(p.host)).toEqual(p.host);
    expect(macos().host.trash).toEqual({ name: "Lixo", gender: "m", of: "do macOS" });
    expect(linux().host.claudeDesktopConfig).toBeNull();
    expect(linux().host.llamacpp.signedBuild).toBeNull();
    expect(macos().host.claudeDesktopConfig).toMatch(/Library\/Application Support\/Claude/);
    expect(linux().host.pathsIgnoreCase).toBe(false);
    expect(macos().host.pathsIgnoreCase).toBe(true);
    expect(windows().host.pathsIgnoreCase).toBe(true);
  });
});

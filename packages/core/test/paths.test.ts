import path from "node:path";
import { describe, expect, it } from "vitest";
import { caseInsensitivePaths, isInside, nameKey, pathKey, samePath } from "../src/paths.ts";

// Built from this system's own paths, so the same cases hold on Windows, Linux and macOS.
const root = path.resolve("modelos");

describe("paths compared as the system compares them", () => {
  it("folds case on Windows and macOS only", () => {
    expect(caseInsensitivePaths("win32")).toBe(true);
    expect(caseInsensitivePaths("darwin")).toBe(true);
    expect(caseInsensitivePaths("linux")).toBe(false);
    expect(nameKey("Llama-Server.EXE", "win32")).toBe("llama-server.exe");
    expect(nameKey("Llama-Server", "linux")).toBe("Llama-Server");
  });

  it("treats two names that differ only in case as two files on Linux", () => {
    const a = path.join(root, "A.gguf");
    const b = path.join(root, "a.gguf");
    expect(samePath(a, b, "linux")).toBe(false);
    expect(samePath(a, b, "darwin")).toBe(true);
    expect(samePath(a, b, "win32")).toBe(true);
    expect(pathKey(a, "linux")).toBe(a);
  });

  it("resolves before comparing", () => {
    expect(samePath(path.join(root, "x", "..", "m.gguf"), path.join(root, "m.gguf"))).toBe(true);
  });

  it("knows a file inside a folder, never the folder itself or a sibling with its prefix", () => {
    expect(isInside(path.join(root, "q", "m.gguf"), root)).toBe(true);
    expect(isInside(root, root)).toBe(false);
    expect(isInside(path.join(`${root}-old`, "m.gguf"), root)).toBe(false);
    expect(isInside(path.join(root.toUpperCase(), "m.gguf"), root, "linux")).toBe(
      root === root.toUpperCase(),
    );
  });
});

// The Linux and macOS packages' update (ADR-0024): which file, how it is checked, and what each
// system does with it. The whole round trip runs in CI (scripts/packages-update.mjs).
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  debInstalled,
  packageName,
  packageOf,
  packageProblem,
  replaceAppImage,
} from "../src/packages.ts";
import { saveReleaseFile } from "../src/release-file.ts";

let dir: string;
beforeEach(() => (dir = mkdtempSync(path.join(os.tmpdir(), "reator-packages-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("which package runs here", () => {
  it("tells the AppImage from the .deb; Windows and development have none", () => {
    expect(packageOf("linux", true, { APPIMAGE: "/home/u/Reator.AppImage" })).toBe("appimage");
    expect(packageOf("linux", true, {})).toBe("deb");
    expect(packageOf("darwin", true, {})).toBe("dmg");
    expect(packageOf("win32", true, {})).toBeNull();
    expect(packageOf("linux", false, {})).toBeNull();
  });

  it("names the release's files as electron-builder.yml does", () => {
    const yml = readFileSync(path.join(import.meta.dirname, "../electron-builder.yml"), "utf8");
    expect(yml).toContain("Reator-LLM-Local-${version}-linux-x64.${ext}");
    expect(yml).toContain("Reator-LLM-Local-${version}-mac-${arch}.${ext}");
    expect(packageName("appimage", "2.1.0", "x64")).toBe(
      "Reator-LLM-Local-2.1.0-linux-x64.AppImage",
    );
    expect(packageName("deb", "2.1.0", "x64")).toBe("Reator-LLM-Local-2.1.0-linux-x64.deb");
    expect(packageName("dmg", "2.1.0", "arm64")).toBe("Reator-LLM-Local-2.1.0-mac-arm64.dmg");
  });
});

describe("a release file", () => {
  const NAME = "Reator-LLM-Local-2.1.0-linux-x64.deb";
  const sha = (t: string) => createHash("sha256").update(t).digest("hex");
  const save = (sums: string, body = "the package", target = dir) => {
    const asked: string[] = [];
    const file = saveReleaseFile({
      releases: "https://releases.example",
      version: "2.1.0",
      name: NAME,
      dir: target,
      get: async (url) => {
        asked.push(url);
        return new Response(url.endsWith("SHA256SUMS.txt") ? sums : body);
      },
      signal: new AbortController().signal,
      onProgress: () => {},
    });
    return { file, asked };
  };

  it("is saved once its SHA-256 matches, never over a file that exists", async () => {
    const good = `${sha("other")}  other.exe\n${sha("the package")}  ${NAME}\n`;
    writeFileSync(path.join(dir, NAME), "mine");
    const { file, asked } = save(good);
    const saved = await file;
    expect(path.basename(saved)).toBe("Reator-LLM-Local-2.1.0-linux-x64 (2).deb");
    expect(readFileSync(saved, "utf8")).toBe("the package");
    expect(readFileSync(path.join(dir, NAME), "utf8")).toBe("mine");
    expect(asked).toEqual([
      "https://releases.example/v2.1.0/SHA256SUMS.txt",
      `https://releases.example/v2.1.0/${NAME}`,
    ]);
  });

  it("leaves nothing behind when the SHA-256 is wrong or missing", async () => {
    await expect(save(`${sha("another package")}  ${NAME}`).file).rejects.toThrow(/não confere/);
    await expect(save(`${sha("x")}  other.exe`).file).rejects.toThrow(/não está no SHA256SUMS/);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("fails, instead of hanging, in a folder it can't write to", async () => {
    const good = `${sha("the package")}  ${NAME}`;
    await expect(save(good, "the package", path.join(dir, "missing")).file).rejects.toThrow(
      /ENOENT/,
    );
  });
});

describe("putting it in place", () => {
  it("the AppImage takes the old one's name and can run", async () => {
    const old = path.join(dir, "Reator.AppImage");
    const next = path.join(dir, "Reator-LLM-Local-2.1.0-linux-x64.AppImage");
    writeFileSync(old, "old");
    writeFileSync(next, "new", { mode: 0o600 });
    await replaceAppImage(next, old);
    expect(readdirSync(dir)).toEqual(["Reator.AppImage"]);
    expect(readFileSync(old, "utf8")).toBe("new");
    if (process.platform !== "win32") expect(statSync(old).mode & 0o777).toBe(0o755);
  });

  it("the .deb counts as installed only in the new version, and whole", async () => {
    const says = (out: string) => debInstalled("2.1.0", async () => out);
    expect(await says("install ok installed 2.1.0")).toBe(true);
    expect(await says("install ok installed 2.0.0")).toBe(false);
    expect(await says("install ok half-configured 2.1.0")).toBe(false);
    expect(await debInstalled("2.1.0", () => Promise.reject(new Error("no dpkg")))).toBe(false);
    expect(await debInstalled("2.1.0-rc.1", async () => "install ok installed 2.1.0~rc.1")).toBe(
      true,
    );
  });

  it("a failure says where the checked file is", () => {
    const err = new Error("EACCES");
    expect(packageProblem("appimage", "/a/New.AppImage", err)).toMatch(/EACCES.*\/a\/New/);
    expect(packageProblem("deb", "/a/x.deb", err)).toContain('sudo apt install "/a/x.deb"');
    expect(packageProblem("dmg", "/a/x.dmg", err)).toContain("/a/x.dmg");
  });
});

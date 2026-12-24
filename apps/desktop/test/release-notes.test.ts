import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const read = (name: string) => readFileSync(path.join(root, name), "utf8");

/** Each version with its date and, per section, how many items it has. */
const outline = (name: string) =>
  read(name)
    .split(/^## /m)
    .slice(1)
    .map((v) => ({
      version: v.split(/\r?\n/)[0],
      items: v
        .split(/^### /m)
        .slice(1)
        .map((s) => (s.match(/^- /gm) ?? []).length),
    }));

describe("changelog", () => {
  it("says the same versions, dates and number of items in both languages", () => {
    expect(outline("CHANGELOG.md").length).toBeGreaterThan(0);
    expect(outline("CHANGELOG.pt-BR.md")).toEqual(outline("CHANGELOG.md"));
  });
});

describe("release notes", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "reator-notes-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const sums = path.join(dir, "SHA256SUMS.txt");
  writeFileSync(sums, `${"a".repeat(64)}  Reator.exe\n${"b".repeat(64)} *latest.yml\n`);
  const notes = (version: string) =>
    spawnSync(process.execPath, [path.join(root, "scripts/release-notes.mjs"), version, sums], {
      encoding: "utf8",
    });

  it("puts Portuguese first, filling the 8 lines the app's card shows", () => {
    const r = notes("2.0.0");
    expect(r.stderr).toBe("");
    const lines = r.stdout.split("\n").filter(Boolean);
    expect(lines[0]).toMatch(/^O Reator agora roda também/);
    expect(lines.indexOf("## English")).toBeGreaterThanOrEqual(8);
    expect(lines[lines.indexOf("## English") + 1]).toMatch(/^The Reator now also runs/);
  });

  it("has the two titles the card splits the notes by, once each and in order", () => {
    const titles = notes("2.0.0").stdout.match(/^## .*$/gm);
    expect(titles).toEqual(["## English", "## SHA-256"]);
  });

  it("holds only that version, and the hash of every file", () => {
    const { stdout } = notes("1.1.0");
    expect(stdout).not.toMatch(/^## \[|^\[[^\]]+\]: /m);
    expect(stdout).not.toContain("O Reator agora roda também");
    expect(stdout).toContain(`| \`Reator.exe\` | \`${"a".repeat(64)}\` |`);
    expect(stdout).toContain(`| \`latest.yml\` | \`${"b".repeat(64)}\` |`);
  });

  it("fails when the version isn't in the changelog", () => {
    const r = notes("9.9.9");
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("CHANGELOG.pt-BR.md has nothing for 9.9.9");
  });
});

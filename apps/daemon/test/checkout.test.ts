// Updating a source checkout (ADR-0024) with the real git and npm, on small repositories made
// here: "official" publishes 2.0.0, 2.1.0 and a broken 2.2.0, "mine" is the user's clone.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createCheckout, findNpm } from "../src/source/checkout.ts";

const npmCli = findNpm()!;

let base: string;
let official: string;
let mine: string;
let seq = 0;

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  ).trim();
const put = (root: string, file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};
const read = (...p: string[]) => readFileSync(path.join(...p), "utf8");
/** What the workspace link in node_modules reaches. */
const linked = (root: string) => realpathSync.native(path.join(root, "node_modules", "@t", "core"));

function release(version: string, build = "node build.mjs") {
  put(
    official,
    "package.json",
    JSON.stringify({
      name: "t",
      version,
      private: true,
      workspaces: ["packages/*"],
      scripts: { build },
    }),
  );
  put(official, "packages/core/package.json", JSON.stringify({ name: "@t/core", version }));
  put(official, "code.txt", `code ${version}`);
  execFileSync(process.execPath, [npmCli, "install", "--package-lock-only", "--offline"], {
    cwd: official,
    stdio: "ignore",
  });
  git(official, "add", "-A");
  git(official, "commit", "-q", "-m", version);
  git(official, "tag", `v${version}`);
}

beforeAll(() => {
  base = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "reator-checkout-")));
  official = path.join(base, "official");
  mkdirSync(official);
  git(official, "init", "-q", "-b", "main");
  put(official, ".gitignore", "node_modules/\ndist/\n");
  put(
    official,
    "build.mjs",
    `import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
for (const a of ["web", "daemon"]) {
  mkdirSync("apps/" + a + "/dist", { recursive: true });
  writeFileSync("apps/" + a + "/dist/out.txt", "built " + readFileSync("code.txt", "utf8"));
}`,
  );
  release("2.0.0");
  release("2.1.0");
  release("2.2.0", "node missing.mjs");
}, 60_000);
afterAll(() => rmSync(base, { recursive: true, force: true, maxRetries: 10 }));

beforeEach(() => {
  mine = path.join(base, `mine-${++seq}`);
  git(base, "clone", "-q", official, mine);
  git(mine, "reset", "-q", "--hard", "v2.0.0");
  git(mine, "tag", "-d", "v2.1.0", "v2.2.0");
  put(mine, "node_modules/old.txt", "old modules");
  put(mine, "apps/web/dist/out.txt", "old web");
  put(mine, "apps/daemon/dist/out.txt", "old daemon");
});

const checkout = (npm: string | null = npmCli) =>
  createCheckout({ root: mine, npmCli: npm, repository: official });
const signal = () => new AbortController().signal;

const expectOld = () => {
  expect(read(mine, "code.txt")).toBe("code 2.0.0");
  expect(read(mine, "node_modules", "old.txt")).toBe("old modules");
  expect(read(mine, "apps/web/dist/out.txt")).toBe("old web");
  expect(read(mine, "apps/daemon/dist/out.txt")).toBe("old daemon");
};

describe("updating a source checkout", () => {
  it("prepares apart, swaps, and the result stands on its own", async () => {
    const phases: string[] = [];
    const c = checkout();
    const dir = await c.prepare("2.1.0", (p) => phases.push(p), signal());
    expect(phases).toEqual(["Baixando o código", "Instalando as dependências", "Compilando"]);
    expectOld(); // nothing changed yet
    put(mine, "notes.txt", "mine"); // a file git doesn't know stays
    await (await c.swap("2.1.0", dir)).done();
    expect(read(mine, "code.txt")).toBe("code 2.1.0");
    expect(read(mine, "apps/web/dist/out.txt")).toBe("built code 2.1.0");
    expect(read(mine, "apps/daemon/dist/out.txt")).toBe("built code 2.1.0");
    expect(existsSync(path.join(mine, "node_modules", "old.txt"))).toBe(false);
    expect(linked(mine)).toBe(path.join(mine, "packages", "core"));
    // Removing what was left followed no link out of it.
    expect(existsSync(path.join(mine, "packages/core/package.json"))).toBe(true);
    expect(existsSync(path.join(mine, ".git/reator-update"))).toBe(false);
    expect(git(mine, "worktree", "list").split("\n")).toHaveLength(1);
    expect(read(mine, "notes.txt")).toBe("mine");
    expect(git(mine, "status", "--porcelain")).toBe("?? notes.txt");
    expect(git(mine, "rev-parse", "HEAD")).toBe(git(official, "rev-parse", "v2.1.0"));
  }, 60_000);

  it("undo brings everything back, and the same version can be swapped in again", async () => {
    const c = checkout();
    const dir = await c.prepare("2.1.0", () => {}, signal());
    await (await c.swap("2.1.0", dir)).undo();
    expectOld();
    expect(git(mine, "status", "--porcelain")).toBe("");
    await (await c.swap("2.1.0", dir)).done();
    expect(read(mine, "code.txt")).toBe("code 2.1.0");
    expect(linked(mine)).toBe(path.join(mine, "packages", "core"));
  }, 60_000);

  it("a swap that fails halfway leaves the old version", async () => {
    const c = checkout();
    const dir = await c.prepare("2.1.0", () => {}, signal());
    put(mine, ".git/index.lock", ""); // git can't move the branch
    await expect(c.swap("2.1.0", dir)).rejects.toThrow(/merge/);
    rmSync(path.join(mine, ".git/index.lock"));
    expectOld();
  }, 60_000);

  it("a build that fails, or a cancel, changes nothing and leaves nothing behind", async () => {
    await expect(checkout().prepare("2.2.0", () => {}, signal())).rejects.toThrow(/missing\.mjs/);
    const stop = new AbortController();
    await expect(
      checkout().prepare("2.1.0", (p) => p.startsWith("Inst") && stop.abort(), stop.signal),
    ).rejects.toThrow();
    expectOld();
    expect(existsSync(path.join(mine, ".git/reator-update"))).toBe(false);
  }, 60_000);

  it("refuses a main with commits of the user's", async () => {
    put(mine, "code.txt", "my code");
    git(mine, "commit", "-qam", "mine");
    await expect(checkout().prepare("2.1.0", () => {}, signal())).rejects.toThrow(
      /Sua main tem commits/,
    );
    expect(read(mine, "code.txt")).toBe("my code");
  }, 60_000);
});

describe("folders that can't update themselves", () => {
  it("says why: changes, another branch, a fork, no git, no npm", async () => {
    expect(await checkout().problem()).toBeNull();
    expect(await checkout(null).problem()).toMatch(/não achou o npm/);
    put(mine, "code.txt", "changed");
    expect(await checkout().problem()).toMatch(/alterações suas/);
    await expect(checkout().prepare("2.1.0", () => {}, signal())).rejects.toThrow(/alterações/);
    git(mine, "checkout", "-q", "code.txt");
    git(mine, "switch", "-q", "-c", "feature");
    expect(await checkout().problem()).toMatch(/está em "feature"/);
    git(mine, "switch", "-q", "main");
    git(mine, "remote", "set-url", "origin", "https://github.com/someone/fork.git");
    expect(await checkout().problem()).toMatch(/repositório oficial/);
    const copy = path.join(mine, "unzipped");
    mkdirSync(copy);
    expect(await createCheckout({ root: copy, npmCli, repository: official }).problem()).toMatch(
      /não veio do git/,
    );
  }, 60_000);

  it("knows the official repository over https and ssh", async () => {
    const c = createCheckout({ root: mine, npmCli });
    for (const url of [
      "https://github.com/GuiMRDS/reator-llm-local.git",
      "https://github.com/guimrds/reator-llm-local",
      "git@github.com:GuiMRDS/reator-llm-local.git",
      "ssh://git@github.com/GuiMRDS/reator-llm-local.git",
    ]) {
      git(mine, "remote", "set-url", "origin", url);
      expect(await c.problem()).toBeNull();
    }
    git(mine, "remote", "set-url", "origin", "https://evil.example/GuiMRDS/reator-llm-local.git");
    expect(await c.problem()).toMatch(/repositório oficial/);
  }, 60_000);
});

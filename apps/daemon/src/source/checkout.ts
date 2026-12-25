/**
 * Updating a source checkout to a published release (ADR-0024). The new version is prepared
 * apart (its code, its dependencies, its build) in `.git/reator-update`, on the same disk and out
 * of reach of every tool that walks the folder. Swapping it in is only renames and a
 * fast-forward, each one undone if a later one fails.
 *
 * A fixed sequence of git and npm commands: the only thing that varies is the version.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
} from "node:fs/promises";
import path from "node:path";
import { AppVersion, tr } from "@reator-llm-local/shared";

export const REPOSITORY = "https://github.com/GuiMRDS/reator-llm-local.git";

export interface CheckoutOptions {
  /** The checkout's top folder. */
  root: string;
  /** npm's own script (`findNpm`), run with this Node; null when there is none. */
  npmCli: string | null;
  /** Tests point it at a local repository. */
  repository?: string;
}

/** The new version in place; the old one still kept. */
export interface Swap {
  /** Brings the old version back. */
  undo(): Promise<void>;
  /** The new version opened: the old one can go. */
  done(): Promise<void>;
}

export interface Checkout {
  /** Why this folder can't update itself, and what to do; null when it can. */
  problem(): Promise<string | null>;
  /** Resolves with the folder where the version is ready. */
  prepare(version: string, onPhase: (text: string) => void, signal: AbortSignal): Promise<string>;
  swap(version: string, prepared: string): Promise<Swap>;
}

/** npm's own script: what `npm start` says, or the one that came with this Node. */
export function findNpm(): string | null {
  const node = path.dirname(process.execPath);
  const script = path.join("npm", "bin", "npm-cli.js");
  const found = [
    process.env.npm_execpath ?? "",
    path.join(node, "node_modules", script),
    path.join(node, "..", "lib", "node_modules", script),
  ].find((f) => path.basename(f) === "npm-cli.js" && existsSync(f));
  return found ?? null;
}

/** "https://github.com/A/B.git" and "git@github.com:A/B" are the same repository. */
const sameRepository = (a: string, b: string) => {
  const key = (u: string) =>
    u
      .trim()
      .replace(/^(https?:\/\/|ssh:\/\/git@|git@)github\.com[/:]/i, "github:")
      .replace(/\/$/, "")
      .replace(/\.git$/, "")
      .toLowerCase();
  return key(a) === key(b);
};

const byHand = () =>
  tr(
    "Para atualizar pelo terminal: git pull, npm install e npm start.",
    "To update from the terminal: git pull, npm install and npm start.",
  );

/** Windows keeps a folder busy for a moment (antivirus, indexing): a rename is tried again. */
async function move(from: string, to: string): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      await rename(from, to);
      return;
    } catch (err) {
      const busy = ["EPERM", "EBUSY", "EACCES"].includes((err as NodeJS.ErrnoException).code ?? "");
      if (!busy) throw err;
      if (i >= 10) {
        throw new Error(
          tr(
            `Outro programa está usando ${from}. Feche editores e terminais abertos nesta pasta e tente de novo.`,
            `Another program is using ${from}. Close editors and terminals open in this folder and try again.`,
          ),
          { cause: err },
        );
      }
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}

/** Removes a folder without following the links inside it. */
const remove = (dir: string) => rm(dir, { recursive: true, force: true, maxRetries: 10 });

/**
 * npm links each workspace into node_modules; on Windows the link holds the full path, so it
 * would still point to the folder where the version was prepared.
 */
async function relink(modules: string, from: string, to: string): Promise<void> {
  if (!existsSync(modules)) return;
  for (const scope of ["", ...(await readdir(modules)).filter((n) => n.startsWith("@"))]) {
    for (const name of await readdir(path.join(modules, scope))) {
      const link = path.join(modules, scope, name);
      if (!(await lstat(link)).isSymbolicLink()) continue;
      const target = await readlink(link);
      if (!path.isAbsolute(target)) continue;
      const inside = path.relative(from, target);
      if (inside.startsWith("..") || path.isAbsolute(inside)) continue;
      await rm(link);
      await symlink(path.join(to, inside), link, "junction");
    }
  }
}

/** Without what `npm start` tells its own scripts, which would mislead the npm inside. */
function cleanEnv(): NodeJS.ProcessEnv {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) =>
        !/^(npm_package_|npm_lifecycle_|npm_command$|npm_config_local_prefix$|INIT_CWD$)/i.test(k),
    ),
  );
  return { ...env, GIT_TERMINAL_PROMPT: "0", HUSKY: "0" };
}

export function createCheckout(opts: CheckoutOptions): Checkout {
  const { root, npmCli } = opts;
  const repository = opts.repository ?? REPOSITORY;

  function run(
    what: string,
    file: string,
    args: string[],
    cwd: string,
    signal?: AbortSignal,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(file, args, {
        cwd,
        env: cleanEnv(),
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        ...(signal && { signal }),
      });
      let out = "";
      let tail = "";
      child.stdout.on("data", (d: Buffer) => {
        out += d.toString();
        tail = (tail + d.toString()).slice(-1500);
      });
      child.stderr.on("data", (d: Buffer) => (tail = (tail + d.toString()).slice(-1500)));
      child.once("error", reject);
      child.once("close", (code) => {
        if (code === 0) return resolve(out.trim());
        const lines = tail.trim().split(/\r?\n/);
        // The lines that name the error, when there are any: the end is often only a stack.
        const errors = lines.filter((l) => /error|fatal/i.test(l)).slice(0, 3);
        reject(
          new Error(`${what} (${code}): ${(errors.length ? errors : lines.slice(-4)).join(" ")}`),
        );
      });
    });
  }
  // The user's hooks aren't part of an update.
  const git = (args: string[], cwd = root, signal?: AbortSignal) =>
    run(`git ${args[0]}`, "git", ["-c", "core.hooksPath=reator-no-hooks", ...args], cwd, signal);
  const npm = (args: string[], cwd: string, signal: AbortSignal) =>
    run(`npm ${args[0]}`, process.execPath, [npmCli ?? "", ...args], cwd, signal);

  const workDir = async () =>
    path.join(await realpath(await git(["rev-parse", "--absolute-git-dir"])), "reator-update");

  async function problem(): Promise<string | null> {
    try {
      // "" only at the top of a checkout: a copy unzipped inside another repository isn't one.
      if ((await git(["rev-parse", "--show-prefix"])) !== "") throw new Error("not the top");
    } catch {
      return tr(
        "Esta cópia do Reator não veio do git (ou o git não está instalado), então ela não consegue se atualizar. Baixe a versão nova e substitua a pasta.",
        "This copy of the Reator didn't come from git (or git isn't installed), so it can't update itself. Download the new version and replace the folder.",
      );
    }
    const origin = await git(["config", "--get", "remote.origin.url"]).catch(() => "");
    if (!sameRepository(origin, repository)) {
      return tr(
        "Esta pasta não aponta para o repositório oficial do Reator, então a atualização fica com você.",
        "This folder doesn't point to the Reator's official repository, so updating it is up to you.",
      );
    }
    const branch = await git(["rev-parse", "--abbrev-ref", "HEAD"]);
    if (branch !== "main") {
      return tr(
        `Esta pasta está em "${branch}", e o Reator só atualiza a branch main. ${byHand()}`,
        `This folder is on "${branch}", and the Reator only updates the main branch. ${byHand()}`,
      );
    }
    if ((await git(["status", "--porcelain", "--untracked-files=no"])) !== "") {
      return tr(
        "Há alterações suas nos arquivos desta pasta, e o Reator não mexe nelas. Guarde-as (commit ou stash) e procure a atualização de novo.",
        "There are changes of yours in this folder's files, and the Reator doesn't touch them. Set them aside (commit or stash) and check for the update again.",
      );
    }
    if (!npmCli) {
      return tr(
        "O Reator não achou o npm. Abra-o com npm start para atualizar por aqui.",
        "The Reator didn't find npm. Open it with npm start to update from here.",
      );
    }
    return null;
  }

  async function prepare(
    version: string,
    onPhase: (text: string) => void,
    signal: AbortSignal,
  ): Promise<string> {
    AppVersion.parse(version);
    const stop = await problem();
    if (stop) throw new Error(stop);
    const tag = `v${version}`;
    const work = await workDir();
    const dir = path.join(work, version);
    const clean = async () => {
      await remove(work).catch(() => {});
      await git(["worktree", "prune"]).catch(() => {});
    };
    await clean();
    try {
      onPhase(tr("Baixando o código", "Downloading the code"));
      const shallow = (await git(["rev-parse", "--is-shallow-repository"])) === "true";
      const ref = `refs/tags/${tag}`;
      await git(
        ["fetch", "--no-tags", ...(shallow ? ["--unshallow"] : []), repository, `${ref}:${ref}`],
        root,
        signal,
      );
      await git(["merge-base", "--is-ancestor", "HEAD", ref]).catch(() => {
        throw new Error(
          tr(
            `Sua main tem commits que não estão na ${version}. ${byHand()}`,
            `Your main has commits that aren't in ${version}. ${byHand()}`,
          ),
        );
      });
      await mkdir(work, { recursive: true });
      await git(["worktree", "add", "--detach", dir, ref], root, signal);
      const pkg = JSON.parse(await readFile(path.join(dir, "package.json"), "utf8")) as {
        version?: unknown;
      };
      if (pkg.version !== version) {
        throw new Error(
          tr(
            `O código do release diz ser a versão ${String(pkg.version)}, não a ${version}.`,
            `The release's code says it is version ${String(pkg.version)}, not ${version}.`,
          ),
        );
      }
      onPhase(tr("Instalando as dependências", "Installing the dependencies"));
      await npm(["ci", "--include=dev", "--no-audit", "--no-fund"], dir, signal);
      onPhase(tr("Compilando", "Building"));
      await npm(["run", "build"], dir, signal);
      return dir;
    } catch (err) {
      await clean();
      throw err;
    }
  }

  /** What git doesn't track and a version needs: dependencies and builds. */
  async function untracked(): Promise<string[]> {
    const groups = await Promise.all(
      ["apps", "packages"].map(async (g) =>
        existsSync(path.join(root, g))
          ? (await readdir(path.join(root, g))).map((n) => path.join(g, n))
          : [],
      ),
    );
    return [
      "node_modules",
      ...groups.flat().map((w) => path.join(w, "node_modules")),
      path.join("apps", "web", "dist"),
      path.join("apps", "daemon", "dist"),
    ];
  }

  async function swap(version: string, prepared: string): Promise<Swap> {
    const stop = await problem();
    if (stop) throw new Error(stop);
    const work = await workDir();
    const old = path.join(work, "old");
    const head = await git(["rev-parse", "HEAD"]);
    const undos: (() => Promise<void>)[] = [];
    const undo = async () => {
      // One that fails doesn't keep the others from bringing their part back.
      const failed: unknown[] = [];
      for (const u of undos.splice(0).reverse()) await u().catch((e: unknown) => failed.push(e));
      if (failed.length > 0) throw failed[0];
    };
    const step = async (from: string, to: string) => {
      if (!existsSync(from)) return;
      await mkdir(path.dirname(to), { recursive: true });
      await move(from, to);
      undos.push(() => move(to, from));
    };
    await remove(old);
    const realRoot = await realpath(root);
    try {
      await relink(path.join(prepared, "node_modules"), prepared, realRoot);
      for (const part of await untracked()) {
        await step(path.join(root, part), path.join(old, part));
        await step(path.join(prepared, part), path.join(root, part));
      }
      undos.push(async () => {
        if ((await git(["rev-parse", "HEAD"])) !== head) await git(["reset", "--keep", head]);
      });
      await git(["merge", "--ff-only", `refs/tags/v${version}`]);
    } catch (err) {
      await undo();
      throw err;
    }
    return {
      undo,
      async done() {
        // `npm run desktop` downloads Electron on its first run: kept when it is the same one.
        const electron = (base: string, ...p: string[]) =>
          path.join(base, "node_modules", "electron", ...p);
        const versionOf = (base: string) =>
          readFile(electron(base, "package.json"), "utf8").then(
            (t) => (JSON.parse(t) as { version?: unknown }).version,
            () => null,
          );
        const same = (await versionOf(old)) === (await versionOf(root));
        for (const p of ["dist", "path.txt"]) {
          if (same && existsSync(electron(old, p)) && !existsSync(electron(root, p)))
            await rename(electron(old, p), electron(root, p)).catch(() => {});
        }
        await remove(work).catch(() => {});
        await git(["worktree", "prune"]).catch(() => {});
      },
    };
  }

  return { problem, prepare, swap };
}

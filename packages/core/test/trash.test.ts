// The trash on Linux (freedesktop) and macOS (ADR-0021): files are moved, never deleted, and
// come back without writing over anything.
import {
  access,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { diskChange } from "../src/activity.ts";
import { systemTrash } from "../src/trash/index.ts";
import { createLinuxTrash, parseTrashInfo, trashDate } from "../src/trash/linux.ts";
import { createMacTrash } from "../src/trash/macos.ts";
import { moveNoReplace, putBack } from "../src/trash/trash.ts";

const posix = process.platform !== "win32";
const dirs: string[] = [];
const temp = async (base = os.tmpdir()) => {
  const d = await realpath(await mkdtemp(path.join(base, "reator-trash-")));
  dirs.push(d);
  return d;
};
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
const there = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  );

describe("a move that never replaces", () => {
  it("moves, and refuses when the new name is taken", async () => {
    const d = await temp();
    const [a, b] = [path.join(d, "a"), path.join(d, "b")];
    await writeFile(a, "A");
    await moveNoReplace(a, b);
    expect(await readdir(d)).toEqual(["b"]);
    await writeFile(a, "new");
    await expect(moveNoReplace(b, a)).rejects.toMatchObject({ code: "EEXIST" });
    expect(await readFile(a, "utf8")).toBe("new");
    expect(await readFile(b, "utf8")).toBe("A");
  });
});

describe(".trashinfo", () => {
  it("reads the path (percent-encoded) and the date, and refuses anything else", () => {
    expect(
      parseTrashInfo("[Trash Info]\nPath=/m/Meu%20modelo.gguf\nDeletionDate=2026-12-21T10:20:30\n"),
    ).toEqual({
      path: "/m/Meu modelo.gguf",
      deletedAt: new Date(2026, 11, 21, 10, 20, 30).toISOString(),
    });
    expect(parseTrashInfo("Path=/m/a.gguf")).toBeNull();
    expect(parseTrashInfo("[Trash Info]\nDeletionDate=2026-12-21T10:20:30")).toBeNull();
    expect(parseTrashInfo("[Trash Info]\nPath=/m/%ZZ.gguf")).toBeNull();
    expect(trashDate(new Date(2026, 0, 2, 3, 4, 5))).toBe("2026-01-02T03:04:05");
  });
});

describe.runIf(posix)("the freedesktop trash", () => {
  const uid = process.getuid?.() ?? 0;
  /** A home and another disk, told apart by folder instead of by device. */
  async function setup() {
    const root = await temp();
    const [home, disk] = [path.join(root, "home"), path.join(root, "disk")];
    const dataHome = path.join(home, ".local", "share");
    await mkdir(path.join(home, "models"), { recursive: true });
    await mkdir(path.join(disk, "models"), { recursive: true });
    const topOf = async (p: string) =>
      (await realpath(p).catch(() => p)).startsWith(disk) ? disk : home;
    const trash = createLinuxTrash({ dataHome, uid, topOf });
    return { root, home, disk, dataHome, trash };
  }

  it("home disk: moves with its info, lists it and puts it back", async () => {
    const { home, dataHome, trash } = await setup();
    const dir = path.join(home, "models");
    const file = path.join(dir, "Meu modelo é 100%.gguf");
    await writeFile(file, "GGUF");
    await trash.recycle([file]);
    expect(await there(file)).toBe(false);
    const info = await readFile(
      path.join(dataHome, "Trash", "info", "Meu modelo é 100%.gguf.trashinfo"),
      "utf8",
    );
    expect(info).toMatch(/^\[Trash Info\]\nPath=\/.*Meu%20modelo%20%C3%A9%20100%25\.gguf\nDelet/);

    const found = await trash.recycled([dir]);
    expect(found).toMatchObject([{ original: file, sizeBytes: 4 }]);
    expect(await trash.recycled([path.join(home, "other")])).toEqual([]);

    await writeFile(file, "newer");
    await expect(trash.unrecycle(found)).rejects.toThrow(/Já existe/);
    expect(await readFile(file, "utf8")).toBe("newer");

    await rm(dir, { recursive: true });
    await trash.unrecycle(found);
    expect(await readFile(file, "utf8")).toBe("GGUF");
    expect(await readdir(path.join(dataHome, "Trash", "info"))).toEqual([]);
  });

  it("the same name twice keeps both; a leftover without info is not replaced", async () => {
    const { home, dataHome, trash } = await setup();
    const file = path.join(home, "models", "a.gguf");
    await mkdir(path.join(dataHome, "Trash", "files"), { recursive: true });
    await writeFile(path.join(dataHome, "Trash", "files", "a.gguf"), "leftover");
    for (const text of ["one", "two!"]) {
      await writeFile(file, text);
      await trash.recycle([file]);
    }
    const files = path.join(dataHome, "Trash", "files");
    expect((await readdir(files)).sort()).toEqual(["a.2.gguf", "a.3.gguf", "a.gguf"]);
    expect(await readFile(path.join(files, "a.gguf"), "utf8")).toBe("leftover");
    expect(await trash.recycled([path.dirname(file)])).toHaveLength(2);
  });

  it("another disk: its own trash, private, with a path relative to the disk's top", async () => {
    const { disk, dataHome, trash } = await setup();
    const file = path.join(disk, "models", "a.gguf");
    await writeFile(file, "GGUF");
    await trash.recycle([file]);
    const own = path.join(disk, `.Trash-${uid}`);
    expect((await lstat(own)).mode & 0o777).toBe(0o700);
    expect(await readFile(path.join(own, "info", "a.gguf.trashinfo"), "utf8")).toContain(
      "Path=models/a.gguf\n",
    );
    expect(await there(path.join(dataHome, "Trash"))).toBe(false);
    const found = await trash.recycled([path.dirname(file)]);
    await trash.unrecycle(found);
    expect(await readFile(file, "utf8")).toBe("GGUF");
  });

  it("uses the disk's shared .Trash only when it is sticky", async () => {
    const { disk, trash } = await setup();
    const file = path.join(disk, "models", "a.gguf");
    const shared = path.join(disk, ".Trash");
    await mkdir(shared);
    await writeFile(file, "1");
    await trash.recycle([file]);
    expect(await readdir(shared)).toEqual([]);
    await chmod(shared, 0o1777);
    await writeFile(file, "2");
    await trash.recycle([file]);
    expect(await readdir(path.join(shared, String(uid), "files"))).toEqual(["a.gguf"]);
    expect(await trash.recycled([path.dirname(file)])).toHaveLength(2);
  });

  it("a trash that is a link is refused, and a split model never goes halfway", async () => {
    const { root, home, disk, trash } = await setup();
    const elsewhere = path.join(root, "elsewhere");
    await mkdir(elsewhere);
    await symlink(elsewhere, path.join(disk, `.Trash-${uid}`));
    const first = path.join(home, "models", "Big-00001-of-00002.gguf");
    const second = path.join(disk, "models", "Big-00002-of-00002.gguf");
    await writeFile(first, "1");
    await writeFile(second, "2");
    await expect(trash.recycle([first, second])).rejects.toThrow(/nada foi apagado/);
    expect(await readFile(first, "utf8")).toBe("1");
    expect(await readFile(second, "utf8")).toBe("2");
    expect(await readdir(elsewhere)).toEqual([]);
    expect(await trash.recycled([path.dirname(first)])).toEqual([]);
  });

  it("a model folder reached through a link still finds its files", async () => {
    const { home, disk, trash } = await setup();
    const link = path.join(home, "linked");
    await symlink(path.join(disk, "models"), link);
    const file = path.join(link, "a.gguf");
    await writeFile(file, "GGUF");
    await trash.recycle([file]);
    const found = await trash.recycled([link]);
    expect(found.map((f) => f.original)).toEqual([file]);
    await trash.unrecycle(found);
    expect(await readFile(file, "utf8")).toBe("GGUF");
  });

  it("puts back only from a trash", async () => {
    const { home, trash } = await setup();
    const evil = path.join(home, "evil.gguf");
    await writeFile(evil, "x");
    const original = path.join(home, "models", "a.gguf");
    await expect(
      trash.unrecycle([{ original, binPath: evil, sizeBytes: 1, deletedAt: "" }]),
    ).rejects.toThrow(/Não é um arquivo de modelo/);
  });
});

describe.runIf(process.platform === "linux" && !!process.env.CI)("a real second disk", () => {
  it("/dev/shm gets its own trash, and the file comes back", async () => {
    const dir = await temp("/dev/shm");
    const own = `/dev/shm/.Trash-${process.getuid!()}`;
    const file = path.join(dir, "a.gguf");
    await writeFile(file, "GGUF");
    const trash = systemTrash({ dataHome: await temp() });
    await trash.recycle([file]);
    const found = await trash.recycled([dir]);
    expect(found).toHaveLength(1);
    expect(found[0]!.binPath.startsWith(own)).toBe(true);
    await trash.unrecycle(found);
    expect(await readFile(file, "utf8")).toBe("GGUF");
  });
});

describe("the macOS trash", () => {
  async function setup(over: Partial<Parameters<typeof createMacTrash>[0]> = {}) {
    const root = await temp();
    const [models, bin] = [path.join(root, "models"), path.join(root, "bin")];
    await mkdir(models);
    await mkdir(bin);
    let n = 0;
    const trashItem = async (f: string) => {
      const to = path.join(bin, `${++n}-${path.basename(f)}`);
      await moveNoReplace(f, to);
      return to;
    };
    const stateFile = path.join(root, "data", "trash.json");
    const make = () => createMacTrash({ stateFile, trashItem, ...over });
    return { models, bin, stateFile, make, trash: make() };
  }

  it("notes where each file went, survives a restart and puts it back", async () => {
    const { models, bin, stateFile, make, trash } = await setup();
    const file = path.join(models, "a.gguf");
    await writeFile(file, "GGUF");
    await trash.recycle([file]);
    const again = make();
    const found = await again.recycled([models]);
    expect(found).toMatchObject([{ original: file, sizeBytes: 4 }]);
    await writeFile(file, "newer");
    await expect(again.unrecycle(found)).rejects.toThrow(/Já existe/);
    await rm(file);
    await again.unrecycle(found);
    expect(await readFile(file, "utf8")).toBe("GGUF");
    expect(await readdir(bin)).toEqual([]);
    expect(JSON.parse(await readFile(stateFile, "utf8"))).toEqual([]);
  });

  it("forgets what the user emptied, or another file under the same name", async () => {
    const { models, bin, trash } = await setup();
    for (const name of ["a.gguf", "b.gguf"]) await writeFile(path.join(models, name), "GGUF");
    await trash.recycle([path.join(models, "a.gguf"), path.join(models, "b.gguf")]);
    await rm(path.join(bin, "1-a.gguf"));
    await writeFile(path.join(bin, "2-b.gguf"), "something else");
    expect(await trash.recycled([models])).toEqual([]);
  });

  it("when the system won't let a file out, says how and stops offering it", async () => {
    const { models, trash, bin } = await setup({
      putBack: () => Promise.reject(Object.assign(new Error("no"), { code: "EPERM" })),
    });
    const file = path.join(models, "a.gguf");
    await writeFile(file, "GGUF");
    await trash.recycle([file]);
    const found = await trash.recycled([models]);
    await expect(trash.unrecycle(found)).rejects.toThrow(/Colocar de volta/);
    expect(await trash.recycled([models])).toEqual([]);
    expect(await readdir(bin)).toEqual(["1-a.gguf"]);
  });

  it("a split model that can't go whole comes back whole", async () => {
    let calls = 0;
    const root = await temp();
    const { models, trash } = await setup({
      trashItem: async (f) => {
        if (++calls === 2) throw new Error("disk full");
        const to = path.join(root, path.basename(f));
        await moveNoReplace(f, to);
        return to;
      },
      putBack,
    });
    const parts = ["Big-00001-of-00002.gguf", "Big-00002-of-00002.gguf"];
    for (const p of parts) await writeFile(path.join(models, p), p);
    await expect(trash.recycle(parts.map((p) => path.join(models, p)))).rejects.toThrow(
      "disk full",
    );
    expect((await readdir(models)).sort()).toEqual(parts);
    expect(await trash.recycled([models])).toEqual([]);
  });

  it("puts back only what the Reator put there", async () => {
    const { models, trash } = await setup();
    const original = path.join(models, "a.gguf");
    await expect(
      trash.unrecycle([
        { original, binPath: path.join(models, "b.gguf"), sizeBytes: 1, deletedAt: "" },
      ]),
    ).rejects.toThrow(/Não é um arquivo de modelo/);
  });
});

// Only in CI: it uses this user's own Trash.
describe.runIf(process.platform === "darwin" && !!process.env.CI)("the Mac's own Trash", () => {
  it("takes a file and gives it back", async () => {
    const dir = await temp(os.homedir());
    const file = path.join(dir, 'Meu "modelo" é 100%.gguf');
    await writeFile(file, "GGUF");
    const trash = systemTrash({ stateFile: path.join(dir, "state", "trash.json") });
    await trash.recycle([file]);
    expect(await there(file)).toBe(false);
    const found = await trash.recycled([dir]);
    expect(found).toHaveLength(1);
    expect(found[0]!.binPath).toContain("/.Trash/");
    await trash.unrecycle(found);
    expect(await readFile(file, "utf8")).toBe("GGUF");
  });
});

describe("the trash in the system's words", () => {
  it("the Histórico says Lixo on macOS", () => {
    const r = { kind: "recovered", how: "recycle", runtimeId: "l", modelId: "a", sizeBytes: null };
    expect(diskChange(r as never).text).toBe("a recuperado da Lixeira");
    expect(diskChange(r as never, { name: "Lixo", gender: "m" }).text).toBe("a recuperado do Lixo");
  });
});

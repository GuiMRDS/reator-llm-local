import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFileSettingsStore } from "../src/settings.ts";

describe("settings.json (ADR-0011)", () => {
  let dir = "";
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const file = async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "settings-"));
    return path.join(dir, "settings.json");
  };

  const GW_OFF = { enabled: false, allowLoad: false };
  const LC = { serverPath: null, modelDirs: [] };
  const CTX = { ollama: null, lmstudio: null };
  const UPD = { check: null, skipped: null };
  const OFF = {
    mcp: { level: "off" },
    gateway: GW_OFF,
    llamacpp: LC,
    context: CTX,
    updates: UPD,
    language: null,
  };

  it("starts with the MCP off when there is no file or it is broken", async () => {
    const f = await file();
    expect(await createFileSettingsStore(f).load()).toEqual(OFF);
    await writeFile(f, "{not json");
    expect(await createFileSettingsStore(f).load()).toEqual(OFF);
    await writeFile(f, JSON.stringify({ mcp: { level: "admin" } }));
    expect(await createFileSettingsStore(f).load()).toEqual(OFF);
  });

  it("reads the ADR-0011 file ({ enabled }) as read-only or off (ADR-0012)", async () => {
    const f = await file();
    await writeFile(f, JSON.stringify({ mcp: { enabled: true } }));
    expect(await createFileSettingsStore(f).load()).toEqual({
      mcp: { level: "read" },
      gateway: GW_OFF,
      llamacpp: LC,
      context: CTX,
      updates: UPD,
      language: null,
    });
    await writeFile(f, JSON.stringify({ mcp: { enabled: false } }));
    expect(await createFileSettingsStore(f).load()).toEqual(OFF);
  });

  it("saves and loads, also a file written with a BOM", async () => {
    const f = await file();
    const saved = {
      mcp: { level: "control" as const },
      gateway: { enabled: true, allowLoad: false },
      llamacpp: { serverPath: null, modelDirs: [] },
      context: { ollama: 8192, lmstudio: null },
      updates: { check: "auto" as const, skipped: "1.1.1" },
      language: "en" as const,
    };
    await createFileSettingsStore(f).save(saved);
    expect(JSON.parse(await readFile(f, "utf8"))).toEqual(saved);
    await writeFile(f, String.fromCharCode(0xfeff) + JSON.stringify({ mcp: { level: "read" } }));
    expect(await createFileSettingsStore(f).load()).toEqual({
      mcp: { level: "read" },
      gateway: GW_OFF,
      llamacpp: LC,
      context: CTX,
      updates: UPD,
      language: null,
    });
  });
});

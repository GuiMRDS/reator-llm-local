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

  it("starts with the MCP off when there is no file or it is broken", async () => {
    const f = await file();
    expect(await createFileSettingsStore(f).load()).toEqual({ mcp: { enabled: false } });
    await writeFile(f, "{not json");
    expect(await createFileSettingsStore(f).load()).toEqual({ mcp: { enabled: false } });
    await writeFile(f, JSON.stringify({ mcp: { enabled: "yes" } }));
    expect(await createFileSettingsStore(f).load()).toEqual({ mcp: { enabled: false } });
  });

  it("saves and loads, also a file written with a BOM", async () => {
    const f = await file();
    await createFileSettingsStore(f).save({ mcp: { enabled: true } });
    expect(JSON.parse(await readFile(f, "utf8"))).toEqual({ mcp: { enabled: true } });
    await writeFile(f, String.fromCharCode(0xfeff) + JSON.stringify({ mcp: { enabled: true } }));
    expect(await createFileSettingsStore(f).load()).toEqual({ mcp: { enabled: true } });
  });
});

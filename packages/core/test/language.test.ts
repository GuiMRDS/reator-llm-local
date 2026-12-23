import { afterEach, describe, expect, it } from "vitest";
import {
  AssistantQuery,
  formatNumber,
  languageFor,
  setLanguage,
  SettingsPatch,
  tr,
} from "@reator-llm-local/shared";
import { agentActionText, diskChange, queryText } from "../src/activity.ts";
import { createPlatform } from "../src/platform.ts";
import { inTrash } from "../src/trash/index.ts";

const host = (platform: NodeJS.Platform) =>
  createPlatform({ platform, env: {}, home: "/home/u", tmp: "/tmp", readdir: () => [] }).host;

describe("the app's language (ADR-0023)", () => {
  afterEach(() => setLanguage("pt-BR"));

  it("is Portuguese for a system in Portuguese, English for any other", () => {
    expect(["pt-BR", "pt-PT", "pt"].map(languageFor)).toEqual(["pt-BR", "pt-BR", "pt-BR"]);
    expect(["en-US", "es-ES", "ptx", "", null, undefined].map(languageFor)).toEqual(
      Array(6).fill("en"),
    );
  });

  it("writes texts and numbers in the current language", () => {
    expect([tr("Ligado", "On"), formatNumber(164716), formatNumber(5.25, 1)]).toEqual([
      "Ligado",
      "164.716",
      "5,3",
    ]);
    setLanguage("en");
    expect([tr("Ligado", "On"), formatNumber(164716), formatNumber(5.25, 1)]).toEqual([
      "On",
      "164,716",
      "5.3",
    ]);
  });

  it("changes the texts of objects made before the switch", () => {
    const [windows, mac] = [host("win32"), host("darwin")];
    expect(inTrash(windows.trash)).toBe("na Lixeira");
    expect(inTrash(mac.trash)).toBe("no Lixo");
    setLanguage("en");
    expect(inTrash(windows.trash)).toBe("in the Recycle Bin");
    // What the web receives is plain JSON: the getters must survive it.
    expect(JSON.parse(JSON.stringify(mac)).trash).toEqual({
      name: "Trash",
      gender: "m",
      of: "macOS",
    });
  });

  it("explains a refused value in the language of the moment it is refused", () => {
    const why = () => SettingsPatch.safeParse({ context: { ollama: 1 } }).error?.issues[0]?.message;
    expect(why()).toBe("Contexto mínimo: 2.048 tokens.");
    setLanguage("en");
    expect(why()).toBe("Minimum context: 2,048 tokens.");
    expect(AssistantQuery.safeParse({ modelId: "" }).error?.issues[0]?.message).toBe(
      "Say which model.",
    );
  });

  it("records the Histórico in English", () => {
    setLanguage("en");
    const gone = { kind: "recovered", how: "recycle", runtimeId: "llamacpp" } as const;
    expect(diskChange({ ...gone, modelId: "x.gguf", sizeBytes: 5.2 * 1024 ** 3 }).text).toBe(
      "x.gguf recovered from the Recycle Bin · 5.2 GB",
    );
    expect(agentActionText("Cursor", "load a:1b")).toBe("Cursor asked: load a:1b");
    expect(queryText({ client: "Cursor", tools: ["get_status"], calls: 2, since: "" })).toBe(
      "Cursor queried via MCP · get_status · 2 calls",
    );
  });
});

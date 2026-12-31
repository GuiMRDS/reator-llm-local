import { readFileSync } from "node:fs";
import type { LoginItemSettings, Settings } from "electron";
import { describe, expect, it, vi } from "vitest";
import {
  canStartWithWindows,
  ENTRY,
  setStartWithWindows,
  startsWithWindows,
} from "../src/startup.ts";

const EXE = "C:\\Users\\Ana Lima\\AppData\\Local\\Programs\\Reator LLM Local\\Reator LLM Local.exe";

function fakeApp(items: { name: string; enabled: boolean }[]) {
  const set = vi.fn((_: Settings) => {});
  return {
    set,
    app: {
      getLoginItemSettings: () => ({ launchItems: items }) as unknown as LoginItemSettings,
      setLoginItemSettings: set,
    },
  };
}

describe("Iniciar com o Windows (ADR-0007)", () => {
  it("is offered only by the installed Windows app", () => {
    expect(canStartWithWindows("win32", true, {})).toBe(true);
    expect(canStartWithWindows("win32", true, { PORTABLE_EXECUTABLE_FILE: "D:\\r.exe" })).toBe(
      false,
    );
    expect(canStartWithWindows("win32", false, {})).toBe(false);
    expect(canStartWithWindows("linux", true, {})).toBe(false);
    expect(canStartWithWindows("darwin", true, {})).toBe(false);
  });

  it("is off until asked, and off when the Task Manager switched it off", () => {
    expect(startsWithWindows(fakeApp([]).app, EXE)).toBe(false);
    expect(startsWithWindows(fakeApp([{ name: ENTRY, enabled: true }]).app, EXE)).toBe(true);
    expect(startsWithWindows(fakeApp([{ name: ENTRY, enabled: false }]).app, EXE)).toBe(false);
    expect(startsWithWindows(fakeApp([{ name: "other", enabled: true }]).app, EXE)).toBe(false);
  });

  it("opens in the tray, and reading it never writes", () => {
    const { app, set } = fakeApp([{ name: ENTRY, enabled: false }]);
    startsWithWindows(app, EXE);
    expect(set).not.toHaveBeenCalled();
    setStartWithWindows(app, EXE, true);
    expect(set).toHaveBeenCalledExactlyOnceWith({
      openAtLogin: true,
      name: ENTRY,
      path: EXE,
      args: ["--hidden"],
    });
  });

  it("the uninstaller removes the same entry", () => {
    const nsh = readFileSync(new URL("../build/installer.nsh", import.meta.url), "utf8");
    expect(nsh.match(new RegExp(`DeleteRegValue HKCU .* "${ENTRY}"`, "g"))).toHaveLength(2);
  });
});

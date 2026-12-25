// What the shell does differently on each system (ADR-0022).
import { describe, expect, it } from "vitest";
import { isNewer } from "@reator-llm-local/core/updates";
import { daemonEnv, frameOf, hasTrayHost } from "../src/system.ts";

describe("the shell on each system", () => {
  it("knows where the window's buttons are", () => {
    expect(frameOf("win32")).toBe("right");
    expect(frameOf("darwin")).toBe("left");
    expect(frameOf("linux")).toBe("native");
  });

  it("takes the AppImage's own folders out of what the Daemon and the Runtimes get", () => {
    const dir = "/tmp/.mount_ReatorX";
    expect(
      daemonEnv({
        APPDIR: dir,
        APPIMAGE: "/home/u/Reator.AppImage",
        PATH: `${dir}:${dir}/usr/sbin:/usr/bin:/bin`,
        LD_LIBRARY_PATH: `${dir}/usr/lib`,
        XDG_DATA_DIRS: `${dir}/usr/share/:/usr/share`,
        HOME: "/home/u",
        OTHER: "/tmp/.mount_ReatorXY/bin",
      }),
    ).toEqual({
      PATH: "/usr/bin:/bin",
      XDG_DATA_DIRS: "/usr/share",
      HOME: "/home/u",
      OTHER: "/tmp/.mount_ReatorXY/bin",
    });
  });

  it("changes nothing outside an AppImage", () => {
    expect(daemonEnv({ Path: "C:\\Windows", EMPTY: "", GONE: undefined })).toEqual({
      Path: "C:\\Windows",
      EMPTY: "",
    });
  });

  it("asks the desktop whether it shows tray icons; no answer is no", async () => {
    expect(await hasTrayHost(async () => "(true,)\n")).toBe(true);
    expect(await hasTrayHost(async () => "(false,)\n")).toBe(false);
    expect(await hasTrayHost(() => Promise.reject(new Error("ENOENT")))).toBe(false);
  });

  it("compares versions by number, a pre-release before its version", () => {
    expect(isNewer("2.0.1", "2.0.0")).toBe(true);
    expect(isNewer("v2.10.0", "2.9.9")).toBe(true);
    expect(isNewer("2.0.0", "2.0.0")).toBe(false);
    expect(isNewer("1.9.9", "2.0.0")).toBe(false);
    expect(isNewer("2.0.0", "2.0.0-rc.1")).toBe(true);
    expect(isNewer("2.0.0-rc.1", "2.0.0")).toBe(false);
  });
});

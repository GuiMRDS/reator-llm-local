// Linux and macOS processes and services (ADR-0019): the parsers, from the systems' own text.
import { describe, expect, it } from "vitest";
import {
  argv0Of,
  parseLaunchctlList,
  parsePsComm,
  procExe,
  serviceFromCgroup,
  serviceFromLaunchdLabel,
} from "../src/unix-processes.ts";

describe("systemd units from /proc/<pid>/cgroup", () => {
  it("a system service (Ollama's install script)", () => {
    expect(serviceFromCgroup("0::/system.slice/ollama.service\n")).toEqual({
      manager: "systemd",
      name: "ollama.service",
    });
  });

  it("a user service (systemctl --user)", () => {
    expect(
      serviceFromCgroup(
        "0::/user.slice/user-1000.slice/user@1000.service/app.slice/ollama.service\n",
      ),
    ).toEqual({ manager: "systemd-user", name: "ollama.service" });
  });

  it("cgroup v1: the systemd hierarchy", () => {
    const v1 = [
      "12:cpuset:/",
      "11:memory:/system.slice/ollama.service",
      "1:name=systemd:/system.slice/ollama.service",
    ].join("\n");
    expect(serviceFromCgroup(v1)).toEqual({ manager: "systemd", name: "ollama.service" });
  });

  it("started from a terminal or a desktop menu: a scope, not a service", () => {
    for (const p of [
      "0::/user.slice/user-1000.slice/session-2.scope",
      "0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-org.gnome.Terminal.slice/vte-spawn-1.scope",
      "0::/user.slice/user-1000.slice/user@1000.service",
      "0::/",
      "",
    ]) {
      expect(serviceFromCgroup(p)).toBeNull();
    }
  });
});

describe("launchd agents", () => {
  const list = [
    "PID\tStatus\tLabel",
    "-\t0\tcom.apple.SafariHistoryServiceAgent",
    "812\t0\thomebrew.mxcl.ollama",
    "640\t0\tapplication.com.electron.ollama.12345.12350",
  ].join("\n");

  it("reads pid → label, skipping agents that aren't running", () => {
    const m = parseLaunchctlList(list);
    expect(m.get(812)).toBe("homebrew.mxcl.ollama");
    expect(m.get(640)).toBe("application.com.electron.ollama.12345.12350");
    expect(m.size).toBe(2);
  });

  it("brew services is a service; an app opened from the Finder is not", () => {
    expect(serviceFromLaunchdLabel("homebrew.mxcl.ollama")).toEqual({
      manager: "launchd",
      name: "homebrew.mxcl.ollama",
    });
    expect(serviceFromLaunchdLabel("application.com.electron.ollama.1.2")).toBeNull();
    expect(serviceFromLaunchdLabel(undefined)).toBeNull();
  });
});

describe("which executable a process runs", () => {
  it("macOS ps: full paths only", () => {
    expect(
      parsePsComm(
        "  1 /sbin/launchd\n812 /opt/homebrew/Cellar/ollama/0.32.0/bin/ollama\n 90 (kernel_task)\n",
      ),
    ).toEqual([
      { pid: 1, exe: "/sbin/launchd", argv0: "/sbin/launchd" },
      {
        pid: 812,
        exe: "/opt/homebrew/Cellar/ollama/0.32.0/bin/ollama",
        argv0: "/opt/homebrew/Cellar/ollama/0.32.0/bin/ollama",
      },
      { pid: 90, exe: null, argv0: null },
    ]);
  });

  it("Linux: a binary replaced while running, and the command's first word", () => {
    expect(procExe("/usr/local/bin/ollama (deleted)")).toBe("/usr/local/bin/ollama");
    expect(argv0Of("/usr/local/bin/ollama\0serve\0")).toBe("/usr/local/bin/ollama");
    expect(argv0Of("ollama\0serve\0")).toBeNull();
  });
});

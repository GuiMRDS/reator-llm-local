/**
 * Platform (ADR-0019): what differs between Windows, Linux and macOS outside metrics and
 * processes: where the app keeps its data and the Runtimes' logs, where each Runtime is
 * installed, the names of their processes, and the words the web shows about the system.
 * Built once by the Daemon; nothing else asks which system it runs on.
 */
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import type { HostInfo } from "@reator-llm-local/shared";
import { caseInsensitivePaths } from "./paths.ts";
import { tr } from "@reator-llm-local/shared";

export type OsId = "windows" | "linux" | "macos";

export interface Platform {
  os: OsId;
  /** Folder that holds the app's data folder (`reator-llm-local` inside it). */
  dataBase: string;
  /** Where the Runtimes the Reator starts write their stdout and stderr. */
  logDir: string;
  ollama: {
    /** Candidate paths of the `ollama` executable, known places first, then PATH. */
    executables: string[];
    /** Other Ollama executables the Reator may end: the tray / menu bar app (none on Linux). */
    companions: string[];
    modelsDir: string;
  };
  lmstudio: { executables: string[]; modelsDir: string };
  llamacpp: { executables: string[] };
  /** CPU and GPU share one memory (Apple Silicon): there is no VRAM apart (ADR-0020). */
  unifiedMemory: boolean;
  host: HostInfo;
}

export interface PlatformInputs {
  platform: NodeJS.Platform;
  /** process.arch; tests may leave it out. */
  arch?: string;
  env: Record<string, string | undefined>;
  home: string;
  /** The system's temp folder (os.tmpdir()). */
  tmp: string;
  /** Tests replace the file system. */
  exists?: (p: string) => boolean;
  readdir?: (dir: string) => string[];
}

export const osOf = (platform: NodeJS.Platform): OsId =>
  platform === "win32" ? "windows" : platform === "darwin" ? "macos" : "linux";

const readdirSafe = (dir: string) => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

const WINDOWS_HOST: HostInfo = {
  trash: {
    get name() {
      return tr("Lixeira", "Recycle Bin");
    },
    gender: "f",
    get of() {
      return tr("do Windows", "Windows");
    },
  },
  llamacpp: {
    install: "winget install ggml.llamacpp",
    get searchHint() {
      return tr(
        "vazio = procurar no PATH e na pasta do winget",
        "empty = look in the PATH and in the winget folder",
      );
    },
    signedBuild: {
      get note() {
        return tr(
          "Se o Windows bloquear o build (Controle Inteligente de Aplicativos), aponte um build assinado, como o do LM Studio:",
          "If Windows blocks the build (Smart App Control), point to a signed one, such as LM Studio's:",
        );
      },
      example:
        "%USERPROFILE%\\.lmstudio\\extensions\\backends\\llama.cpp-win-x86_64-vulkan-avx2-<version>\\llama-server.exe",
    },
  },
  claudeDesktopConfig: "%APPDATA%\\Claude\\claude_desktop_config.json",
  pathsIgnoreCase: caseInsensitivePaths("win32"),
};

const LINUX_HOST: HostInfo = {
  trash: {
    get name() {
      return tr("Lixeira", "Trash");
    },
    gender: "f",
    of: null,
  },
  llamacpp: {
    install: "brew install llama.cpp",
    get searchHint() {
      return tr(
        "vazio = procurar no PATH e no Homebrew",
        "empty = look in the PATH and in Homebrew",
      );
    },
    signedBuild: null,
  },
  // Claude Desktop has no Linux version.
  claudeDesktopConfig: null,
  pathsIgnoreCase: caseInsensitivePaths("linux"),
};

const MACOS_HOST: HostInfo = {
  trash: {
    get name() {
      return tr("Lixo", "Trash");
    },
    gender: "m",
    get of() {
      return tr("do macOS", "macOS");
    },
  },
  llamacpp: {
    install: "brew install llama.cpp",
    get searchHint() {
      return tr(
        "vazio = procurar no PATH e no Homebrew",
        "empty = look in the PATH and in Homebrew",
      );
    },
    signedBuild: null,
  },
  claudeDesktopConfig: "~/Library/Application Support/Claude/claude_desktop_config.json",
  pathsIgnoreCase: caseInsensitivePaths("darwin"),
};

/** An absolute folder from an XDG variable, else the default (the spec ignores relative ones). */
function xdg(p: typeof path.posix, value: string | undefined, fallback: string): string {
  return value && p.isAbsolute(value) ? value : fallback;
}

export function createPlatform(i: PlatformInputs): Platform {
  const os = osOf(i.platform);
  const p = os === "windows" ? path.win32 : path.posix;
  const exists = i.exists ?? existsSync;
  const readdir = i.readdir ?? readdirSafe;
  const exe = (name: string) => (os === "windows" ? `${name}.exe` : name);

  /** Known install locations first, then every PATH entry; each path once. */
  const candidates = (known: string[], name: string): string[] => {
    const fromPath = (i.env.PATH ?? i.env.Path ?? "")
      .split(os === "windows" ? ";" : ":")
      .filter(Boolean)
      .map((dir) => p.join(dir, exe(name)));
    return [...new Set([...known, ...fromPath].map((f) => p.resolve(f)))];
  };

  if (os === "windows") {
    const localAppData = i.env.LOCALAPPDATA ?? p.join(i.home, "AppData", "Local");
    const ollama = candidates([p.join(localAppData, "Programs", "Ollama", "ollama.exe")], "ollama");
    // llama.cpp from winget (`winget install ggml.llamacpp`): the Links folder, and the package
    // folder winget puts on the user's PATH, which a running shell doesn't see yet.
    const winget = p.join(localAppData, "Microsoft", "WinGet");
    return {
      os,
      dataBase: localAppData,
      logDir: p.join(i.tmp, "reator-llm-local"),
      ollama: {
        executables: ollama,
        companions: ollama.map((f) => p.join(p.dirname(f), "ollama app.exe")),
        modelsDir: i.env.OLLAMA_MODELS ?? p.join(i.home, ".ollama", "models"),
      },
      lmstudio: {
        executables: candidates([p.join(i.home, ".lmstudio", "bin", "lms.exe")], "lms"),
        modelsDir: p.join(i.home, ".lmstudio", "models"),
      },
      llamacpp: {
        executables: candidates(
          [
            p.join(winget, "Links", "llama-server.exe"),
            ...readdir(p.join(winget, "Packages"))
              .filter((d) => d.toLowerCase().startsWith("ggml.llamacpp_"))
              .map((d) => p.join(winget, "Packages", d, "llama-server.exe")),
          ],
          "llama-server",
        ),
      },
      unifiedMemory: false,
      host: WINDOWS_HOST,
    };
  }

  // Homebrew's folders are listed by hand: an app opened from the Finder or a desktop menu
  // gets a short PATH without them.
  const brew =
    os === "macos"
      ? ["/opt/homebrew/bin", "/usr/local/bin"]
      : ["/home/linuxbrew/.linuxbrew/bin", p.join(i.home, ".linuxbrew", "bin")];
  const userBin = p.join(i.home, ".local", "bin");
  const lmstudio = {
    executables: candidates([p.join(i.home, ".lmstudio", "bin", "lms")], "lms"),
    modelsDir: p.join(i.home, ".lmstudio", "models"),
  };

  if (os === "macos") {
    // Ollama.app keeps its command-line tool inside the bundle and runs from /Applications or
    // ~/Applications; the menu bar app is the bundle's own executable.
    const apps = ["/Applications", p.join(i.home, "Applications")].map((d) =>
      p.join(d, "Ollama.app"),
    );
    return {
      os,
      dataBase: p.join(i.home, "Library", "Application Support"),
      logDir: p.join(i.home, "Library", "Logs", "reator-llm-local"),
      ollama: {
        executables: candidates(
          [
            ...apps.map((a) => p.join(a, "Contents", "Resources", "ollama")),
            ...brew.map((d) => p.join(d, "ollama")),
          ],
          "ollama",
        ),
        companions: apps.map((a) => p.join(a, "Contents", "MacOS", "Ollama")),
        modelsDir: i.env.OLLAMA_MODELS ?? p.join(i.home, ".ollama", "models"),
      },
      lmstudio,
      llamacpp: {
        executables: candidates(
          brew.map((d) => p.join(d, "llama-server")),
          "llama-server",
        ),
      },
      unifiedMemory: i.arch === "arm64",
      host: MACOS_HOST,
    };
  }

  // Linux. Ollama's install script puts the binary in /usr/local/bin and runs it as the
  // `ollama` user, whose models live in /usr/share/ollama/.ollama/models.
  const ownModels = p.join(i.home, ".ollama", "models");
  const serviceModels = "/usr/share/ollama/.ollama/models";
  return {
    os,
    dataBase: xdg(p, i.env.XDG_DATA_HOME, p.join(i.home, ".local", "share")),
    logDir: p.join(
      xdg(p, i.env.XDG_STATE_HOME, p.join(i.home, ".local", "state")),
      "reator-llm-local",
      "logs",
    ),
    ollama: {
      executables: candidates(
        ["/usr/local/bin/ollama", "/usr/bin/ollama", p.join(userBin, "ollama")],
        "ollama",
      ),
      companions: [],
      modelsDir:
        i.env.OLLAMA_MODELS ??
        (!exists(ownModels) && exists(serviceModels) ? serviceModels : ownModels),
    },
    lmstudio,
    llamacpp: {
      executables: candidates(
        [...brew, "/usr/local/bin", "/usr/bin", userBin].map((d) => p.join(d, "llama-server")),
        "llama-server",
      ),
    },
    unifiedMemory: false,
    host: LINUX_HOST,
  };
}

// Clean-machine test of the Linux and macOS packages (ADR-0022), for a fresh CI runner only: it
// installs software, uses the runner's sudo and creates a system service. The app itself never
// uses sudo. The Windows counterpart is installer-smoke.ps1.
//
//   node scripts/packages-smoke.mjs --dir release --out smoke-out [--ollama]
import { execFileSync, spawn } from "node:child_process";
import console from "node:console";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { API, DEBUG_PORT, page, waitFor } from "./lib/desktop-page.mjs";

const { values: a } = parseArgs({
  options: {
    dir: { type: "string", default: "release" },
    out: { type: "string", default: "smoke-out" },
    ollama: { type: "boolean", default: false },
  },
});
if (!process.env.CI) throw new Error("only for a CI runner: it changes the whole machine");

const LINUX = process.platform === "linux";
const HOME = os.homedir();
const NAME = "Reator LLM Local";
const MODEL = "qwen3:0.6b";
const DATA = LINUX
  ? path.join(HOME, ".local/share/reator-llm-local")
  : path.join(HOME, "Library/Application Support/reator-llm-local");
const EXE = LINUX
  ? `/opt/${NAME}/reator-llm-local`
  : `/Applications/${NAME}.app/Contents/MacOS/${NAME}`;
const dir = path.resolve(a.dir);
const out = path.resolve(a.out);
mkdirSync(out, { recursive: true });

/** Something this runner can't check: said in the table, and not a failure. */
class Skip extends Error {}
const results = [];
let ok = true;
/** After a failure the next steps would only repeat it: they are skipped, and say so. */
async function step(name, body) {
  let r;
  if (!ok) r = { result: "SKIP", detail: "an earlier step failed" };
  else {
    try {
      r = { result: "PASS", detail: String((await body()) ?? "") };
    } catch (err) {
      const skip = err instanceof Skip;
      if (!skip) ok = false;
      r = {
        result: skip ? "SKIP" : "FAIL",
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  }
  results.push({ name, ...r });
  console.log(`[${r.result}] ${name} - ${r.detail}`);
}

const run = (file, args, opts = {}) =>
  execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...opts });
const sudo = (...args) => run("sudo", args);
const tryRun = (file, args) => {
  try {
    return run(file, args, { stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return "";
  }
};
const packageFile = (end) => {
  const f = readdirSync(dir).find((x) => x.endsWith(end));
  if (!f) throw new Error(`no *${end} in ${dir}`);
  return path.join(dir, f);
};

const json = async (url) => {
  try {
    return await (await fetch(url, { signal: AbortSignal.timeout(3000) })).json();
  } catch {
    return null;
  }
};
const health = () => json(`${API}/api/health`);
const ollamaState = async () =>
  (await json(`${API}/api/snapshot`))?.runtimes.find((r) => r.id === "ollama");
const ollamaAnswers = async () => (await json("http://127.0.0.1:11434/api/version")) !== null;
async function post(p, body) {
  const res = await fetch(`${API}${p}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, text: await res.text() };
}
async function act(action) {
  const r = await post("/api/actions", action);
  if (r.status !== 200) throw new Error(`${action.kind}: ${r.status} ${r.text}`);
}

let app = null;
let runs = 0;
function launch(file, env = {}) {
  const log = path.join(out, `app-${++runs}.log`);
  const fd = openSync(log, "w");
  app = spawn(file, [`--remote-debugging-port=${DEBUG_PORT}`], {
    detached: true,
    stdio: ["ignore", fd, fd],
    env: { ...process.env, ...env },
  });
  app.on("error", (e) => console.error(e.message));
  return log;
}
async function openApp(file = EXE) {
  launch(file);
  const h = await waitFor(async () => (await health()) ?? false, 90, "the Daemon");
  if (h.app !== "reator-llm-local") throw new Error("something else answers on the port");
  const p = await waitFor(() => page().catch(() => null), 60, "the window");
  await p.waitFor(`!!document.querySelector('[role=tab]')`, 30);
  return { h, p };
}
/** What the system sends an app to close it; it quits as with "Sair". */
async function quitApp() {
  const ended = new Promise((r) => app.once("exit", r));
  app.kill("SIGTERM");
  await waitFor(async () => (await health()) === null, 20, "the Daemon to stop with the app");
  await Promise.race([
    ended,
    sleep(10_000).then(() => Promise.reject(new Error("app still open"))),
  ]);
}

const screen = (name) =>
  LINUX
    ? tryRun("import", ["-window", "root", path.join(out, `${name}.png`)])
    : tryRun("screencapture", ["-x", path.join(out, `${name}.png`)]);

async function tabShots(p, prefix) {
  const tabs = await p.evaluate(
    `[...document.querySelectorAll('[role=tablist]')][0].querySelectorAll('[role=tab]').length`,
  );
  for (let i = 0; i < tabs; i++) {
    await p.evaluate(
      `document.querySelector('[role=tablist]').querySelectorAll('[role=tab]')[${i}].click()`,
    );
    await sleep(1500);
    await p.shot(path.join(out, `${prefix}-${i + 1}.png`));
  }
  await p.evaluate(`document.querySelector('[role=tab]').click()`);
  return tabs;
}

if (await health()) throw new Error(`a Daemon already answers on ${API}`);

await step("Install", async () => {
  if (LINUX) {
    sudo("apt-get", "install", "-y", packageFile(".deb"));
    if (!existsSync("/usr/share/applications/reator-llm-local.desktop")) {
      throw new Error("no menu entry");
    }
    const entry = readFileSync("/usr/share/applications/reator-llm-local.desktop", "utf8");
    if (entry.includes("--no-sandbox")) throw new Error("the menu entry drops the sandbox");
    return ".deb installed, menu entry present";
  }
  const archs = [];
  for (const arch of ["x64", "arm64"]) {
    const mount = path.join(os.tmpdir(), `dmg-${arch}`);
    run("hdiutil", ["attach", packageFile(`-mac-${arch}.dmg`), "-nobrowse", "-mountpoint", mount]);
    const bundle = path.join(mount, `${NAME}.app`);
    run("codesign", ["--verify", "--deep", "--strict", bundle]);
    archs.push(run("lipo", ["-archs", path.join(bundle, "Contents/MacOS", NAME)]).trim());
    if (arch === process.arch) run("cp", ["-R", bundle, "/Applications/"]);
    run("hdiutil", ["detach", mount]);
  }
  if (archs.join() !== "x86_64,arm64") throw new Error(`wrong chips: ${archs.join()}`);
  return `both .dmg open, ad-hoc signatures valid (${archs.join(", ")}); ${process.arch} installed`;
});

await step("Fuses (RunAsNode off)", async () => {
  const probe = path.join(out, "ran-as-node.txt");
  const p = spawn(EXE, ["-e", `require('fs').writeFileSync(${JSON.stringify(probe)}, '1')`], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    stdio: "ignore",
  });
  await sleep(8000);
  p.kill("SIGTERM");
  await waitFor(async () => (await health()) === null, 20, "the probe to close");
  if (existsSync(probe)) throw new Error("ELECTRON_RUN_AS_NODE=1 ran a script");
  return "the script did not run";
});

await step("Open (Daemon, window, sandbox)", async () => {
  const { h, p } = await openApp();
  const r = await post("/api/settings", { updates: { check: "manual" } });
  if (r.status !== 200) throw new Error(`settings: ${r.text}`);
  await waitFor(() => existsSync(path.join(DATA, "settings.json")), 10, "settings.json");
  const all = run("ps", ["-axww", "-o", "command"]);
  if (all.split("\n").some((l) => l.includes(EXE) && l.includes("--no-sandbox"))) {
    throw new Error("the app runs without the sandbox");
  }
  await p.send("Page.reload");
  await sleep(4000);
  screen("screen");
  const tabs = await tabShots(p, "tab");
  p.close();
  return `Daemon ${h.version}, ${tabs} tabs, data in ${DATA}`;
});

await step("Closing the window keeps measuring", async () => {
  // As the user does it, by the window's own button: window.close() in the page skips the app.
  if (LINUX) run("wmctrl", ["-c", NAME]);
  else {
    try {
      run("osascript", [
        "-e",
        `tell application "System Events" to tell process "${NAME}" to click (first button of window 1 whose subrole is "AXCloseButton")`,
      ]);
    } catch {
      throw new Skip("this runner doesn't let a script click the window's button");
    }
  }
  await sleep(3000);
  if (!(await health())) throw new Error("the Daemon stopped with the window");
  // Opening the app again (menu entry, Dock) brings the same window back.
  if (LINUX) spawn(EXE, [], { stdio: "ignore" });
  else run("open", ["-a", NAME]);
  await sleep(3000);
  const p = await page();
  const seen = await p.evaluate("document.visibilityState");
  p.close();
  if (seen !== "visible") throw new Error(`the window didn't come back (${seen})`);
  return "Daemon still answers; opening the app again shows the window";
});

const tools = path.join(HOME, LINUX ? ".local" : "ollama-cli");
const cli = LINUX ? path.join(tools, "bin/ollama") : "/opt/homebrew/bin/ollama";
if (a.ollama) {
  await step("Ollama in the user's folder", async () => {
    const asset = LINUX ? "ollama-linux-amd64.tar.zst" : "ollama-darwin.tgz";
    const base = "https://github.com/ollama/ollama/releases/latest/download";
    const file = path.join(os.tmpdir(), asset);
    run("curl", ["-fsSL", "--retry", "3", "--max-time", "600", "-o", file, `${base}/${asset}`]);
    const sums = run("curl", ["-fsSL", "--retry", "3", `${base}/sha256sum.txt`]);
    const want = sums.split("\n").find((l) => l.trim().endsWith(asset));
    const hash = createHash("sha256");
    for await (const chunk of (await import("node:fs")).createReadStream(file)) hash.update(chunk);
    if (!want?.startsWith(hash.digest("hex"))) throw new Error(`${asset}: wrong SHA-256`);
    mkdirSync(tools, { recursive: true });
    run("tar", ["-xf", file, "-C", tools]);
    if (!LINUX) run("ln", ["-sf", path.join(tools, "ollama"), cli]);
    await waitFor(async () => (await ollamaState())?.state === "stopped", 120, "Ollama detected");
    return `${asset} (SHA-256 checked) detected as off`;
  });

  await step("Ollama: start, load, test", async () => {
    await act({ kind: "start", runtimeId: "ollama" });
    await waitFor(async () => (await ollamaState())?.state === "running", 180, "Ollama on");
    run(cli, ["pull", MODEL], { stdio: "ignore" });
    await waitFor(
      async () => (await ollamaState())?.models.some((m) => m.id === MODEL),
      120,
      "the model in the list",
    );
    await act({ kind: "load", runtimeId: "ollama", modelId: MODEL });
    const t = await post(`/api/models/ollama/${encodeURIComponent(MODEL)}/test`, {
      prompt: "Responda apenas: OK",
    });
    if (!t.text.includes('"outcome":"ok"')) throw new Error(`test: ${t.text.slice(-300)}`);
    return `${/"tokensPerSecond":([\d.]+)/.exec(t.text)?.[1] ?? "?"} tokens/s`;
  });

  await step("Quitting leaves Ollama on", async () => {
    await quitApp();
    await sleep(3000);
    if (!(await ollamaAnswers())) throw new Error("Ollama stopped with the app");
    return "Daemon stopped with the app; Ollama still answers";
  });

  await step("Reopen: screenshots and switch Ollama off", async () => {
    const { p } = await openApp();
    await waitFor(async () => (await ollamaState())?.state === "running", 60, "Ollama seen as on");
    await sleep(3000);
    await tabShots(p, "loaded");
    // A phone-sized page (emulated), as a browser would show it.
    await p.evaluate("document.documentElement.className = ''");
    await p.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await sleep(1000);
    await tabShots(p, "mobile");
    p.close();
    await act({ kind: "stop", runtimeId: "ollama" });
    await waitFor(async () => !(await ollamaAnswers()), 60, "Ollama off");
    return "a Runtime started by an earlier run can be switched off";
  });
}

if (a.ollama && LINUX) {
  await step("Ollama as a systemd service", async () => {
    // What Ollama's own installer sets up: files in /usr/local, an `ollama` user, a unit.
    sudo("mv", path.join(tools, "bin/ollama"), "/usr/local/bin/ollama");
    sudo("mv", path.join(tools, "lib/ollama"), "/usr/local/lib/ollama");
    sudo("useradd", "-r", "-s", "/bin/false", "-U", "-m", "-d", "/usr/share/ollama", "ollama");
    const unit = path.join(os.tmpdir(), "ollama.service");
    writeFileSync(
      unit,
      "[Unit]\nDescription=Ollama Service\n\n[Service]\nExecStart=/usr/local/bin/ollama serve\nUser=ollama\nGroup=ollama\nRestart=always\nRestartSec=3\n\n[Install]\nWantedBy=default.target\n",
    );
    sudo("cp", unit, "/etc/systemd/system/ollama.service");
    sudo("systemctl", "daemon-reload");
    sudo("systemctl", "enable", "--now", "ollama");
    const seen = await waitFor(
      async () => {
        const o = await ollamaState();
        return o?.state === "running" && o.service ? o : null;
      },
      120,
      "the service in the panel",
    );
    const r = await post("/api/actions", { kind: "stop", runtimeId: "ollama" });
    if (r.status === 200) throw new Error("the Reator accepted to stop a system service");
    if (!/serviço|service/.test(r.text)) throw new Error(`the refusal doesn't say why: ${r.text}`);
    if (!(await ollamaAnswers())) throw new Error("the service stopped");
    const p = await page();
    await p.send("Emulation.clearDeviceMetricsOverride");
    await sleep(3000);
    await p.shot(path.join(out, "service.png"));
    p.close();
    return `${seen.service.name} shown as on; stop refused (${r.status}); still running`;
  });
}

await step("Uninstall keeps the data", async () => {
  if (await health()) await quitApp();
  if (LINUX) sudo("apt-get", "remove", "-y", "reator-llm-local");
  else run("rm", ["-rf", `/Applications/${NAME}.app`]);
  if (existsSync(EXE)) throw new Error("the program is still there");
  if (!existsSync(path.join(DATA, "settings.json"))) throw new Error("the data was deleted");
  return "program gone, data kept";
});

if (LINUX) {
  const RESTRICT = "kernel.apparmor_restrict_unprivileged_userns";
  const image = () => {
    const f = packageFile(".AppImage");
    run("chmod", ["+x", f]);
    return f;
  };
  const restrict = (v) => tryRun("sudo", ["sysctl", "-w", `${RESTRICT}=${v}`]);

  await step("AppImage where the sandbox works", async () => {
    restrict(0);
    const { h, p } = await openApp(image());
    p.close();
    await quitApp();
    return `Daemon ${h.version} answered`;
  });

  await step("AppImage on a stock Ubuntu 24.04", async () => {
    if (!restrict(1)) return "this system has no such restriction: nothing to check";
    const log = launch(image());
    await waitFor(() => readFileSync(log, "utf8").includes(".deb"), 60, "the message");
    await sleep(3000);
    if (await health()) throw new Error("the Daemon started without the sandbox");
    screen("appimage-refused");
    tryRun("pkill", ["-f", "mount_Reator"]);
    return "refuses to open without the sandbox and points to the .deb";
  });
}

const table = [
  `### Clean machine (${LINUX ? "Ubuntu" : "macOS"})`,
  "",
  "| Step | Result | Detail |",
  "| --- | --- | --- |",
  ...results.map((r) => `| ${r.name} | ${r.result} | ${r.detail.replace(/[|\n]/g, " ")} |`),
  "",
].join("\n");
writeFileSync(path.join(out, "packages-smoke.md"), table);
if (process.env.GITHUB_STEP_SUMMARY)
  writeFileSync(process.env.GITHUB_STEP_SUMMARY, table, { flag: "a" });
process.exit(ok ? 0 : 1);

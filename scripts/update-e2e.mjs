// End-to-end test of the in-app update (ADR-0018), for a fresh Windows runner: an old build
// whose feed is a local server, the new build served from 127.0.0.1, the real buttons clicked
// through the Chromium debugging port. Never touches the public release.
//
//   node scripts/update-e2e.mjs config <out.yml> <feed url>
//     electron-builder.yml with `publish` swapped for a generic feed (test builds only).
//   node scripts/update-e2e.mjs run --old <Setup-old.exe> --feed <dir with the new build>
//     --version <new version> --out <dir> [--runtime ollama]
//     Installs the old build, then: nothing reaches the feed before the user answers; consent →
//     "Baixar" → "Reiniciar e atualizar"; the new version is installed and running, the
//     Histórico and the choice are kept, and a Runtime that was on is still on.
import { spawn, execFileSync } from "node:child_process";
import { createReadStream, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import console from "node:console";
import { createServer } from "node:http";
import path from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

const API = "http://127.0.0.1:4317";
const FEED_PORT = 8765;
const DEBUG_PORT = 9333;
const APP = "Reator LLM Local";
const EXE = path.join(process.env.LOCALAPPDATA ?? "", "Programs", APP, `${APP}.exe`);

if (process.argv[2] === "config") writeConfig(process.argv[3], process.argv[4]);
else if (process.argv[2] === "run") await run();
else {
  console.error("usage: update-e2e.mjs config <out.yml> <url> | run --old … --feed … --version …");
  process.exit(2);
}

function writeConfig(out, url) {
  const src = readFileSync("apps/desktop/electron-builder.yml", "utf8");
  const at = src.search(/^publish:/m);
  // `publish` must stay the last top-level key, or this cut would drop what follows it.
  if (at < 0 || /^\S/m.test(src.slice(at).split("\n").slice(1).join("\n"))) {
    throw new Error("electron-builder.yml: `publish` is not the last top-level key");
  }
  // Relative paths in it resolve against the project dir (run electron-builder in apps/desktop).
  writeFileSync(out, `${src.slice(0, at)}publish:\n  provider: generic\n  url: ${url}\n`);
  console.log(`wrote ${out} (feed ${url})`);
}

async function run() {
  const { values: a } = parseArgs({
    args: process.argv.slice(3), // after "run"
    options: {
      old: { type: "string" },
      feed: { type: "string" },
      version: { type: "string" },
      out: { type: "string", default: "update-e2e-out" },
      runtime: { type: "string" },
    },
  });
  if (!a.old || !a.feed || !a.version) throw new Error("--old, --feed and --version are needed");
  mkdirSync(a.out, { recursive: true });
  const results = [];
  const step = async (name, body) => {
    try {
      const detail = await body();
      results.push({ name, ok: true, detail: String(detail ?? "") });
      console.log(`[PASS] ${name} - ${detail ?? ""}`);
      return true;
    } catch (err) {
      results.push({ name, ok: false, detail: err instanceof Error ? err.message : String(err) });
      console.log(`[FAIL] ${name} - ${results.at(-1).detail}`);
      return false;
    }
  };

  if (await health()) throw new Error(`a Daemon already answers on ${API}: needs a clean machine`);
  const feed = serveFeed(a.feed);
  let ok = true;
  let before = null;

  ok &&= await step("Install the old build", async () => {
    const code = await exec(a.old, ["/S"], 180);
    if (code !== 0) throw new Error(`installer exit code ${code}`);
    await waitFor(() => installedVersion(), 60, "the Installed apps entry");
    return `installed ${installedVersion()}`;
  });

  ok &&= await step("Open it (debugging port)", async () => {
    spawn(EXE, [`--remote-debugging-port=${DEBUG_PORT}`], {
      detached: true,
      stdio: "ignore",
    }).unref();
    await waitFor(async () => (await health())?.app === "reator-llm-local", 90, "the Daemon");
    await waitFor(() => page().catch(() => null), 60, "the window");
    return "window and Daemon up";
  });

  if (ok && a.runtime) {
    ok &&= await step(`Switch ${a.runtime} on`, async () => {
      // Switched off and on through the Reator, so the Histórico has events to keep: an Ollama
      // its own installer started would leave it empty and the check below would prove nothing.
      if ((await runtime(a.runtime))?.state === "running") {
        await post("/api/actions", { kind: "stop", runtimeId: a.runtime });
        await waitFor(async () => (await runtime(a.runtime))?.state === "stopped", 120, "stopped");
      }
      await post("/api/actions", { kind: "start", runtimeId: a.runtime });
      await waitFor(async () => (await runtime(a.runtime))?.state === "running", 180, a.runtime);
      return `${a.runtime} running`;
    });
  }

  ok &&= await step("Nothing is checked before the answer", async () => {
    const cdp = await page();
    const dialog = await cdp.waitFor(
      `document.querySelector('[role=dialog]')?.textContent.includes('Verificar se há versão nova do Reator?')`,
      30,
    );
    await cdp.shot(path.join(a.out, "1-consent.png"));
    await sleep(15_000); // longer than the 10 s before the first automatic check
    if (feed.requests.length) throw new Error(`feed was asked: ${feed.requests.join(", ")}`);
    before = { events: await get("/api/activity"), dialog };
    if (a.runtime && before.events.length === 0)
      throw new Error("the Histórico is empty: nothing to keep");
    return "consent shown; no request to the feed in 15 s";
  });

  ok &&= await step("Verificar automaticamente → offer", async () => {
    const cdp = await page();
    await cdp.click("Verificar automaticamente");
    await cdp.waitFor(
      `!!document.querySelector('.update-card')?.textContent.includes('${a.version}')`,
      60,
    );
    await cdp.shot(path.join(a.out, "2-available.png"));
    const s = await get("/api/settings");
    if (s.updates?.check !== "auto")
      throw new Error(`settings.updates = ${JSON.stringify(s.updates)}`);
    return `offered ${a.version}; feed: ${feed.requests.join(", ")}`;
  });

  ok &&= await step("Baixar → ready (SHA-512 checked)", async () => {
    const cdp = await page();
    await cdp.click("Baixar");
    await cdp.waitFor(
      `!!document.querySelector('.update-card')?.textContent.includes('Atualização pronta')`,
      300,
    );
    await cdp.shot(path.join(a.out, "3-ready.png"));
    return "Atualização pronta";
  });

  ok &&= await step("Reiniciar e atualizar → new version running", async () => {
    const cdp = await page();
    await cdp.click("Reiniciar e atualizar").catch(() => {}); // the window may close mid-reply
    await waitFor(() => installedVersion() === a.version, 240, `version ${a.version} installed`);
    await waitFor(() => appRunning(), 120, "the new app to open");
    await waitFor(async () => (await health())?.app === "reator-llm-local", 120, "the new Daemon");
    return `installed ${installedVersion()}, app running`;
  });

  if (ok) {
    await step("Histórico kept", async () => {
      const after = await get("/api/activity");
      const newest = before.events.at(-1);
      if (newest && !after.some((e) => e.id === newest.id && e.at === newest.at)) {
        throw new Error(`event ${newest.id} (${newest.text}) is gone`);
      }
      return `${before.events.length} events before, ${after.length} after; newest kept`;
    });
    await step("Choice kept", async () => {
      const s = await get("/api/settings");
      if (s.updates?.check !== "auto") throw new Error(JSON.stringify(s.updates));
      return "updates.check = auto";
    });
    if (a.runtime) {
      await step(`${a.runtime} still on`, async () => {
        const rt = await runtime(a.runtime);
        if (rt?.state !== "running") throw new Error(`${a.runtime} is ${rt?.state}`);
        return `${a.runtime} running`;
      });
    }
  }

  feed.close();
  const table = [
    `### Update end to end (${path.basename(a.old)} → ${a.version})`,
    "",
    "| Step | Result | Detail |",
    "| --- | --- | --- |",
    ...results.map(
      (r) => `| ${r.name} | ${r.ok ? "PASS" : "FAIL"} | ${r.detail.replace(/\|/g, "\\|")} |`,
    ),
    "",
  ].join("\n");
  writeFileSync(path.join(a.out, "update-e2e.md"), table);
  if (process.env.GITHUB_STEP_SUMMARY)
    writeFileSync(process.env.GITHUB_STEP_SUMMARY, table, { flag: "a" });
  process.exit(results.every((r) => r.ok) && results.length > 0 ? 0 : 1);
}

/** The new build's feed: only its own files, no listing, every request logged. */
function serveFeed(dir) {
  const requests = [];
  const server = createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname.slice(1));
    requests.push(name);
    const file = path.join(dir, name);
    let size = -1;
    if (/^[\w.-]+$/.test(name)) {
      try {
        size = statSync(file).isFile() ? statSync(file).size : -1;
      } catch {
        size = -1;
      }
    }
    if (size < 0) return void res.writeHead(404).end();
    res.writeHead(200, { "content-length": size });
    createReadStream(file).pipe(res);
  }).listen(FEED_PORT, "127.0.0.1");
  return { requests, close: () => server.close() };
}

async function health() {
  try {
    return await (await fetch(`${API}/api/health`, { signal: AbortSignal.timeout(2000) })).json();
  } catch {
    return null;
  }
}

async function get(p) {
  return (await fetch(`${API}${p}`)).json();
}

async function post(p, body) {
  const res = await fetch(`${API}${p}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`POST ${p}: ${res.status} ${await res.text()}`);
}

async function runtime(id) {
  return (await get("/api/snapshot")).runtimes.find((r) => r.id === id);
}

function installedVersion() {
  try {
    return execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        `(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' | Where-Object DisplayName -eq '${APP}').DisplayVersion`,
      ],
      { encoding: "utf8" },
    ).trim();
  } catch {
    return "";
  }
}

function appRunning() {
  const out = execFileSync("tasklist", ["/FI", `IMAGENAME eq ${APP}.exe`, "/NH"], {
    encoding: "utf8",
  });
  return out.includes(`${APP}.exe`);
}

function exec(file, args, seconds) {
  return new Promise((resolve, reject) => {
    const p = spawn(file, args, { stdio: "ignore" });
    const t = setTimeout(
      () => reject(new Error(`${path.basename(file)} still running after ${seconds} s`)),
      seconds * 1000,
    );
    p.on("exit", (code) => {
      clearTimeout(t);
      resolve(code);
    });
    p.on("error", reject);
  });
}

async function waitFor(cond, seconds, what) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    const v = await cond();
    if (v) return v;
    await sleep(500);
  }
  throw new Error(`timed out after ${seconds} s waiting for ${what}`);
}

/** The app's page over the Chrome DevTools Protocol: evaluate, click a button by name, shoot. */
async function page() {
  const targets = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`)).json();
  const t = targets.find((x) => x.type === "page" && x.url.startsWith(API));
  if (!t) throw new Error("no app page on the debugging port");
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  let id = 0;
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const my = ++id;
      const on = (e) => {
        const m = JSON.parse(e.data);
        if (m.id !== my) return;
        ws.removeEventListener("message", on);
        resolve(m.result);
      };
      ws.addEventListener("message", on);
      ws.send(JSON.stringify({ id: my, method, params }));
    });
  const evaluate = async (expression) =>
    (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }))
      ?.result?.value;
  return {
    evaluate,
    waitFor: (expr, seconds) => waitFor(() => evaluate(expr), seconds, expr),
    async click(name) {
      const r = await evaluate(
        `(() => { const b = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(name)}); if (!b) return false; b.click(); return true; })()`,
      );
      if (!r) throw new Error(`no button "${name}"`);
    },
    async shot(file) {
      const r = await send("Page.captureScreenshot", { format: "png" });
      if (r?.data) writeFileSync(file, Buffer.from(r.data, "base64"));
    },
  };
}

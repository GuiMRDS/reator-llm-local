// End-to-end test of the Linux and macOS packages' update (ADR-0024), for a fresh CI runner only:
// it installs software and uses the runner's sudo, as the user would. The app never does.
//
//   node scripts/packages-update.mjs --old release-old --new release --out update-out
//
// An old build whose releases come from this machine (npm run dist … --old) is installed and
// opened, and "Atualizar agora" is sent through the Daemon, as a browser tab does. The new files
// are the real packages of this branch.
import { execFileSync, spawn } from "node:child_process";
import console from "node:console";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import { API, waitFor } from "./lib/desktop-page.mjs";

const { values: a } = parseArgs({
  options: {
    old: { type: "string", default: "release-old" },
    new: { type: "string", default: "release" },
    out: { type: "string", default: "update-out" },
  },
});
if (!process.env.CI) throw new Error("only for a CI runner: it changes the whole machine");

const LINUX = process.platform === "linux";
const HOME = os.homedir();
const NAME = "Reator LLM Local";
const FEED_PORT = 8766;
const VERSION = JSON.parse(readFileSync("apps/desktop/package.json", "utf8")).version;
const out = path.resolve(a.out);
mkdirSync(out, { recursive: true });
mkdirSync(path.join(HOME, "Downloads"), { recursive: true });

const run = (file, args) =>
  execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
const fileIn = (dir, end) => {
  const f = readdirSync(dir).find((x) => x.endsWith(end));
  if (!f) throw new Error(`no *${end} in ${dir}`);
  return path.resolve(dir, f);
};
const sha256 = async (file) => {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(file)) h.update(chunk);
  return h.digest("hex");
};

const results = [];
let ok = true;
async function step(name, body) {
  if (!ok) results.push({ name, result: "SKIP", detail: "an earlier step failed" });
  else {
    try {
      results.push({ name, result: "PASS", detail: String((await body()) ?? "") });
    } catch (err) {
      ok = false;
      results.push({ name, result: "FAIL", detail: err instanceof Error ? err.message : `${err}` });
    }
  }
  const r = results.at(-1);
  console.log(`[${r.result}] ${name} - ${r.detail}`);
}

/** GitHub as the app asks it: the newest release, its SHA256SUMS.txt and its files. */
async function serveRelease() {
  const names = readdirSync(a.new).filter((n) => /\.(AppImage|deb|dmg)$/.test(n));
  const sums = [];
  for (const n of names) sums.push(`${await sha256(path.join(a.new, n))}  ${n}`);
  const server = createServer((req, res) => {
    const url = decodeURIComponent(req.url ?? "");
    const name = url.replace(`/v${VERSION}/`, "");
    if (url === "/latest")
      return void res.end(JSON.stringify({ tag_name: `v${VERSION}`, body_html: "<p>CI</p>" }));
    if (name === "SHA256SUMS.txt") return void res.end(sums.join("\n"));
    if (!names.includes(name)) return void res.writeHead(404).end();
    const file = path.join(a.new, name);
    res.writeHead(200, { "content-length": statSync(file).size });
    createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(FEED_PORT, "127.0.0.1", r));
  return server;
}

const health = () =>
  fetch(`${API}/api/health`, { signal: AbortSignal.timeout(2000) }).then(
    (r) => r.ok,
    () => false,
  );
/** The update's status, read as a browser tab does (the first `updates` event of the stream). */
async function status() {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 5000);
  try {
    const res = await fetch(`${API}/api/events`, { signal: stop.signal });
    let text = "";
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      text += chunk;
      const m = /event: updates\ndata: (.*)\n\n/.exec(text);
      if (m) return JSON.parse(m[1]);
    }
  } catch {
    // The app is closing or opening.
  } finally {
    clearTimeout(timer);
    stop.abort();
  }
  return null;
}
const inStep = async (name) => {
  const s = await status();
  if (["error", "blocked"].includes(s?.state.step)) throw new Error(s.state.message);
  return s?.state.step === name ? s : null;
};
async function press(command) {
  const res = await fetch(`${API}/api/updates`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ command }),
  });
  if (!res.ok) throw new Error(`${command}: ${res.status} ${await res.text()}`);
}

let runs = 0;
function open(file, args = []) {
  const fd = openSync(path.join(out, `app-${++runs}.log`), "w");
  spawn(file, args, { detached: true, stdio: ["ignore", fd, fd] })
    .on("error", (e) => console.error(e.message))
    .unref();
}
/** Opens the old build and asks for the update, up to the offer. */
async function offer(file, kind) {
  open(file);
  const s = await waitFor(status, 90, "the old app's status");
  if (s.package !== kind) throw new Error(`the app says it is ${s.package}, not ${kind}`);
  if (s.current === VERSION) throw new Error("the old build has the new version");
  await press("check");
  await waitFor(() => inStep("available"), 30, "the offer");
  return s.current;
}
const isNew = async () => {
  const s = await status();
  return s?.current === VERSION ? s : null;
};
async function quit(pattern) {
  try {
    run("pkill", ["-TERM", "-f", pattern]);
  } catch {
    // Already gone.
  }
  await waitFor(async () => !(await health()), 30, "the app to close");
}

if (await health()) throw new Error(`a Daemon already answers on ${API}`);
const server = await serveRelease();

if (LINUX) {
  const image = path.join(HOME, "apps", "Reator.AppImage");
  await step("AppImage: replaces itself and opens again", async () => {
    // Where the sandbox works (packages-smoke.mjs checks where it doesn't).
    run("sudo", ["sysctl", "-w", "kernel.apparmor_restrict_unprivileged_userns=0"]);
    mkdirSync(path.dirname(image), { recursive: true });
    copyFileSync(fileIn(a.old, ".AppImage"), image);
    chmodSync(image, 0o755);
    const from = await offer(image, "appimage");
    await press("updateNow");
    await waitFor(isNew, 120, `the app in ${VERSION}`);
    if ((await sha256(image)) !== (await sha256(fileIn(a.new, ".AppImage"))))
      throw new Error("the file isn't the new AppImage");
    const left = readdirSync(path.dirname(image));
    if (left.length !== 1) throw new Error(`left behind: ${left.join(", ")}`);
    await quit(".mount_Reator");
    return `${from} → ${VERSION}, same file name, nothing left behind`;
  });

  await step(".deb: the system's installer, then Reiniciar", async () => {
    // A desktop writes this at the first login; without it, Linux answers "Downloads" with the
    // home folder.
    mkdirSync(path.join(HOME, ".config"), { recursive: true });
    writeFileSync(
      path.join(HOME, ".config/user-dirs.dirs"),
      'XDG_DOWNLOAD_DIR="$HOME/Downloads"\n',
    );
    // A runner has no software center: this stands for it, and for the password typed there.
    const apps = path.join(HOME, ".local/share/applications");
    mkdirSync(apps, { recursive: true });
    const installer = path.join(HOME, "fake-installer.sh");
    writeFileSync(
      installer,
      `#!/bin/sh\necho "$1" > ${out}/opened.txt\nexec sudo apt-get install -y "$1" > ${out}/apt.log 2>&1\n`,
      { mode: 0o755 },
    );
    writeFileSync(
      path.join(apps, "fake-installer.desktop"),
      `[Desktop Entry]\nType=Application\nName=Installer\nExec=${installer} %f\nMimeType=application/vnd.debian.binary-package;\n`,
    );
    run("xdg-mime", ["default", "fake-installer.desktop", "application/vnd.debian.binary-package"]);
    run("sudo", ["apt-get", "install", "-y", fileIn(a.old, ".deb")]);
    const from = await offer(`/opt/${NAME}/reator-llm-local`, "deb");
    await press("updateNow");
    const done = await waitFor(() => inStep("installed"), 180, "the installer to finish");
    if (done.current !== from) throw new Error("the app restarted by itself");
    const opened = readFileSync(path.join(out, "opened.txt"), "utf8").trim();
    if (path.dirname(opened) !== path.join(HOME, "Downloads"))
      throw new Error(`the package was in ${opened}`);
    await press("install");
    await waitFor(isNew, 120, `the app in ${VERSION}`);
    await quit(`/opt/${NAME}/reator-llm-local`);
    return `${from} → ${VERSION}, installed by the system, restarted on the click`;
  });
} else {
  await step(
    ".dmg: opens it and closes; dragged by the user, opens in the new version",
    async () => {
      const bundle = `/Applications/${NAME}.app`;
      const mount = path.join(os.tmpdir(), "old-dmg");
      run("rm", ["-rf", bundle]);
      run("hdiutil", ["attach", fileIn(a.old, ".dmg"), "-nobrowse", "-mountpoint", mount]);
      run("cp", ["-R", path.join(mount, `${NAME}.app`), "/Applications/"]);
      run("hdiutil", ["detach", mount]);
      const from = await offer(path.join(bundle, "Contents/MacOS", NAME), "dmg");
      await press("updateNow");
      await waitFor(async () => !(await health()), 120, "the Reator to close");
      const volume = await waitFor(
        () => readdirSync("/Volumes").find((v) => v.startsWith(NAME)),
        60,
        "the .dmg to open",
      );
      const saved = fileIn(path.join(HOME, "Downloads"), ".dmg");
      const quarantined = run("xattr", [saved]).includes("com.apple.quarantine");
      // What dragging it to Applications does.
      run("rm", ["-rf", bundle]);
      run("cp", ["-R", path.join("/Volumes", volume, `${NAME}.app`), "/Applications/"]);
      run("open", ["-a", bundle]);
      await waitFor(isNew, 120, `the app in ${VERSION}`);
      await quit(`${bundle}/Contents/MacOS`);
      return `${from} → ${VERSION}; the downloaded .dmg is ${quarantined ? "" : "not "}quarantined`;
    },
  );
}

server.close();
server.closeAllConnections();
const table = [
  `### Update (${LINUX ? "Ubuntu" : "macOS"})`,
  "",
  "| Step | Result | Detail |",
  "| --- | --- | --- |",
  ...results.map((r) => `| ${r.name} | ${r.result} | ${r.detail.replace(/[|\n]/g, " ")} |`),
  "",
].join("\n");
writeFileSync(path.join(out, "packages-update.md"), table);
if (process.env.GITHUB_STEP_SUMMARY)
  writeFileSync(process.env.GITHUB_STEP_SUMMARY, table, { flag: "a" });
if (!ok && existsSync(path.join(out, "apt.log")))
  console.log(readFileSync(path.join(out, "apt.log"), "utf8").slice(-2000));
process.exit(ok ? 0 : 1);

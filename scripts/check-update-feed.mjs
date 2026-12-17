// The update feed matches the installer next to it (ADR-0018): latest.yml names this version's
// installer with its size and SHA-512 (what electron-updater checks after downloading), and the
// installer's .blockmap is there. With --app-update, also the app-update.yml the installed app
// reads: GitHub Releases of this repository.
//
//   node scripts/check-update-feed.mjs <folder> <version> [--app-update <app-update.yml>]
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import console from "node:console";
import path from "node:path";
import process from "node:process";

const [dir, version, flag, appUpdate] = process.argv.slice(2);
if (!dir || !version) {
  console.error("usage: check-update-feed.mjs <folder> <version> [--app-update <file>]");
  process.exit(2);
}

/** The flat `key: value` lines of a small YAML file (enough for these two). */
const fields = (text) =>
  Object.fromEntries(
    text
      .split(/\r?\n/)
      .map((l) => /^\s*(?:- )?([\w]+):\s*'?([^']*?)'?\s*$/.exec(l))
      .filter(Boolean)
      .map((m) => [m[1], m[2]]),
  );

const fail = (msg) => {
  console.error(`update feed: ${msg}`);
  process.exit(1);
};

const setup = `Reator-LLM-Local-Setup-${version}.exe`;
const feed = fields(readFileSync(path.join(dir, "latest.yml"), "utf8"));
if (feed.version !== version) fail(`latest.yml says ${feed.version}, expected ${version}`);
if (feed.path !== setup || feed.url !== setup) fail(`latest.yml points to ${feed.path}`);
const file = path.join(dir, setup);
if (Number(feed.size) !== statSync(file).size) fail(`size ${feed.size} != ${statSync(file).size}`);
const sha512 = await new Promise((resolve, reject) => {
  const h = createHash("sha512");
  createReadStream(file)
    .on("data", (d) => h.update(d))
    .on("end", () => resolve(h.digest("base64")))
    .on("error", reject);
});
if (feed.sha512 !== sha512) fail(`sha512 of ${setup} does not match latest.yml`);
if (!existsSync(`${file}.blockmap`)) fail(`${setup}.blockmap is missing`);

if (flag === "--app-update") {
  const app = fields(readFileSync(appUpdate, "utf8"));
  if (app.provider !== "github" || app.owner !== "GuiMRDS" || app.repo !== "reator-llm-local") {
    fail(`app-update.yml points to ${app.provider} ${app.owner}/${app.repo}`);
  }
  if (app.publisherName) fail("app-update.yml has a publisherName, but the build is unsigned");
}
console.log(`update feed ok: ${setup}, sha512 ${sha512.slice(0, 16)}…`);

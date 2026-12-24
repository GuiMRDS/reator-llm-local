// The release's notes, on stdout: the version's section of CHANGELOG.pt-BR.md, then the one of
// CHANGELOG.md, then the hashes. Portuguese comes first because the app's "O que mudou" card
// shows only the first 8 lines of the notes, and the apps already installed (up to 1.1.0) are
// in Portuguese (ADR-0018). From 2.0.0 on the card shows the part in the app's language, found by
// the titles "English" and "SHA-256" (apps/web/src/logic/update.ts): don't rename them.
//
//   node scripts/release-notes.mjs <version> <SHA256SUMS.txt>
import { readFileSync } from "node:fs";
import console from "node:console";
import process from "node:process";

const [version, sumsFile] = process.argv.slice(2);
if (!version || !sumsFile) {
  console.error("usage: release-notes.mjs <version> <SHA256SUMS.txt>");
  process.exit(2);
}

/** What the changelog says about this version, without its title. */
function section(name) {
  const log = readFileSync(new URL(`../${name}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const start = log.indexOf(`\n## [${version}]`);
  const rest = start < 0 ? "" : log.slice(start + 1).replace(/^.*\n/, "");
  const end = rest.search(/^## \[|^\[[^\]]+\]: /m);
  const body = (end < 0 ? rest : rest.slice(0, end)).trim();
  if (!body) {
    console.error(`${name} has nothing for ${version}`);
    process.exit(1);
  }
  return body;
}

const portuguese = section("CHANGELOG.pt-BR.md");
const english = section("CHANGELOG.md");
const sums = readFileSync(sumsFile, "utf8")
  .trim()
  .split(/\r?\n/)
  .map((l) => {
    const [hash, file] = l.split(/\s+\*?/);
    return `| \`${file}\` | \`${hash}\` |`;
  });

process.stdout.write(
  [
    portuguese,
    "",
    "## English",
    "",
    english,
    "",
    "## SHA-256",
    "",
    "| Arquivo / File | SHA-256 |",
    "| --- | --- |",
    ...sums,
    "",
    "Confira com / Check with: `Get-FileHash <file>` (PowerShell), `sha256sum <file>` (Linux), `shasum -a 256 <file>` (macOS).",
    "",
    'O app ainda não é assinado: veja "Baixar" no README. The app isn’t signed yet: see "Download" in the README.',
    "",
  ].join("\n"),
);

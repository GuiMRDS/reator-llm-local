// `npm run dist`: the packages of the system it runs on (ADR-0007, ADR-0022).
//
// For the update test in CI only (scripts/packages-update.mjs), an "old" build that asks a server
// on this machine for its updates:
//   npm run dist -w @reator-llm-local/desktop -- --old 1.9.9 --from http://127.0.0.1:8766 --out <dir>
import { Arch, build, Platform } from "electron-builder";
import path from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

const { values: a } = parseArgs({
  options: { old: { type: "string" }, from: { type: "string" }, out: { type: "string" } },
});
const target = {
  win32: Platform.WINDOWS,
  linux: Platform.LINUX,
  darwin: Platform.MAC,
}[process.platform];
if (!target) throw new Error(`No package for ${process.platform}`);
if (a.old && !(a.from && a.out)) throw new Error("--old needs --from and --out");

await build({
  // The old build only needs the chip it runs on.
  targets: a.old ? target.createTarget(null, Arch[process.arch]) : target.createTarget(),
  publish: "never",
  config: {
    // On Linux and macOS cookie encryption opens the system's keyring (see electron-builder.yml).
    ...(process.platform !== "win32" && { electronFuses: { enableCookieEncryption: false } }),
    ...(a.old && {
      extraMetadata: { version: a.old, updateFrom: a.from },
      directories: { output: path.resolve(process.env.INIT_CWD ?? ".", a.out) },
    }),
  },
});

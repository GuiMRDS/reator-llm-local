// `npm run dist`: the packages of the system it runs on (ADR-0007, ADR-0022).
import { build, Platform } from "electron-builder";
import process from "node:process";

const target = {
  win32: Platform.WINDOWS,
  linux: Platform.LINUX,
  darwin: Platform.MAC,
}[process.platform];
if (!target) throw new Error(`No package for ${process.platform}`);

await build({
  targets: target.createTarget(),
  publish: "never",
  // On Linux and macOS cookie encryption opens the system's keyring (see electron-builder.yml).
  ...(process.platform !== "win32" && {
    config: { electronFuses: { enableCookieEncryption: false } },
  }),
});

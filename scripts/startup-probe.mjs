// Runs the app's own "Iniciar com o Windows" code (apps/desktop/src/startup.ts) in a real
// Electron, because no test can click the tray's menu. scripts/installer-smoke.ps1 bundles it
// and calls it on a clean runner: electron startup-probe.cjs <exe> on|off|state <answer file>.
import { writeFileSync } from "node:fs";
import { app } from "electron";
import { setStartWithWindows, startsWithWindows } from "../apps/desktop/src/startup.ts";

const [exe, what, answer] = process.argv.slice(-3);
void app.whenReady().then(() => {
  if (what !== "state") setStartWithWindows(app, exe, what === "on");
  writeFileSync(answer, String(startsWithWindows(app, exe)));
  app.quit();
});

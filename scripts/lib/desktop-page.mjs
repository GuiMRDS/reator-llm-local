// The packaged app's page over the Chrome DevTools Protocol, for the tests that drive the real
// app on a CI runner (update-e2e.mjs, packages-smoke.mjs).
import { writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

export const API = "http://127.0.0.1:4317";
export const DEBUG_PORT = 9333;

export async function waitFor(cond, seconds, what) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    const v = await cond();
    if (v) return v;
    await sleep(500);
  }
  throw new Error(`timed out after ${seconds} s waiting for ${what}`);
}

/** Evaluate, click a button by its text, take a screenshot. Throws when there is no page yet. */
export async function page() {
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
    send,
    evaluate,
    close: () => ws.close(),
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

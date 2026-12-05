---
name: reator-verify
description: Verify a change in the running Reator app — rebuild, restart the Daemon without touching Runtimes, check every tab on screen, and exercise Runtimes safely. Use after changing the web UI, the Daemon or how Runtimes start, or when asked to run, check or screenshot the app.
---

# Verify a change in the running app

Done when every step that applies is green and the Runtimes are back in the state you found them.

## 1. Build

`npm run build` (web + Daemon). After changing `apps/desktop`, also `npm run build -w @reator-llm-local/desktop`.

## 2. Restart the Daemon

Stop only the Daemon's own process, then start it detached from your shell:

```powershell
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -match 'daemon.mjs' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-Process -FilePath node -ArgumentList 'apps/daemon/dist/daemon.mjs' -WindowStyle Hidden
```

Green: `GET http://127.0.0.1:4317/api/health` answers `{"app":"reator-llm-local",…}`. Only the web changed? The running Daemon serves the new `apps/web/dist` after a page reload; no restart needed.

## 3. Check the screen

Open `http://127.0.0.1:4317/` (chrome-devtools MCP: `new_page`, `resize_page`, `evaluate_script`, `take_screenshot`). Give the page ~5 s for the first metrics. For **1366×768 and 1920×1080**, click each tab (`#tab-control`, `#tab-usage`, `#tab-servers`, `#tab-history`, `#tab-agents`) and check:

- `document.documentElement.scrollHeight === innerHeight` (no page scroll);
- `list_console_messages` with types error/warn is empty (a 400 from adding an invalid server address is expected);
- a screenshot of the tabs you changed looks right against the design system (`design/reator/design-system.html`).

Then at **390×844 (phone)**, with `emulate` and viewport `390x844x1,mobile,touch`, click each tab again and check:

- `document.documentElement.scrollWidth === 390` on every tab. Compare with 390, not `innerWidth`: a mobile viewport widens to fit content that overflows, so `innerWidth` grows with the bug. The screen tests can't catch this, because jsdom doesn't lay out the page.
- The tabs and the model filters (`.chips`) show every button, and "Modelos" sits above its filters.

If the window refuses to resize ("Restore window to normal state"), the browser is maximized, maybe by the user: measure at the size it has and say so.

## 4. Runtimes (only when the change touches them)

Record each Runtime's state first (`GET /api/snapshot`). Drive them through the API, like the UI does: `POST /api/actions` with `{"kind":"start"|"stop"|"load"|"unload"|"cancel","runtimeId":…,"modelId":…}`. Afterwards switch off and unload only what you switched on and loaded.

- Changed how a Runtime starts? Snapshot the visible top-level windows before and after `start` + `load`: no new terminal window may appear (ADR-0006). Also confirm the Runtime survives `taskkill /PID <daemon> /T /F`.
- Changed load, unload or cancel? Fingerprint `%USERPROFILE%\.ollama\models\blobs` (name, size, LastWriteTime) before and after: it must be identical.
- Clean up what your test left in the history (`POST /api/activity/clear`) only when the history was empty before you started.

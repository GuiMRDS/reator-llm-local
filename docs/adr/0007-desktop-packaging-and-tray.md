# Desktop: tray, installer and portable exe

Status: **implemented** for 1.0.0 (tray, NSIS installer, portable exe, release workflow). Deferred: code signing (to a 1.0.x, with its own ADR), auto-update and "Start with Windows" (to 2.0, see `docs/ROADMAP.md`). The section "As built (1.0)" records where practice differs from the plan below.

## Decided

**Tray (implemented).** Closing the window only hides it; the app stays in the system tray with the Reator icon ("Abrir Reator LLM Local", "Sair"), so the Daemon keeps measuring metrics and busy time (ADR-0004). A balloon says so the first time per run. "Sair" stops the Daemon if this app started it, never the Runtimes (ADR-0006). A second launch shows the hidden window.

**Packaging (the plan):**

- **Tool:** electron-builder (NSIS, portable, electron-updater and GitHub Releases from one config). Electron Forge's default Windows maker (Squirrel) is less flexible.
- **Formats:** NSIS installer (`Reator LLM Local Setup x.y.z.exe`: Start menu and desktop shortcuts, listed in Installed apps) **and** a portable `.exe`.
- **Scope:** per user, no admin, in `%LOCALAPPDATA%\Programs\Reator LLM Local` (like Ollama); updates need no elevation.
- **Start with Windows:** a tray menu toggle, off by default (only meaningful for the installed exe).
- **Code signing:** none for now. SmartScreen warns on first install ("Mais informações → Executar assim mesmo"), documented in the README. Signing can be added later without other changes.
- **Uninstall:** keeps `%LOCALAPPDATA%\reator-llm-local` (history, model cache) by default; an unchecked "apagar também meu histórico" option removes it. Models and Runtimes are never touched.
- **Builds:** `npm run dist` locally (output in `release/`) and CI on every `v*` tag: build the installer and the portable exe and publish a GitHub Release with them (public repository: anyone can download).
- **Inside the package:** `daemon.mjs` (one bundled file) and the web UI in `resources/`, outside the asar; the Daemon runs on Electron itself in a utility process, so no Node install is needed (ADR-0009, which replaced `ELECTRON_RUN_AS_NODE=1` so the `RunAsNode` fuse can be off; the installer sets the fuses listed there). `main.ts` resolves those paths from `process.resourcesPath` when packaged.
- **Updates:** installed version uses electron-updater against GitHub Releases: check at start and every 6 h, download in the background, show "Atualização pronta · reiniciar para aplicar" in the tray/top bar, never restart on its own (a restart could cut a model load). The portable version only shows "nova versão disponível" with a link.

## As built (1.0)

- **Config**: `apps/desktop/electron-builder.yml` (electron-builder 26). `npm run dist` builds web, Daemon and shell, then both targets into `release/`. Electron is pinned to an exact `45.5.0` (electron-builder downloads that exact binary; a range fails).
- **Layout**: `resources/daemon/dist/daemon.mjs` and `resources/web/dist`, outside the asar, mirroring the repository, so the relative paths `main.ts` and the Daemon already use (`../../daemon/dist/daemon.mjs` from `app.asar/dist`, `../../web/dist` from the Daemon) resolve the same way packaged and in development. No code change was needed: `main.ts` doesn't read `process.resourcesPath`, and `WEB_DIR` stays unset.
- **Names**: `appId` is the Windows app id the shell already set (`local.reator-llm-local`), so shortcuts, taskbar and notifications are one app. The files are `Reator-LLM-Local-Setup-<version>.exe` and `Reator-LLM-Local-<version>-portatil.exe`: GitHub turns spaces in asset names into dots. The app and its shortcuts are still "Reator LLM Local". x64 only.
- **Installer**: assisted NSIS (`oneClick: false`), per user, no elevation, fixed folder `%LOCALAPPDATA%\Programs\Reator LLM Local`, Portuguese (Brazil) only, desktop and Start menu shortcuts. The portable exe uses the same data folder as the installed app.
- **Uninstall** (`apps/desktop/build/installer.nsh`): always removes the program and Electron's own profile (`%APPDATA%\Reator LLM Local`, Chromium cache only); a page after the welcome page has the unchecked "Apagar também meu histórico", which also removes `%LOCALAPPDATA%\reator-llm-local` and `%TEMP%\reator-llm-local`. A silent uninstall takes `/DELETEDATA=1` for the same (used by the CI test). During an update (the old version's uninstaller runs with `--updated`) nothing but the program is removed. Models and Runtimes are never touched. A Runtime still running keeps its log in `%TEMP%\\reator-llm-local` open and Windows keeps that file; uninstalling never switches a Runtime off, so that log stays until the Runtime stops and the next uninstall or a manual delete removes it.
- **Fuses**: all of ADR-0009's, through electron-builder's `electronFuses`. Verified: `ELECTRON_RUN_AS_NODE=1 "Reator LLM Local.exe" -e …` doesn't run the script, it opens the app.
- **Code signing: none in 1.0**, as planned, but for a different reason than "SmartScreen only warns". Measured on the reference machine with Smart App Control enforcing: the unsigned packaged exe, even marked as downloaded from the Internet, opened and ran its Daemon with no code-integrity event, while Electron's stock `electron.exe` (used by `npm run desktop`) is blocked. Smart App Control decides per file from cloud reputation, so a new unsigned build may be blocked on other machines; the README says so and offers `npm start` + the browser. Signing (SignPath Foundation first, an OV certificate as fallback) comes in a 1.0.x with its own ADR, and must cover Electron's unsigned DLLs and the bundled `elevate.exe` too.
- **Auto-update and Start with Windows: deferred** to 2.0. Both are visible features (the update notice in the tray and the top bar, a new tray toggle), 1.0 adds none, and updating an unsigned app through Smart App Control is the case signing should settle first. No `latest.yml` or `.blockmap` is published until then.
- **Release workflow** (`.github/workflows/release.yml`, on `v*` tags): checks that the tag matches the version, runs the five checks, `npm run dist`, the clean-machine test without Ollama, writes `SHA256SUMS.txt`, and publishes the Release with both files, the hashes and the notes of that version from `CHANGELOG.md`. Nothing is published if a step fails.
- **Clean-machine test** (`scripts/installer-smoke.ps1`, run by `.github/workflows/installer.yml` on packaging PRs and on demand, with Ollama): fuse check, silent install (exe, shortcuts, Installed apps entry), open (Daemon in a utility process, UI served, no Node needed), Ollama installed then `qwen3:0.6b` loaded and tested through the Daemon, quit (the Daemon ends, the Runtime keeps answering), uninstall keeping the data, reinstall, uninstall deleting it, portable start. A fresh GitHub runner is the clean machine; there is no second machine without Smart App Control. Not covered: clicking the tray's "Sair" and the uninstall page by hand (silent mode shows no pages), so the runner takes screenshots of the window instead.

## Consequences

- The installed and portable executables carry the Reator icon in Explorer, the taskbar, the shortcuts and the installer. `npm run desktop` still runs Electron's own `electron.exe` (Electron's icon in Explorer; blocked by Smart App Control on the reference machine).
- Releases are ~120 MB (installer) and ~110 MB (portable): Electron plus the bundled Daemon and UI.
- electron-builder brings build-time dependencies with npm audit findings (e.g. `tar`); they run only on the build machine and in CI, never ship in the app.
- The tray means the Daemon runs until "Sair" or shutdown: ~100 MB and ~0.2% CPU for the metrics loop (ADR-0005).

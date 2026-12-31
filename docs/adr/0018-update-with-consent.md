# In-app update, only with the user's consent and a click per step

Status: **in effect** from 1.1.0, amended by ADR-0024 (one click for the whole update, also from a browser tab and when running from source). Changes ADR-0007 ("Auto-update … deferred to 2.0"; "No `latest.yml` or `.blockmap` is published") and adds a preload to the window described in `docs/ARCHITECTURE.md` ("Sandbox, context isolation…").

## Decided

Checking for a new version is the first connection to the outside the Reator would make **without a click** (until now only "Recuperar" from Hugging Face went out, ADR-0016, on the user's click). It happens only after the user says yes, and nothing is downloaded or installed without a click.

- **The first question.** The desktop app's first window asks "Verificar se há versão nova do Reator?" with **Verificar automaticamente** or **Só quando eu pedir**, and says what is sent: the request goes to GitHub Releases, GitHub sees the IP address as any site does, and nothing about models, history or the machine goes with it. Until it is answered, nothing is checked. Closing the question with "×" answers nothing; it comes back next start. _Update (2.2)_: it is a card in the corner and no longer a window over the screen, because it hid the app from whoever opened it for the first time; it doesn't take the focus, and gives its place to the card of an update asked for by hand. The answer lives in the Daemon's `settings.json` as `updates: { check: "auto" | "manual" | null, skipped }`, changed later in **Atualizações** (the round button in the top bar), which also has **Procurar atualização agora**; the tray has it too.
- **Checks.** With "auto", at start (after 10 s) and every 6 h; with "manual", only on "Procurar atualização agora". A version set aside with "Agora não" (`skipped`) isn't offered by automatic checks until a newer one comes out; asking by hand still shows it.
- **Each step is a click.** A new version → a card in the corner (and a tray balloon once per version) with what changed (the first 8 lines of the release notes in the app's language; the notes begin in Portuguese, with the English below, because 1.1.0 shows their first 8 lines whatever they are), **Baixar** or **Agora não**. Downloading → progress and **Cancelar**; the installer's **SHA-512 from `latest.yml`** is checked by electron-updater, the download is differential when the server allows (`.blockmap`). Downloaded → **Reiniciar e atualizar** or **Depois**. electron-updater runs with `autoDownload: false`, `autoInstallOnAppQuit: false` and `disableWebInstaller: true`: the Reator never downloads, installs or restarts on its own.
- **Never in the middle of something.** "Reiniciar e atualizar" first asks the Daemon whether a load, a start, a Teste de modelo, a download (`pull`) or a recovery is running; while one is, the card says "Esperando: carregando qwen3:8b no Ollama" and the install starts by itself when it ends ("Depois" cancels the wait).
- **Runtimes untouched.** The Reator opens the installer itself (`--updated /S --force-run`, detached) and quits only once the installer has started; it does not use `quitAndInstall`, which quits before knowing whether the installer opened and retries through `elevate.exe` (an admin prompt) on `EACCES`. The installer replaces the app in its per-user folder; the data folder (`%LOCALAPPDATA%\reator-llm-local`) is not touched; Runtimes keep running as when the app is closed (ADR-0007). If Windows refuses to open the installer the app stays open and says so (below).
- **Portable exe.** It can't replace itself while it runs. "Baixar" saves `Reator-LLM-Local-<versão>-portatil.exe` in Downloads (never over an existing file: a free name, written to `.download` and renamed), checks its **SHA-256 against `SHA256SUMS.txt`** of the same release, and opens the folder. The user closes this one and opens the new one.
- **The feed.** The release publishes `latest.yml` and the installer's `.blockmap` with the installer, all covered by `SHA256SUMS.txt`; `scripts/check-update-feed.mjs` checks before upload that `latest.yml` matches the installer (version, name, size, SHA-512) and that the installed app's `app-update.yml` points to `GuiMRDS/reator-llm-local`. Drafts are invisible to the updater; only a published release is offered.
- **Only the desktop.** The web UI in a browser has no updater and shows no question, card or button. The window gets a **preload** (`contextBridge`, the window stays sandboxed with context isolation) exposing only `window.reatorUpdates` (`status`, `check`, `download`, `cancel`, `skip`, `later`, `install`, `openFolder`, `policyChanged`, `subscribe`); the main process answers only to pages served from `http://127.0.0.1:<porta do Daemon>/`.

## Accepted risk: an unsigned installer

The installer is **not signed** yet (ADR-0007). The SHA-512 it is checked against comes from the same GitHub release, so it protects against a broken or tampered download in transit, not against someone who controls the release. electron-updater's signature check is off on purpose (`win.verifyUpdateCodeSignature: false`; without a `publisherName` 6.x skips it anyway, and 7.x would refuse every update). When the SignPath Foundation signature arrives (ROADMAP), `win.signtoolOptions.publisherName` gets the certificate's subject and the check goes on: an installer not signed by that name is then refused before it runs.

**Smart App Control.** Measured on the reference machine with it **on** (never switched off): updating 1.1.90 → 1.1.91 (test builds, local feed) worked end to end; the same flow to 1.1.92 was **blocked** (`spawn UNKNOWN`, Code Integrity event 3077), and running that file from Explorer is blocked too, since the verdict is per file, from its cloud reputation. The app then stays open and says it: "O Controle Inteligente de Aplicativos do Windows bloqueou o instalador, que ainda não é assinado… Continue nesta versão… Não desligue essa proteção por causa do Reator", with "Abrir pasta", "Tentar de novo" and "Fechar". Signing is what settles this.

## Why

- The README promised that nothing leaves the machine; checking for updates breaks that unless the user agrees first, so the question comes before the first request and says exactly what GitHub sees.
- A local panel that restarts by itself could cut a 45 s load or a running Teste de modelo short; every step being a click, and waiting for what is running, keeps the user in charge.
- electron-updater (already part of electron-builder) handles the feed, the SHA-512, differential downloads and NSIS; writing our own would mean writing the same checks again.

## Considered Options

- **Notify only, link to the release page**: no download inside the app, but the user still has to download, find and run the installer; the SHA check would be on them.
- **Default to automatic checks**: what most apps do, but it would be the first outside connection without asking.
- **`quitAndInstall`**: quits before knowing whether the installer opened, so a Smart App Control block leaves the user with no app and no update.

## Consequences

- The CI end-to-end test of the update (an old build pointed at a local feed, the new version served from `127.0.0.1`) never touches the public release; the test config only swaps `publish` for a `generic` provider.
- electron-updater keeps its download in `%LOCALAPPDATA%\@reator-llm-localdesktop-updater` (`pending\`); it is a cache, not the Reator's data.
- `electron-updater` pulls an old `semver` (ReDoS advisory); the root `package.json` overrides it to `^7.8.6`.
- macOS (2.0, ADR-0008) cannot update an unsigned, unnotarized app in place; there the same card will only link to the release.

# AGENTS.md — Reator LLM Local

Local panel (web + Electron desktop) to watch and control the AI **Runtimes** on this machine (Ollama, LM Studio, llama.cpp), on Windows 11, Linux and macOS. Network access is still to come (ADR-0008).

**One name, never renamed again:** the product is "Reator LLM Local"; everything machine-facing is `reator-llm-local` (repository `GuiMRDS/reator-llm-local`, npm scope `@reator-llm-local/*`, `APP_ID`, data folder `%LOCALAPPDATA%\reator-llm-local`, Windows app id `local.reator-llm-local`). Changing any of them needs a data migration and breaks the Desktop ↔ Daemon handshake.

Read before changing things:

- `docs/ARCHITECTURE.md` — modules, interfaces, Daemon API, testing layers.
- `docs/README.md` — every ADR with its decision in one line. A change that touches a decision starts by reading its ADR.
- `GLOSSARY.md` — domain words. Name things with them (Runtime, Provider, Ação, Instância carregada, Agente local, Histórico, Servidor local…).
- `package.json` scripts — the commands. `README.md` — how a user runs it.

## Done means

Every change ends with all five green, the same checks CI runs on every PR, one workflow each in `.github/workflows/` (ESLint also fails on warnings):

`npm run typecheck` · `npm run lint` · `npm run format:check` · `npm test` · `npm run build`

A visible change also ends verified in the running app: the `reator-verify` skill (`.claude/skills/reator-verify/SKILL.md`) has the procedure.

## Invariants

These hold the security and the user's promises. A change that bends one is an ADR first.

- **Only the Daemon touches Runtimes.** The web UI talks to the Daemon (`127.0.0.1:4317`, REST + SSE) and nothing else. The Daemon keeps its guards: Host header must be `127.0.0.1|localhost:<port>` (DNS rebinding), POSTs must be `application/json`, no auth because it binds to localhost (ADR-0002).
- **A fixed set of Actions** (start, stop, load, unload, cancel, delete, pull, recover) runs a fixed set of commands, through `CommandRunner` with an executable allowlist. New capabilities become new Actions, never "run this command".
- **Runtimes start through the launcher** (`CommandRunner.spawn`, ADR-0006): hidden console, outside the Daemon's process tree. That is what keeps terminal windows from popping up and Runtimes alive when the Daemon dies. Starting a Runtime any other way brings both problems back.
- **Closing the app or the Daemon never switches a Runtime off.**
- **Cancelling and unloading only touch processes and memory, never model files.** `delete` and `recover` are the only Ações that touch model files, only by the user (after a confirmation, for `delete`) and never through agents (MCP or Gateway); GGUFs go to the Recycle Bin and come back from it (or from Hugging Face), Ollama models through its own API, and nothing is ever written over an existing file (ADR-0016).
- **Observing LM Studio goes over HTTP and `.gguf` scans**: every `lms` command wakes the LM Studio service, so `lms` is for Actions only (ADR-0003).
- **Servidores is read-only**: the Daemon only sends GETs to the addresses it lists, except the Teste de modelo the user starts (one bounded question to a model the server exposes, ADR-0010); it never starts, stops, loads or unloads anything on a server it doesn't own (ADR-0008).
- **A Teste de modelo never loads a model** and holds the Runtime's lock like an Ação; the Histórico keeps its numbers, never the question or the answer (ADR-0010).
- **The MCP only changes state at the Controle level, always through the Supervisor** (ADR-0011, ADR-0012): the read tools get a `ReatorReadView` (getters) and the control tools only `perform` and `test`, with the same locks as the buttons; never the ServerDirectory. It is off by default, every agent request becomes an Aviso and a Histórico event, and calls reach the Histórico without their arguments.
- **The Gateway forwards a closed list of routes, never starts a Runtime, loads a model only if the user allows it, and never stores the text of requests or answers** (ADR-0013). It takes no Runtime lock; the agent's "API key" is only its name and is never forwarded.
- **What is specific to a system lives behind `Platform`, `MetricsSource`, `CommandRunner` and its `Trash`** (ADR-0019, ADR-0021), so the shared schemas, the Supervisor and the web stay portable. The web never asks which system it is: it shows the words of `settings.host`.
- **Never `sudo`, never an administrator password.** A Runtime run by a system service is shown, measured and used, never switched on or off (ADR-0019). Only CI scripts use the runner's `sudo`.
- **Never `--no-sandbox`** in the desktop app (ADR-0022).

## Web UI

- **Logic and visuals stay apart.** Logic: `apps/web/src/api/`, `hooks/useDashboard.ts`, `logic/*.ts` (pure, unit-tested). Visuals: `components/*` (props in, callbacks out) and `styles.css`. Swapping the design must not touch logic.
- **Screen tests find elements by role and accessible name**, never by CSS class, so a restyle keeps them valid.
- **Reator design system**: tokens at the top of `styles.css`; the reference page is `design/reator/design-system.html` (plain HTML/CSS/JS, offline — no CDNs anywhere). Yellow `--yellow` = the AI / "in use", cyan `--coolant` = the machine / memory, graphite = idle. Motion only with a reason: an endless animation needs something in progress (`logic/working.ts`), because it redraws the window at the monitor's rate.
- **Layout**: every tab fits the screen without page scroll from ~900×600 up (long lists scroll inside their own panel); content up to 1600 px, centered; below 900 px wide the page scrolls normally.
- **Accessibility**: text colors are `--text`, `--muted`, `--dim` (all ≥ 4.5:1 on every surface); tabs follow the WAI-ARIA tabs pattern; charts have a "Tabela" view; keyboard focus shows a yellow ring.

## Language

- Everything the app shows is in **Brazilian Portuguese and English** (ADR-0023): UI text, notices, history entries, menus, installer. Write both side by side, `tr("Ligado", "On")`, where the text is needed: a `tr` that runs while a module loads keeps the wrong language (use a function or a getter). `apps/web/test/language.test.tsx` fails on both mistakes.
- Numbers go through `fmtNum` / `formatBytes` ("5,2 GB" / "5.2 GB"), dates and times through `logic/dates.ts`.
- Text that is a key on disk or compared by code is never translated.
- Every document is in **English** (README, GLOSSARY, CHANGELOG, `docs/`), and so are code, comments, identifiers, commit messages and everything the MCP answers (tool names, descriptions, summaries): agents read it (ADR-0011). Documents name tabs and buttons as the screen does, in Portuguese, with the English in parentheses.
- `README.pt-BR.md` and `CHANGELOG.pt-BR.md` are the Portuguese versions of `README.md` and `CHANGELOG.md`: a change to one goes to the other in the same PR. The release's notes, which the app shows in "O que mudou", come from both changelogs, Portuguese first (`scripts/release-notes.mjs`).

## Workflow

- One branch per change → commits → PR → CI green → merge. The user decides commits, pushes and merges; ask when they haven't said.
- **Never skip CI.** Merge only when every check that ran on the PR is green, on the three systems, the packaging ones included. Pending or cancelled is not green: run it again and wait. A real failure is fixed, never worked around. One exception, the user's decision: when GitHub has no Mac to give, `Tests (macOS)` and `Packages (macOS)` are skipped with a warning (`scripts/mac-result.mjs`); say so when reporting. The release never skips its Mac.
- Commit messages: `type(scope): summary` (`feat`, `fix`, `design`, `docs`, `chore`, `ci`) with a body that says why.
- PR bodies use **Summary** (diff-style sketch), **Evidence** (before/after, real output) and **Merge Danger** (door, blast radius).
- A decision that is hard to reverse gets an ADR in `docs/adr/` (next number) and a line in `docs/README.md`; new domain words go to `GLOSSARY.md`.
- The pre-commit hook (Husky + lint-staged) runs ESLint `--fix` and Prettier on staged files, so files can change during a commit: re-read before editing them again.

## Gotchas

- **TypeScript stays on `~6.0`**: typescript-eslint doesn't support 7 yet.
- **Electron stays on 45.5**: Windows Smart App Control blocks the native unzip module of Electron's installer (`ERR_DLOPEN_FAILED`, "Uma política de Controle de Aplicativo bloqueou este arquivo"), leaving no `electron.exe`. Fix: README → "If something goes wrong".
- **Restarting the Daemon**: stop only its own PID (`node … daemon.mjs`), never its process tree. Under `npm start` its parent, the starter (`starter.mjs`, ADR-0024), ends with it.
- **The user may be using the app while you work**: a Runtime switched on or a history cleared that you didn't cause is theirs. Leave Runtimes in the state you found them; switch off only what you switched on.
- **Ollama's first start takes ~40 s** (GPU discovery); loading `qwen3:8b` cold ~45 s. **LM Studio's `lms server start` fails on the reference machine** (stale `llmster-pid.lock` of LM Studio itself; leave it alone).
- **PowerShell 5.1 reads `.ps1` files as ANSI**: keep scripts ASCII. `Set-Content -Encoding utf8` writes a BOM; the Daemon's JSON loaders strip it, other readers may not.
- **Linux and macOS are proven in CI**, not on the reference machine: `test.yml` and `typecheck.yml` run for the three systems (the macOS typecheck on a Linux machine with the Mac's packages), `packages.yml` installs and opens the packages. On a branch whose PR isn't based on `main`, start them with `gh workflow run <file> --ref <branch>`. A macOS job cancelled after 15 min with no steps never got a runner: on a PR or `main` it is skipped, in `release.yml` run it again.
- **Data the app writes** (Windows; the other systems are in README → "Files the app writes"): `%LOCALAPPDATA%\reator-llm-local\` (`activity.json`, `cache.json`, `llamacpp.json`, `ollama.json`, `profiles.json`, `removed.json`, `servers.json`, `settings.json`, `usage.json`) and `%TEMP%\reator-llm-local\` (Runtime stdout/stderr logs). The desktop updater caches its download in `%LOCALAPPDATA%\@reator-llm-localdesktop-updater\` (ADR-0018). Deleting `cache.json` makes model kinds show "—" until the Runtime runs once.

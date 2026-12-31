# Changelog

[Português](CHANGELOG.pt-BR.md)

Every change the user notices, by version. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the versions follow [Semantic Versioning](https://semver.org/). Each feature points to the decision (ADR) that explains it. Names of tabs and buttons are the ones on screen, in Portuguese, with the English in parentheses.

## [Unreleased]

### Changed

- **The question about checking for new versions** is now a card in the corner, no longer a window over the first screen. The choices are the same, and nothing is checked before you answer ([ADR-0018](docs/adr/0018-update-with-consent.md)).

### Added

- **Iniciar com o Windows** (Start with Windows), in the tray's menu of the installed app: off until you turn it on. The app opens in the tray, without a window, and starts no runtime ([ADR-0007](docs/adr/0007-desktop-packaging-and-tray.md)).
- **Próximo passo** (Next step): without any model, Controle (Control) says what to do next instead of showing an empty list: where to install a runtime, starting Ollama, or downloading the first model through it, with a small one suggested, the progress and **Cancelar** (Cancel) ([ADR-0016](docs/adr/0016-delete-and-download-models.md)).
- **Runtimes that aren't installed** now have a link to their official website.

### Fixed

- Without any model, the list no longer says "Nenhum modelo neste filtro" (No models in this filter), as if the filter were to blame.

## [2.1.2] - 2026-12-31

A maintenance version, with no new features: the top of the screen fits whole in the browser, and telling us what went wrong is easier.

### Changed

- **Linux and macOS are now presented as beta**: automated tests install and open the Reator on both, but people still have to confirm it on real machines. Nothing changed in the app. [Tell us how it went on yours](https://github.com/GuiMRDS/reator-llm-local/issues/new?template=real-machine.yml).
- **Reports in English or Portuguese**: GitHub has forms for errors and ideas, and security problems can be reported in private ([SECURITY.md](SECURITY.md)).

### Fixed

- **The RAM text is no longer cut in the browser** in windows about 1,280 px wide: there the bar makes room for the numbers, as the desktop app already did. At some smaller widths the top of the screen also went slightly past the page.

### Known limits

- **On Windows, the first launch of each version takes several seconds**, also after an update: Windows checks the program, which isn't signed yet, before letting it run. The next ones are fast.

## [2.1.1] - 2026-12-30

The Reator is **lighter**: with its window open and the AI idle, it uses about 12 times less processor on the machine where it was measured, and it takes less space.

### Changed

- **Much less processor use with the window open**: lights and beams now move only while the AI is working (answering, loading, or with an action in progress). With the AI idle they stay lit and still.
- **Smaller app**: only the Portuguese and English texts of Chromium come along. On Windows, about 8 MB less to download and 46 MB less on disk.

### Fixed

- **Ligar (Start) no longer reports an error** when Ollama's own app starts its server at the same moment: the Reator recognizes it and shows Ollama as on.

## [2.1.0] - 2026-12-26

The Reator now updates itself **with one click, without going to GitHub**, on Windows, Linux and macOS, from the desktop app or the browser. Nothing is downloaded or installed without that click, and the runtimes stay on.

To get this version from 2.0.0: on Windows, by the app's update button, as before; on Linux and macOS, by the release page, one last time; from source, with `git pull`, `npm install` and `npm start`.

### Added

- **Atualizar agora** (Update now): one click downloads the new version, checks it, waits for anything in progress and restarts the Reator, without going to GitHub. **Só baixar** (Download only) keeps the restart for later ([ADR-0024](docs/adr/0024-update-without-leaving-the-reator.md)).
- **Updating from the browser**: with the desktop app open, a browser tab shows the same update button and reloads by itself in the new version.
- **Updating when running from source**: with `npm start`, the page updates the folder to the latest release and restarts by itself. The new version is prepared apart, and the previous one comes back if it doesn't open.
- **Updating on Linux and macOS**: the Reator downloads and checks the package. The AppImage replaces itself and restarts; the `.deb` opens in the system's installer, and then the Reator offers to restart; on macOS the `.dmg` opens and the Reator closes, for you to drag the new version to Applications.

## [2.0.0] - 2026-12-24

The Reator now also runs on **Linux** and **macOS**, with the same guarantees as on Windows: closing the app never switches a runtime off, nothing starts or gets deleted without you, deleted models go to the system's trash, and everything answers only on `127.0.0.1`.

### Added

- **Packages for Linux and macOS**: `.deb` (recommended on Ubuntu) and AppImage, x64; `.dmg` for Apple Silicon and for Intel. On macOS the Reator sits in the menu bar; on Linux, in the tray, or minimized when the desktop has none ([ADR-0022](docs/adr/0022-linux-and-macos-packages.md)).
- **The app in English**, besides Portuguese: the whole screen, notices, tray, menus and the Windows installer. It follows the system's language, and the globe at the top of the screen changes it. Events already in the Histórico (History) keep the language they were written in ([ADR-0023](docs/adr/0023-app-in-two-languages.md)).
- **Runtimes that run as a system service** (Ollama installed on Linux, for example): the Reator shows, measures and loads models on them, but doesn't switch the service off, and the screen explains why. It never asks for an administrator password ([ADR-0019](docs/adr/0019-platform-seam.md)).
- **Desempenho (Performance) on Linux and macOS**: CPU, memory, disk, network, GPU (NVIDIA and AMD on Linux, Apple on macOS) and how much each runtime uses.
- **Unified memory on Macs with Apple Silicon**: the CPU and the GPU use the same memory, so the memory assistant does a single calculation. The predicted speeds haven't been checked on a real Mac yet; model tests correct them ([ADR-0020](docs/adr/0020-unified-memory.md)).
- **The trash on Linux and macOS**: deleting and recovering GGUF files works as on Windows ([ADR-0021](docs/adr/0021-trash-on-every-system.md)).

### Fixed

- **Narrow windows:** between 900 and 1,100 px the two halves of Desempenho were drawn over each other; now they scroll in one column. In Controle (Control), below ~1,060 px, the title was hidden behind the top bar; now the three runtimes stay side by side. The **Atividade** (Activity) button no longer disappears in the browser in windows up to ~1,380 px wide, and "2 modelos" is no longer cut off on the runtime's card.

### Known limits

- **On Linux and macOS, a new version is only announced**: the button opens the release page.
- **The app isn't signed yet.** On macOS the first launch has to be allowed in System Settings: see "Download" in the README.
- **The AppImage doesn't open on Ubuntu 24.04 or later**, which doesn't let an AppImage use the sandbox: use the `.deb`.

## [1.1.0] - 2026-12-16

### Added

- **Updates inside the app, only if you allow them.** The first time it opens, the Reator asks "Verificar se há versão nova do Reator?" (Check for a new version of the Reator?): **Verificar automaticamente** (Check automatically: when it opens and every 6 h) or **Só quando eu pedir** (Only when I ask). Nothing is checked until you answer. Each step is a click of yours: **Baixar** (Download: the file is checked against the release's SHA-512) and **Reiniciar e atualizar** (Restart and update), which waits for a load or a model test to finish and never switches a runtime off. The portable version saves the new one to Downloads, checked against `SHA256SUMS.txt`. The choice is in **Atualizações** (Updates), at the top of the screen, and "Procurar atualização agora" (Check for updates now) is also in the tray ([ADR-0018](docs/adr/0018-update-with-consent.md)).
- **LM Studio also warns before a model that doesn't fit.** As with Ollama, before loading, the Reator adds up the model's weights and the context cache and compares them with the free memory; if it doesn't fit, it offers **Carregar assim mesmo** (Load anyway) or **Limitar a N tokens** (Limit to N tokens). Models it can't measure (MLX, or without the context in the file) load as before ([ADR-0017](docs/adr/0017-full-context-by-default.md)).

### Fixed

- **The Daemon closes at once with Ctrl+C**, even with the dashboard open in a browser. Before, the page's live-update connection held it open; now it closes the connections and, as a last resort, exits after 3 s.
- **In the app, the Atividade button is back at the window's default size.** In windows narrower than ~1,480 px it shrank until it disappeared; now "LLM LOCAL", the words "ao vivo" (live) and the "RAM" label make room for it.

### Security

- **The installer isn't signed yet.** The SHA-512 that checks the update comes from the same release, so it protects the download, not the release itself. With Smart App Control on, Windows may block the new installer; the Reator then stays open on the current version and explains what happened. Signing (SignPath) solves this and is on the [ROADMAP](docs/ROADMAP.md).

## [1.0.1] - 2026-12-14

A maintenance version, with no new features. It is the first version published for download: the 1.0.0 release was never published because CI's install test failed on a mistake in the test itself.

### Fixed

- **A restarted Reator no longer forgets that it was the one that started Ollama.** If Windows briefly locked the file where the Reator notes this (an antivirus scanning it, for example), the Reator started treating Ollama as started by another program, and **Desligar** (Stop) also closed the Ollama app in the tray. Now it reads the file again on the next check, and the file is always written whole.
- **The release's files are checked before they are published**: CI downloads the installer and the portable version back and checks their SHA-256 against `SHA256SUMS.txt` before making the release public ([ADR-0007](docs/adr/0007-desktop-packaging-and-tray.md)).

## [1.0.0] - 2026-12-09

The first version to download: a local dashboard to watch and control Ollama, LM Studio and llama.cpp without a terminal. Everything runs on `127.0.0.1` and no data leaves the machine.

### Added

- **Installer and portable version for Windows** (x64): the installer is per user, without asking for an administrator; both use the same data folder. Uninstalling keeps the history, unless you tick "apagar também meu histórico" (also delete my history), and never touches models or runtimes. The executable isn't signed yet: see "Download" in the README ([ADR-0007](docs/adr/0007-desktop-packaging-and-tray.md), [ADR-0009](docs/adr/0009-daemon-in-a-utility-process.md)).
- **Controle** (Control): start and stop runtimes, load and unload models, and cancel what is starting or loading, undoing what had begun without touching the model's files. Runtimes run without terminal windows and outside the Reator's process tree, so closing the app never switches a runtime off ([ADR-0002](docs/adr/0002-standalone-daemon-on-fixed-localhost-port.md), [ADR-0003](docs/adr/0003-runtime-on-off-semantics.md), [ADR-0006](docs/adr/0006-runtimes-start-outside-the-daemon-tree.md)).
- **Desktop app in the tray**: closing the window only hides it, and the Reator keeps recording metrics and history until you click **Sair** (Quit) ([ADR-0001](docs/adr/0001-electron-as-thin-desktop-shell.md), [ADR-0007](docs/adr/0007-desktop-packaging-and-tray.md)).
- **Desempenho** (Performance): CPU, memory, disk, network and GPU laid out like the Task Manager, next to how much of the machine each runtime uses, with charts of the last 60 s that also turn into tables ([ADR-0005](docs/adr/0005-windows-metrics-from-one-cim-loop.md)).
- **Teste de modelo** (Model test): a short question to a model that is already in memory, with the answer, the time to first token and the tokens per second; for embedding models, the dimensions. It never loads a model, and the Histórico (History) keeps only the numbers ([ADR-0010](docs/adr/0010-model-test-one-question.md)).
- **llama.cpp managed by the Reator**: one `llama-server` per loaded model, from a closed execution profile; the Reator never downloads programs ([ADR-0014](docs/adr/0014-llamacpp-managed-runtime.md)).
- **Assistente de memória** (Memory assistant): reads the GGUF file and the free memory and proposes profiles (all on the GPU, experts in RAM, partial, experts on disk), with the estimated memory, the expected speed and the exact command; it never goes past the free memory minus a margin and remembers what each profile measured ([ADR-0015](docs/adr/0015-memory-assistant.md)).
- **Full context by default**: each model uses its own maximum context; limiting it is your choice in Configurar (Configure) ([ADR-0017](docs/adr/0017-full-context-by-default.md)).
- **Armazenamento** (Storage): each disk's space and how much the models take, **Apagar** (Delete) with a confirmation (Ollama through its own API, GGUFs to the Recycle Bin) and the **Removidos** (Removed) list, with the command to download again and **Recuperar** (Recover) from the Recycle Bin, from Hugging Face or through Ollama, never writing over a file ([ADR-0016](docs/adr/0016-delete-and-download-models.md)).
- **Servidores** (Servers): every AI server answering on this machine and the addresses you add, read-only, with **Testar conexão** (Test connection) ([ADR-0008](docs/adr/0008-any-machine-server-optional.md), [ADR-0010](docs/adr/0010-model-test-one-question.md)).
- **Histórico** (History): the timeline of what happened, the use of each model and the tokens spent, kept by the Daemon across restarts ([ADR-0004](docs/adr/0004-activity-history-kept-by-the-daemon.md)).
- **MCP server** for agents (Claude Code, Claude Desktop, OpenCode, Cursor, VS Code), off by default, with three levels: off, read-only and control. At the control level, every request from an agent appears on screen and in the Histórico ([ADR-0011](docs/adr/0011-read-only-mcp-endpoint.md), [ADR-0012](docs/adr/0012-mcp-permission-levels-and-control.md)).
- **Gateway** for coding agents to use the local models through the Reator, with tokens and speed measured per agent and per model. It is off by default, never starts a runtime and never keeps the text ([ADR-0013](docs/adr/0013-gateway-for-agents.md)).

[2.1.1]: https://github.com/GuiMRDS/reator-llm-local/releases/tag/v2.1.1
[2.1.0]: https://github.com/GuiMRDS/reator-llm-local/releases/tag/v2.1.0
[2.0.0]: https://github.com/GuiMRDS/reator-llm-local/releases/tag/v2.0.0
[1.1.0]: https://github.com/GuiMRDS/reator-llm-local/releases/tag/v1.1.0
[1.0.1]: https://github.com/GuiMRDS/reator-llm-local/releases/tag/v1.0.1
[1.0.0]: https://github.com/GuiMRDS/reator-llm-local/releases/tag/v1.0.0

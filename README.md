# Reator LLM Local

[![ESLint](https://github.com/GuiMRDS/reator-llm-local/actions/workflows/eslint.yml/badge.svg)](https://github.com/GuiMRDS/reator-llm-local/actions/workflows/eslint.yml)
[![Prettier](https://github.com/GuiMRDS/reator-llm-local/actions/workflows/prettier.yml/badge.svg)](https://github.com/GuiMRDS/reator-llm-local/actions/workflows/prettier.yml)
[![Typecheck](https://github.com/GuiMRDS/reator-llm-local/actions/workflows/typecheck.yml/badge.svg)](https://github.com/GuiMRDS/reator-llm-local/actions/workflows/typecheck.yml)
[![Tests](https://github.com/GuiMRDS/reator-llm-local/actions/workflows/test.yml/badge.svg)](https://github.com/GuiMRDS/reator-llm-local/actions/workflows/test.yml)
[![Build](https://github.com/GuiMRDS/reator-llm-local/actions/workflows/build.yml/badge.svg)](https://github.com/GuiMRDS/reator-llm-local/actions/workflows/build.yml)
[![License](https://img.shields.io/github/license/GuiMRDS/reator-llm-local)](LICENSE)

**English** · [Português (Brasil)](README.pt-BR.md)

A local dashboard (web and desktop) to watch and control the AI runtimes installed on your machine, without a terminal: Ollama, LM Studio and llama.cpp (the last one managed by the Reator itself, one process per model). Everything runs on your machine and none of your data leaves it. The Reator only connects out when you ask (recovering a model from Hugging Face) or allow it (checking for a new version: see [Updates](#updates)).

![Loading qwen3:8b in Ollama and testing it: the answer arrives with the time to first token and the tokens per second](docs/images/demo.gif)

<sub>Loading a model and clicking **Testar** (Test). Recorded on the reference machine (Ryzen 5 5600GT, RAM almost full, 40,960-token context): the real load took 66 s and is sped up in the GIF, with a note on screen.</sub>

> [!NOTE]
> **The app speaks Brazilian Portuguese and English** (from 2.0.0 on). It follows the system's language; the globe at the top of the screen changes it. This guide gives the names of tabs and buttons in Portuguese, with the English in parentheses.

- Documentation: [docs/](docs/README.md) — architecture and decisions (ADRs)
- What's new: [CHANGELOG.md](CHANGELOG.md) · what's next: [docs/ROADMAP.md](docs/ROADMAP.md)
- Vocabulary: [GLOSSARY.md](GLOSSARY.md)
- For coding agents (Claude, Codex, Cursor…): [AGENTS.md](AGENTS.md) — rules, conventions and gotchas
- Design system (Reator): [design/reator/design-system.html](design/reator/design-system.html) — open it in a browser

## Download

**[Latest version](https://github.com/GuiMRDS/reator-llm-local/releases/latest)** (Linux and macOS, in **beta**, from 2.0.0 on). Pick the file for your system:

| System                                       | File                                            | How to use it                                                                                                                                                     |
| -------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Windows** (recommended)                    | `Reator-LLM-Local-Setup-<version>.exe`          | Installs for your user only, without asking for an administrator, with Start menu and desktop shortcuts.                                                          |
| Windows, no install                          | `Reator-LLM-Local-<version>-portatil.exe`       | Runs directly. It uses the same data folder as the installed one, so both see the same history.                                                                   |
| **Ubuntu and Debian** (beta)                 | `Reator-LLM-Local-<version>-linux-x64.deb`      | Open it with the software center, or `sudo apt install ./<file>.deb`. Only the system's installer asks for your password; the Reator never does.                  |
| Other Linux (beta)                           | `Reator-LLM-Local-<version>-linux-x64.AppImage` | `chmod +x <file>` and open it. On Ubuntu 24.04 or later use the `.deb`: the system doesn't let an AppImage use the sandbox, and the Reator won't open without it. |
| **macOS, Apple Silicon** (M1 or later, beta) | `Reator-LLM-Local-<version>-mac-arm64.dmg`      | Drag the Reator to Applications.                                                                                                                                  |
| **macOS, Intel** (beta)                      | `Reator-LLM-Local-<version>-mac-x64.dmg`        | Drag the Reator to Applications.                                                                                                                                  |

**Uninstalling on Linux and macOS:** remove the package (`sudo apt remove reator-llm-local`), delete the AppImage, or move the app to the Trash. Your data stays: to delete it too, delete the folder in [Files the app writes](#files-the-app-writes).

**Uninstalling on Windows:** Settings → Apps → Installed apps → Reator LLM Local. Your history and settings are kept for a future install, unless you tick **Apagar também meu histórico** (Also delete my history). Models and runtimes are never deleted.

**Updates:** the first time it opens, the app asks whether it may check for a new version. See [Updates](#updates).

Every release comes with `SHA256SUMS.txt`. To check the file you downloaded, `Get-FileHash .\Reator-LLM-Local-Setup-<version>.exe` in PowerShell, `sha256sum <file>` on Linux or `shasum -a 256 <file>` on macOS must give the same hash.

> [!IMPORTANT]
> **Linux and macOS are in beta.** Automated tests install and open the Reator on both, but nobody has confirmed it on a real machine with a GPU yet, and the speeds predicted on Macs come from public tables. Did you try it, whether it worked or not? [Tell us how it went](https://github.com/GuiMRDS/reator-llm-local/issues/new?template=real-machine.yml).

**Requirements**

- **Windows 11**, 64-bit (x64). 64-bit Windows 10 should work, but hasn't been tested yet.
- **Linux**, 64-bit (x64). Tested on Ubuntu 24.04, in CI.
- **macOS** on Apple Silicon, tested in CI. The Intel package is built and checked, but hasn't been opened on an Intel Mac yet.
- At least one runtime installed: **[Ollama](https://ollama.com)**, **[LM Studio](https://lmstudio.ai)** or **[llama.cpp](https://github.com/ggml-org/llama.cpp)** (`llama-server`). The Reator doesn't install or download runtimes.

> [!WARNING]
> **The app isn't signed yet.** On Windows, SmartScreen may show "Windows protected your PC" the first time: click **More info → Run anyway**.
>
> With **Smart App Control** on (Windows Security → App & browser control), Windows decides by each file's reputation and **may block** an unsigned executable with no option to open it ("An Application Control policy has blocked this file"). On the reference machine, with that protection on, the downloaded Reator opened normally, but the Electron used by `npm run desktop` is blocked. If the Reator is blocked, run it from source and use the browser: with [Node 24](https://nodejs.org), `npm install` and `npm start`, then open http://127.0.0.1:4317 (the same interface, just without the tray). Don't turn that protection off because of the Reator: it only comes back by reinstalling Windows.
>
> On macOS, the first time, the system says it couldn't verify the app. Try to open it, go to **System Settings → Privacy & Security** and click **Open Anyway**. You only do this once.
>
> Signing is planned: see the [ROADMAP](docs/ROADMAP.md).

### Updates

From 1.1.0 on, the desktop app asks the first time it opens: **Verificar se há versão nova do Reator?** (Check for a new version of the Reator?)

- **Verificar automaticamente** (Check automatically): when it opens and every 6 hours. **Só quando eu pedir** (Only when I ask): only through the **Procurar atualização agora** (Check for updates now) button, in **Atualizações** (Updates) at the top of the screen or in the tray. Nothing is checked until you answer. You can change it later in **Atualizações**.
- **What leaves the machine:** a request to GitHub Releases, which sees your IP address like any website. Nothing about your models, your history or your machine is sent.
- **Nothing is downloaded or installed without a click from you.** When there is a new version, **Atualizar agora** (Update now) downloads it, checks it (SHA-512) and restarts the Reator in the new version, without going to GitHub. **Só baixar** (Download only) leaves the restart for when you click **Reiniciar e atualizar** (Restart and update), and **Agora não** (Not now) skips that version. The Reator waits for a load or a model test to finish before restarting, never switches a runtime off, and keeps your history and settings.
- **Portable version:** it can't replace itself while running. **Baixar** saves the new one to Downloads, checked against `SHA256SUMS.txt`, and opens the folder; close this one and open the new one.
- **Smart App Control:** as the installer isn't signed yet, Windows may block the update. The Reator stays open on the current version and explains what happened; download the new version once it is signed, or run it from source. Don't turn that protection off.
- **On Linux and macOS**, **Atualizar agora** also downloads and checks (SHA-256), and the card says beforehand what comes next. The **AppImage** replaces itself and restarts. The **`.deb`** opens in the system's installer, which asks for your password (the Reator never does); when it finishes, click **Reiniciar** (Restart). On **macOS** the `.dmg` opens and the Reator closes: drag the new version to Applications and open it. Versions up to 2.0.0 only open the release page.
- **In the browser, with the desktop app open**, the page has the same button: it updates the app and reloads by itself.
- **Running from source (`npm start`)**, the page has the same button. It downloads the release's code from GitHub and its dependencies from npm, builds them in a separate folder and only then swaps and restarts, in the same terminal; if the new version doesn't open, the previous one comes back. It needs a clone of this repository on `main`, without changes of yours; otherwise it says why, and you update with `git pull` and `npm install`.

## Features

| Feature                                      | What it does                                                                                                                                                                                 | Decisions                                                                                                                                                                              |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Controle** (Control)                       | Starts and stops runtimes, loads and unloads models and cancels what is starting or loading, without opening terminal windows. Closing the app never switches a runtime off.                 | [0002](docs/adr/0002-standalone-daemon-on-fixed-localhost-port.md), [0003](docs/adr/0003-runtime-on-off-semantics.md), [0006](docs/adr/0006-runtimes-start-outside-the-daemon-tree.md) |
| **Teste de modelo** (Model test)             | One short question to a model that is already in memory: the answer, the time to first token and the tokens per second. Never loads a model.                                                 | [0010](docs/adr/0010-model-test-one-question.md)                                                                                                                                       |
| **Assistente de memória** (Memory assistant) | Reads the GGUF file and the free memory and proposes profiles for llama.cpp (all on the GPU, experts in RAM, partial, experts on disk), with the memory, the expected speed and the command. | [0014](docs/adr/0014-llamacpp-managed-runtime.md), [0015](docs/adr/0015-memory-assistant.md), [0017](docs/adr/0017-full-context-by-default.md)                                         |
| **Armazenamento** (Storage)                  | How much each disk has free and how much the models take; delete with a confirmation (GGUFs go to the Recycle Bin) and recover the removed ones.                                             | [0016](docs/adr/0016-delete-and-download-models.md)                                                                                                                                    |
| **Agentes** (Agents: MCP and Gateway)        | An MCP server with three levels (off, read-only, control) and a Gateway through which coding agents use the local models, with their tokens measured. Both are off by default.               | [0011](docs/adr/0011-read-only-mcp-endpoint.md), [0012](docs/adr/0012-mcp-permission-levels-and-control.md), [0013](docs/adr/0013-gateway-for-agents.md)                               |
| **Histórico** (History)                      | The timeline of what happened, the use of each model and the tokens spent, kept by the Daemon. Only numbers, never the text of questions and answers.                                        | [0004](docs/adr/0004-activity-history-kept-by-the-daemon.md)                                                                                                                           |

## The tabs

**On every tab:** the last event + **Atividade** (Activity: a quick history with a counter of new events), the connection to the daemon, and RAM.

- **Full screen, no scrolling** from ~900×600 up; long lists scroll inside their own panel. On smaller screens (phones) the page scrolls normally.
- **Portuguese and English** (from 2.0.0 on): the app follows the system's language, and the globe at the top of the screen changes it. Numbers follow: "5,2 GB" or "5.2 GB".
- **Accessible:** tabs you can move through with the keyboard (arrows, Home, End) and that screen readers announce, visible focus (yellow ring), AA text contrast, charts with a table version.

The paths of the user's folders are blurred in the screenshots.

### Controle (Control)

Each runtime as a core (memory ring, live state) with **Ligar/Desligar** (Start/Stop), and the model library with **Carregar/Descarregar** (Load/Unload), filters and RAM/VRAM use. While something is starting or loading, **Cancelar** (Cancel) interrupts and undoes it (without touching the model's files). **Testar** (Test, for models in memory) asks a short question and shows the answer arriving, the time to first token, tokens/s and the total time; for embedding models, it embeds a fixed sentence and shows the dimensions.

Without any model, the list gives way to the **Próximo passo** (Next step): where to install a runtime, **Ligar o Ollama** (Start Ollama), or a field to download the first model through it, with a small one suggested. Nothing is installed, downloaded or loaded without a click.

![Controle tab at 1440×900](docs/images/controle.png)

### Desempenho (Performance)

Two columns side by side: **Computador** (Computer: CPU, memory, disk, network and GPU, laid out like the Task Manager) and **IA local** (Local AI: "Toda a IA", how much of the machine AI is using, and each runtime with the GPU, CPU, VRAM and memory of its processes). Charts of the last 60 s; each one can also be seen as a **Tabela** (Table).

![Desempenho tab at 1440×900](docs/images/desempenho.png)

### Armazenamento (Storage)

Each disk with models (free, taken by models, a warning below 10% or 20 GB free), the models from largest to smallest with **Apagar** (Delete, with a confirmation: how much it frees and the command to download it again; refuses a loaded model), and **Removidos** (Removed): what left the disk, through the Reator or outside it, with **Copiar** (Copy, for the command), **Recuperar** (Recover: from the Recycle Bin, by downloading from Hugging Face or through Ollama, with progress and Cancel; also in the Histórico) and **Esquecer** (Forget).

![Armazenamento tab at 1440×900](docs/images/armazenamento.png)

### Servidores (Servers)

Every AI server answering on this machine (known ports: Ollama, LM Studio, llama.cpp, vLLM, KoboldCpp, Jan…) and the addresses you add, including other machines: the address to copy (Ollama API and OpenAI-compatible) and the models it exposes. It never starts, stops or loads anything; **Testar conexão** (Test connection) sends a short question to the model you choose.

![Servidores tab at 1440×900](docs/images/servidores.png)

### Histórico (History)

Use per model (times loaded, time in memory, time in use, speed of the last test) and the timeline of everything that happened, with model details and durations. A **Limpar histórico** (Clear history) button, with a confirmation. In the **Tokens** view: the tokens spent per model (requests, input, output, time, output/s, the agent that used it most, and model tests) for today, 7, 30 or 90 days, with a chart per day and a **Limpar uso** (Clear usage) button.

![Histórico tab at 1440×900](docs/images/historico.png)

### Agentes (Agents)

**Uso** (Usage): the requests coding agents make to the local models through the **Gateway**, live (agent, model, tokens/s), the **tokens spent** today and in the last 7 days per agent and per model, and the latest requests. **Configuração** (Setup): the **Servidor MCP** (MCP server; level **Desligado / Só leitura / Controle**, that is, off, read-only or control), the Gateway (on/off, refuse or load a model that isn't in memory) and each agent's ready-made configuration with **Copiar configuração** (Copy configuration).

![Agentes tab at 1440×900](docs/images/agentes.png)

### On a phone

The same interface, below 900 px wide. For now the Reator only answers on this machine (127.0.0.1): the phone layout is for small screens, and network access is on the [ROADMAP](docs/ROADMAP.md).

<img src="docs/images/celular.png" alt="Controle tab on a phone (390×844)" width="390">

## Run from source

Needs Node 24, on Windows 11, Linux or macOS. Optional network access is decided in [ADR-0008](docs/adr/0008-any-machine-server-optional.md) and is on the [ROADMAP](docs/ROADMAP.md).

```sh
npm install
npm start          # builds and starts the daemon at http://127.0.0.1:4317 (open it in a browser)
npm run desktop    # Electron app: uses the daemon if one is already running, otherwise starts one
```

**Desktop and tray.** Closing the window only hides it: the app stays in the Windows tray (the Reator icon) and keeps recording metrics and history. Click the icon to open it again; **Sair** (Quit), in the tray menu, closes the app and the daemon it started. **Iniciar com o Windows** (Start with Windows), in the same menu, is off until you turn it on: the app then opens in the tray when you sign in, without a window and without starting any runtime. Only the installed app has it.

On macOS the icon sits in the menu bar, and clicking the Dock also reopens the window. On Linux, if your desktop doesn't show tray icons (GNOME needs an extension), closing minimizes instead of hiding, and **Sair** is in the window's **Reator** menu.

**A runtime that runs as a system service.** Ollama's Linux installer leaves it as a `systemd` service. The Reator shows it, measures it and loads models on it, but doesn't switch it off, because that would need the administrator password, which it never asks for; the screen explains it. The same goes for `launchd` services on macOS ([ADR-0019](docs/adr/0019-platform-seam.md)).

**No terminal windows.** Starting a runtime and loading or unloading models all run in the background: the daemon gives the runtime a hidden console, inherited by everything it starts.

**The runtimes never go down with it.** Closing the daemon or the app — even by killing the process tree, as some terminals do — doesn't switch Ollama or LM Studio off: the daemon starts them outside its own process tree ([ADR-0006](docs/adr/0006-runtimes-start-outside-the-daemon-tree.md)).

### Run a coding agent on a local model (Gateway)

The **Gateway** lets coding agents (Claude Code, OpenCode, Aider, Continue, Cline…) use a local model **through the Reator**, which measures every request: input and output tokens, time to first token, tokens/s and duration. Those numbers show up in the **Agentes** tab ([ADR-0013](docs/adr/0013-gateway-for-agents.md)).

1. Start the Runtime (Ollama or LM Studio) and load the model in the Reator.
2. In **Agentes › Configuração**, switch the **Gateway** on (it is off by default; while off, `http://127.0.0.1:4317/gateway` answers 404).
3. Choose **Gateway**, the Runtime and the agent, click **Copiar configuração** and use it in the agent.

| Agent       | How                                                                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude Code | `$env:ANTHROPIC_BASE_URL = "http://127.0.0.1:4317/gateway/ollama"`, `$env:ANTHROPIC_AUTH_TOKEN = "claude-code"`, `claude --model qwen3:8b` |
| OpenCode    | provider `@ai-sdk/openai-compatible` with `baseURL` `http://127.0.0.1:4317/gateway/ollama/v1` and `apiKey` `opencode`                      |
| Aider       | `aider --openai-api-base http://127.0.0.1:4317/gateway/ollama/v1 --openai-api-key aider --model openai/qwen3:8b`                           |
| Other       | OpenAI API at `…/gateway/<runtime>/v1`, Ollama and Anthropic APIs at `…/gateway/<runtime>`                                                 |

- The **API key** becomes the agent's name in the Reator: it isn't a password and isn't checked.
- The Gateway **never starts a Runtime** (if it is off, it answers 503) and, by default, **refuses a model that isn't in memory** (so nothing loads without you wanting it); choose **Carregar** (Load) to allow it.
- Only chat, embedding and model-listing requests go through; downloading, deleting or creating models never does.
- **Only the numbers** are kept (`usage.json`: requests for 7 days, totals for 90 days), never the text of questions and answers.
- Tokens of cloud APIs (Anthropic, OpenAI) don't go through the Reator and aren't counted.

### Run GGUF models with llama.cpp

The Reator starts llama.cpp's `llama-server` itself, one process per loaded model, so you can choose how the model uses memory ([ADR-0014](docs/adr/0014-llamacpp-managed-runtime.md), [ADR-0015](docs/adr/0015-memory-assistant.md)).

1. **Have a llama-server.** The Reator doesn't download programs: install it with `winget install ggml.llamacpp` (on Linux and macOS, `brew install llama.cpp`) or point to one you already have. With Windows' **Smart App Control** on, the official (unsigned) build is blocked; point to the signed build that ships with LM Studio instead: `%USERPROFILE%\.lmstudio\extensions\backends\llama.cpp-win-x86_64-vulkan-avx2-<version>\llama-server.exe`.
2. **Configurar** (Configure), on the llama.cpp card in the Controle tab: the path of `llama-server` (empty = look in the PATH and in the winget or Homebrew folder) and the folders with your `.gguf` files.
3. **Assistente de memória** (Memory assistant, the layers icon next to Testar): reads the GGUF file and the free memory and proposes **execution profiles**, from fastest to most frugal — **Tudo na GPU** (all on the GPU), **Experts na RAM** (experts in RAM, for MoE models: attention on the GPU, experts in RAM), **Parcial** (partial: some layers on the GPU) and **Experts no disco** (experts on disk: runs with little RAM, but very slowly) — with the estimated VRAM and RAM, the expected speed (high, medium, low) and the exact `llama-server` command to see and copy. The context starts at the **model's maximum**; if it doesn't fit entirely on the GPU, the assistant explains it and offers **the largest context that fits** (or choose from 32k to 4k). A smaller KV cache (q8_0) is optional. It never proposes going past the free memory minus a margin (0.5 GB + 5% of the VRAM, 2 GB of RAM); if nothing fits, it says how much is missing. Profiles that take more than half of the free RAM ask for confirmation. On Macs with Apple Silicon the CPU and the GPU use the same memory: the assistant does a single calculation and doesn't propose splitting the model ([ADR-0020](docs/adr/0020-unified-memory.md)).
4. **Carregar com este perfil** (Load with this profile) starts the model's process (there is no "Ligar"); **Testar agora** (Test now) measures the real tokens/s, which appear next to the estimate the next time and correct this machine's estimates. **Carregar** in the list uses the last profile you chose; with none, it loads at the maximum context if the model fits entirely on the GPU, and otherwise opens the assistant. **Descarregar** ends the process; **Desligar** ends them all. Closing the app switches nothing off.

**No context limit by default** ([ADR-0017](docs/adr/0017-full-context-by-default.md)): the Reator doesn't cut the models' context. In Ollama (when the Reator starts it) and LM Studio, each model uses its own maximum context; to limit it, use **Configurar** on the Runtime's card → "Contexto" (up to 32k, 16k, 8k or 4k tokens). A large context takes more memory.

Each loaded model answers on `127.0.0.1`, on a port between 4400 and 4499, and through the Gateway at `http://127.0.0.1:4317/gateway/llamacpp` (only models that are already loaded: the Gateway and agents using MCP never load a llama.cpp model).

### Use with agents (MCP)

The Reator is also an **MCP server** (Model Context Protocol): agents such as Claude Code, Claude Desktop, OpenCode, Cursor and VS Code can ask what is installed, running and in memory, how much of the machine is free, each model's measured speed, and which model already loaded suits the task. You choose what they may do ([ADR-0011](docs/adr/0011-read-only-mcp-endpoint.md), [ADR-0012](docs/adr/0012-mcp-permission-levels-and-control.md)):

| Level                      | What agents can do                                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **Desligado** (Off)        | nothing: `http://127.0.0.1:4317/mcp` answers 404 (the default)                                                     |
| **Só leitura** (Read-only) | look; nothing starts, stops, loads, unloads or tests models                                                        |
| **Controle** (Control)     | also start and stop Runtimes, load and unload models, cancel and test, with the same locks as the Reator's buttons |

At the Controle level, every request from an agent appears on screen as a notice ("Claude Code pediu: carregar qwen3:8b", that is, "Claude Code asked: load qwen3:8b") and in the Histórico. Changing the level disconnects the agents, which reconnect with the new level's tools.

1. In **Agentes › Configuração**, choose the level of the **Servidor MCP** (it is off by default).
2. Choose the agent, click **Copiar configuração** and paste it into the file shown:

| Agent          | Where                                                         | Configuration                                                                                        |
| -------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Claude Code    | the project's `.mcp.json`                                     | `{"mcpServers":{"reator":{"type":"http","url":"http://127.0.0.1:4317/mcp"}}}`                        |
| Claude Desktop | `%APPDATA%\Claude\claude_desktop_config.json`                 | `{"mcpServers":{"reator":{"command":"npx","args":["-y","mcp-remote","http://127.0.0.1:4317/mcp"]}}}` |
| OpenCode       | `opencode.json`                                               | `{"mcp":{"servers":{"reator":{"type":"remote","url":"http://127.0.0.1:4317/mcp","oauth":false}}}}`   |
| Cursor         | `~/.cursor/mcp.json`                                          | `{"mcpServers":{"reator":{"url":"http://127.0.0.1:4317/mcp"}}}`                                      |
| VS Code        | `.mcp.json` at the workspace root (the same as Claude Code's) | `{"mcpServers":{"reator":{"type":"http","url":"http://127.0.0.1:4317/mcp"}}}`                        |

In Claude Code you can also use `claude mcp add --transport http reator http://127.0.0.1:4317/mcp`. Claude Desktop's file only accepts command-line servers: the `mcp-remote` bridge (a third-party package) needs Node.js.

Read tools: `get_status`, `list_models`, `get_resources`, `list_servers`, `get_model_benchmarks` (the latest model tests in the Histórico) and `recommend_model` (picks among the models **already loaded**), plus `get_token_usage` (tokens spent through the Gateway, per agent and per model). At the Controle level, also `start_runtime`, `stop_runtime`, `load_model`, `unload_model`, `cancel` and `test_model` (only the numbers, never the answer's text); loading takes up to a minute and, after 50 s, the tool answers "still in progress" without cancelling. Resources: `reator://snapshot` and `reator://metrics`. Each query appears in the **Histórico** as "consultou via MCP" (queried via MCP), with the agent's name and the tools, never the parameters; consecutive calls from the same agent become a single event. Only programs on this machine can reach the address.

### Files the app writes

The paths below are for Windows. On the other systems:

|                                           | Linux                                   | macOS                                                                                                                                  |
| ----------------------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Data (`%LOCALAPPDATA%\reator-llm-local\`) | `~/.local/share/reator-llm-local/`      | `~/Library/Application Support/reator-llm-local/`, with an extra `trash.json`: where each model the Reator moved to the Trash ended up |
| Runtime logs (`%TEMP%\reator-llm-local\`) | `~/.local/state/reator-llm-local/logs/` | `~/Library/Logs/reator-llm-local/`                                                                                                     |

On Linux, `XDG_DATA_HOME` and `XDG_STATE_HOME` are respected too.

| Where                                              | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `%LOCALAPPDATA%\reator-llm-local\`                 | `cache.json` (each runtime's last model list), `activity.json` (history, last 200 events), `servers.json` (server addresses you added), `settings.json` (the MCP level, the Gateway, llama.cpp's path and folders, the context limit and the update choice), `usage.json` (the numbers of the requests through the Gateway, never the text), `removed.json` (the Removidos: models that left the disk, with the command to download them again), `llamacpp.json` (the `llama-server` processes the Reator started: model, port, profile) and `profiles.json` (what each memory assistant profile did on this machine: loaded or failed, and the tokens/s measured). |
| `%LOCALAPPDATA%\@reator-llm-localdesktop-updater\` | The downloaded update (`pending\`), only in the desktop app, after you click **Baixar**. It can be deleted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `%TEMP%\reator-llm-local\`                         | `<runtime>.stderr.log` and `.stdout.log`: what the runtime started by the daemon wrote (emptied every time it is started). For llama.cpp, one per port: `llama-server-<port>.stderr.log`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

The project used to be called **LLM Local**: the first time it runs after the rename, the old folder `%LOCALAPPDATA%\llm-local` is moved to the new one, without losing history or cache.

Deleting `activity.json` or using **Limpar histórico** clears the history. No file of your models or runtimes is touched: only the **Apagar** button in the Armazenamento tab deletes a model, after you confirm it (Ollama through its own API; GGUF files go to the system's Recycle Bin or Trash).

### If something goes wrong

Messages are given in Portuguese, with the English in parentheses.

- **"A porta 4317 está ocupada"** (Port 4317 is in use) — another program uses the port: close it or set `REATOR_LLM_LOCAL_PORT`.
- **Ollama doesn't start from the dashboard** — the reason is in the notice and in `%TEMP%\reator-llm-local\ollama.stderr.log`. The first start can take ~40 s (GPU detection).
- **"An Application Control policy has blocked this file" when opening the Reator or `npm run desktop`** — Windows' Smart App Control may block unsigned executables, and neither the Reator nor Electron is signed. Use `npm start` and open http://127.0.0.1:4317 in a browser (see [Download](#download)).
- **On Windows, the Reator takes several seconds to open the first time** (after installing or updating) — Windows checks a program it hasn't seen before it lets it run, and the Reator's is large (~240 MB) and not signed yet. On the reference machine that took 4 to 11 s, once per version; after that the window opens in about half a second. You don't need to turn any protection off.
- **`npm run desktop` says Electron isn't installed** — Windows' Smart App Control may block the native unzip module Electron's installer uses ("An Application Control policy has blocked this file"). Unzip the official zip left in the cache: `Expand-Archive "$env:LOCALAPPDATA\electron\Cache\*\electron-v<version>-win32-x64.zip" node_modules\electron\dist` and create `node_modules\electron\path.txt` with the text `electron.exe`.
- **Update: "A versão X não foi instalada"** (Version X was not installed) — Smart App Control blocked the new installer, which isn't signed yet. Opening it from the folder is refused too, because Windows decides by the file. Stay on the current version, which keeps working; the next one may get through.
- **llama.cpp: "O Windows bloqueou este llama-server"** (Windows blocked this llama-server) — Smart App Control refuses unsigned executables, such as llama.cpp's official builds. In **Configurar**, point to LM Studio's signed `llama-server.exe` (path above). Turning that protection off also solves it, but it only comes back by reinstalling Windows.
- **llama.cpp: "Sem memória para este perfil"** (Not enough memory for this profile) — the model didn't fit as the profile predicted: open the memory assistant and choose a more frugal profile (the failure is noted next to the profile). What `llama-server` wrote is in `%TEMP%\reator-llm-local\llama-server-<port>.stderr.log`.
- **Linux: the Reator AppImage tells you to install the `.deb`** — Ubuntu 24.04 or later doesn't let an AppImage use Chromium's sandbox. The `.deb` registers that permission.
- **macOS: llama.cpp is blocked** — a `llama-server` downloaded with a browser is quarantined. Install it with `brew install llama.cpp`.
- **macOS: "não deixou o Reator tirar o arquivo do Lixo"** (didn't let the Reator take the file out of the Trash) — open the Trash in Finder and use **Put Back**.
- **LM Studio doesn't start** — on the reference machine, `lms server start` fails because of an old `llmster-pid.lock` of LM Studio itself (the app leaves it alone). Meanwhile, start the server from LM Studio: the dashboard detects the running server and shows its models.

## Development

```sh
npm run dev:daemon        # daemon with reload (tsx watch)
npm run dev:web           # Vite at http://localhost:5173, proxying /api to the daemon
npm test                  # tests: logic, daemon, screens, and the real processes and metrics of the system they run on
npm run test:integration  # against the real Ollama: start, load, unload, stop
npm run typecheck
npm run lint
npm run format            # Prettier (format:check only checks)
npm run build             # web + daemon (the desktop builds in npm run desktop)
npm run dist              # the packages of the system it runs on, in release/ (electron-builder)
```

**Tests:** the web's presentation rules and hook; Supervisor, Providers (against a fake HTTP server with recorded real answers), metrics and history in the core; the daemon's API and the MCP (with the SDK's official client); **screen tests** that render the components and use them as a user would; and, on each system, tests with **real processes** (a runtime outside the daemon's tree) and the **real metrics**.

**Automatic quality checks:**

- on every commit, Husky + lint-staged run ESLint (`--max-warnings=0`) and Prettier on the changed files;
- on every pull request, [GitHub Actions](.github/workflows/) runs on Windows, Ubuntu and macOS (Node 24), one workflow per check: types, lint, formatting, tests and build;
- PRs that touch the packages also install and open them on a clean machine of each system.

Variables: `REATOR_LLM_LOCAL_PORT` (default 4317), `OLLAMA_MODELS`, `REATOR_LLM_LOCAL_WEB_DIR`, `REATOR_LLM_LOCAL_DAEMON` (desktop), `INTEGRATION=1` (tests against the real Ollama). The old names `LLM_LOCAL_*` still work.

## Structure

```
apps/daemon      Fastify server: Supervisor, metrics, history, API, MCP (/mcp) and the built UI
apps/web         React + Vite (logic in hooks/, api/, logic/; visuals in components/ + styles.css)
apps/desktop     Electron: Reator-style window, tray, icon in assets/
packages/shared  zod schemas of the API (Snapshot, Action, Metrics, ActivityEvent…) and of the MCP tools
packages/core    Supervisor, Providers (Ollama, LM Studio, llama.cpp), CommandRunner, metrics, history
design/          Reator design system (plain HTML/CSS/JS, offline)
docs/            architecture and decisions (ADRs) — index in docs/README.md
.github/         CI (GitHub Actions)
```

## Changing the look

The logic lives in `apps/web/src/hooks/useDashboard.ts`, `apps/web/src/api/` and `apps/web/src/logic/` (`present.ts`, `performance.ts`, `history.ts` — pure, tested rules). The components in `apps/web/src/components/` only receive props and fire callbacks, and all the visuals are in `styles.css` with the Reator tokens at the top. Changing the design means changing those two, without touching the logic; the screen tests use accessible roles and names (not CSS classes), so they stay valid.

## Help and security

Something went wrong, or something is missing? [Open an issue](https://github.com/GuiMRDS/reator-llm-local/issues/new/choose), in English or Portuguese. Security problems go in private: see [SECURITY.md](SECURITY.md).

## License

[Apache-2.0](LICENSE). Copyright 2026 Guilherme Marinho (see [NOTICE](NOTICE)).

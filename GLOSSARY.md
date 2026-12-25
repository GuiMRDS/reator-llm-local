# Reator LLM Local

Local dashboard to watch and control the AI runtimes installed on the machine and the models they manage, without a terminal.

The interface is in Brazilian Portuguese and English (ADR-0023); the words of the domain were settled in Portuguese, so each term is listed by the word the user sees, followed by its name in the code (_in italics_) and, where the code name doesn't say it, the English. The words to avoid are listed in Portuguese when they are about what the screen says.

## Runtimes

**Runtime** (_Runtime_):
Software installed on the machine that runs models and exposes a local API, such as Ollama, LM Studio or llama.cpp server. It is the term the user sees. llama.cpp is managed by the Reator with one process per loaded model: it has no "Ligar" (Start), it starts when a model is loaded.
_Avoid_: engine, backend, servidor de IA (AI server)

**Provider** (_RuntimeProvider_):
The part of the system that knows how to talk to one kind of Runtime. There is one Provider per kind of Runtime. Not a synonym of Runtime: the Provider controls, the Runtime is what is controlled.
_Avoid_: adapter (as a domain term), driver, integration

**Estado do Runtime** (_RuntimeState_):
The current situation of a Runtime: not installed, off, starting, on, stopping or in error. "Ligado" (on) means the Runtime's API answers, no matter who started it.
_Avoid_: status online/offline

**Iniciado externamente** (_externallyStarted_):
A Runtime that is on without having been started by the Daemon (by the system tray, at boot, by a system service or by the user).

## Models

**Modelo** (_Model_):
A model downloaded to disk and managed by a Runtime, identified by the pair Runtime + model name.
_Avoid_: LLM (as a generic term), file, weight

**Tipo de modelo** (_ModelKind_):
Classification of a Modelo by what it produces: chat (generates text) or embedding (generates vectors).

**Assistente de memória** (_memory assistant_):
For a llama.cpp model, reads the GGUF file and the machine's free memory and proposes Perfis de execução, from fastest to most frugal, with the estimated memory, the expected speed and the exact command. It never goes past the free memory minus the safety margin, and shows what the tests measured next to it.
_Avoid_: otimizador (optimizer), auto-config

**Perfil de execução** (_ExecutionProfile_):
How a llama.cpp model is placed in memory: how many layers go to the GPU, the Experts of how many layers stay in RAM, the context size and the KV cache type. A closed set of numbers; the same profile generates the command that runs and the one the user sees.
_Avoid_: preset, load configuration

**Offload** (_offload_):
Putting part of a model somewhere different from the rest: layers on the GPU (VRAM) and the rest in RAM, or the Experts in RAM while attention stays on the GPU. It is what the Perfil de execução chooses.

**Expert** (_expert_):
In an MoE (_mixture of experts_) model, each of the blocks of a layer that only some tokens use: the model has many (128 in Qwen3-30B-A3B) and activates few per token (8). They are most of the file but are read a little at a time, so they can stay in RAM or on disk.

**Instância carregada** (_LoadedInstance_):
A Modelo that is in a Runtime's memory, ready to use, with its RAM and VRAM use. Today there is at most one per Modelo.
_Avoid_: modelo ativo (active model), modelo rodando (running model)

## Control

**Ação** (_Action_):
One of the fixed operations the user can ask for: start or stop a Runtime, load or unload a Modelo, delete a Modelo from disk, download an Ollama Modelo again, recover a Modelo from the Removidos, or cancel. No other operation changes the state of the Runtimes (the Teste de modelo only asks a question). Only the user asks to delete, download and recover, never an agent.
_Avoid_: comando (command)

**Removidos** (_RemovedLog_):
The list of the Modelos that left the disk, deleted by the Reator or gone by other means, with Runtime, size, date and the command to download them again (`ollama pull`, `lms get`, `hf download`). Kept in `removed.json`; it never keeps the Modelo itself.
_Avoid_: nuvem (cloud), lixeira (recycle bin)

**Recuperar** (_recover_):
The Ação that brings a Modelo back from the Removidos: from the system's Recycle Bin or Trash (GGUF), by downloading from Hugging Face (llama.cpp, when it is no longer in the Recycle Bin) or by downloading again through Ollama. Only the user asks for it; it never writes over a file that already exists.
_Avoid_: restaurar (restore: only one of the ways), desfazer (undo)

**Teste de modelo** (_ModelTest_):
A short question sent to a Modelo that is already in memory, to confirm it answers and to measure performance: time to first token, tokens per second, tokens generated and total time. For an embedding Modelo, it generates the vector of a fixed sentence and shows the dimensions. It is neither a chat nor an Ação: it keeps no conversation and never loads the Modelo, but it holds the Runtime like an Ação while it runs and can be cancelled. The Histórico keeps the result and the numbers, never the text. The models of a Servidor local can be tested too.
_Avoid_: chat, conversa (conversation), benchmark

**Cancelar** (_cancel_):
To interrupt a Runtime that is starting or a Modelo that is loading, undoing what had begun: the process started is ended, the Modelo leaves memory. It never touches the Modelo's files. It only exists while something is starting or loading.

**Daemon** (_Daemon_):
The local process that is the only owner of the Providers. The interface only sees the Runtimes through it.
_Avoid_: server, backend, agent

**Evento de estado** (_StateEvent_):
A signal the Daemon emits whenever a Runtime's state, its Modelos or its Instâncias carregadas change, or when an Ação fails. Transient: it goes to whoever is connected and is not kept.

**Aviso** (_Notice_):
A short message to the user about something that went wrong or needs attention (an Ação failed, a Runtime stopped on its own). It appears in the corner and goes away by itself.

## Usage and history

**Agente local** (_RuntimeUsage_):
A Runtime's processes as the operating system sees them: the CPU, memory, GPU and VRAM they are using now. It is what the interface calls the Runtimes in the Desempenho (Performance) tab. Child processes count towards the parent Runtime (Ollama's `llama-server.exe` belongs to Ollama).
_Avoid_: agente de IA (AI agent), bot

**Métricas** (_Metrics_):
A reading of the machine at one moment, at the level of the Task Manager (CPU, memory, disk, network, GPU), plus the use of each Agente local. The Daemon sends one every ~2.5 s; the Desempenho tab shows the last 60 s.

**Evento de atividade** (_ActivityEvent_):
A change recorded in the Histórico: a Runtime starting, on, stopping, off or in error; a Modelo loading, loaded, leaving memory or tested. It carries the Modelo (parameters, quantization, kind) and, when something ends, how long it lasted.

**Histórico** (_ActivityLog_):
The last 200 Eventos de atividade, kept on disk by the Daemon. It survives reloading the page and restarting the Daemon; the user can clear it.
_Avoid_: log, eventos da sessão (session events)

**Tempo na memória** (time in memory):
How long an Instância carregada existed, from "carregado" (loaded) to "saiu da memória" (left memory).

**Servidor local** (_LocalServer_):
Any AI server that answers a known API (Ollama's or the OpenAI-compatible one), on this machine or on another whose address the user added. It may or may not be a Runtime controlled by the Reator; the ones that aren't are shown read-only.
_Avoid_: endpoint, host

**Toda a IA** (all of the AI):
The sum of all the Runtimes in the Desempenho tab, compared with the whole machine: what share of the GPU, the VRAM and the CPU AI is using.

**Tempo em uso** (time in use):
The part of the Tempo na memória in which the Runtime was actually working (GPU above 10% or CPU above 20%). It is an estimate: with two Modelos of the same Runtime loaded, both get the same time.

## Agents

**Integração MCP** (_MCP endpoint_):
The Reator as an MCP (Model Context Protocol) server at `http://127.0.0.1:4317/mcp`, for AI agents (Claude Code, Claude Desktop, OpenCode, Cursor, VS Code) to query and manage this machine, according to the Nível do MCP. It is off by default; the level is chosen in Agentes › Configuração.
_Avoid_: API para agentes (API for agents), plugin

**Nível do MCP** (_MCP level_):
What agents may do through the MCP, chosen by the user and the same for all of them: **Desligado** (off: the address answers 404), **Só leitura** (read-only: they can only look) or **Controle** (control: also the Ações and the Teste de modelo, through the Supervisor, with the same locks as the buttons). Changing the level disconnects the agents.
_Avoid_: permissão de agente (agent permission), modo admin (admin mode)

**Pedido de agente** (_agent_action_):
The Evento de atividade of an agent that asked for an Ação or a Teste de modelo through the MCP, at the Controle level: "Claude Code pediu: carregar qwen3:8b" (Claude Code asked: load qwen3:8b). It also becomes an Aviso on screen and appears in the Atividade (Activity) menu, because it changes state. One event per request, never grouped.
_Avoid_: comando remoto (remote command)

**Gateway** (_gateway_):
The Reator's relay at `http://127.0.0.1:4317/gateway/<runtime>` that lets a coding agent use a local model through the Reator, which measures every request. It relays only chat, embeddings and listing; it never starts a Runtime and only loads a model if the user allows it. It is off by default.
_Avoid_: proxy, túnel (tunnel)

**Pedido pelo Gateway** (_usage record_):
A request from an agent to a local model through the Gateway: agent, model, API, input and output tokens, time to first token, tokens/s, duration and result. Never the text. Kept in `usage.json`, outside the Histórico.
_Avoid_: log de conversa (conversation log)

**Tokens gastos** (_token usage_):
The sum of the input and output tokens of the Pedidos pelo Gateway, by day, agent and model. Local models only: tokens of cloud APIs don't go through the Reator.
_Avoid_: custo (cost), consumo de API (API consumption)

**Consulta via MCP** (_queried_):
The Evento de atividade of an agent that read the Reator through the MCP: the agent's name, the tools used and how many calls, never the parameters. Consecutive calls from the same agent (up to 10 min apart) become a single event. It doesn't appear in the Atividade menu: it changes nothing.
_Avoid_: acesso (access), log de chamadas (call log)

## The app

**Idioma** (_language_):
The language the whole app speaks on this machine, Portuguese or English: the page, the notices, the tray and the events it writes from then on. It follows the system until the user picks one with the globe at the top.
_Avoid_: tradução (translation), localização (location)

**Atualização** (_update_):
Replacing the Reator, the desktop app or a source checkout run with `npm start`, with a new version published on GitHub Releases, always with the user: the first time it opens they choose whether the Reator checks **automaticamente** (automatically: when it opens and every 6 h) or **só quando pedir** (only when asked), and nothing is downloaded or installed without a click: **Atualizar agora** (Update now) does it all, **Só baixar** (Download only) leaves **Reiniciar e atualizar** (Restart and update) for later. A browser tab of the desktop app's Daemon has the same buttons. It waits for Ações and Testes de modelo in progress, never switches a Runtime off and keeps the data folder. The portable version only saves the new one to Downloads. The AppImage replaces itself; the `.deb` opens in the system's installer, which asks for the password, and then the Reator offers **Reiniciar** (Restart); on macOS the `.dmg` opens and the Reator closes.
_Avoid_: auto-update, atualização automática (automatic update: nothing is installed on its own)

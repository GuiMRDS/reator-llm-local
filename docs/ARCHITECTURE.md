# Architecture

Vocabulary: see [GLOSSARY.md](../GLOSSARY.md). Decisions: see [docs/adr](./adr).

## Shape

```mermaid
flowchart LR
  subgraph Desktop["apps/desktop (Electron)"]
    W[BrowserWindow]
  end
  Browser[Browser] -->|http://127.0.0.1:4317| D
  W -->|same URL| D
  Desktop -. "adopts or spawns" .-> D

  Agent["Agents (Claude Code, Cursor, OpenCode, VS Code…)"] -->|"POST /mcp (off by default)"| MCP
  Coder["Coding agents using a local model"] -->|"/gateway/&lt;runtime&gt;/… (off by default)"| GW

  subgraph D["apps/daemon (Fastify, 127.0.0.1:4317)"]
    R["REST /api/*  +  SSE /api/events"]
    MCP["/mcp: MCP tools<br/>read: ReatorReadView<br/>control: perform + test"]
    GW["/gateway: closed list of routes<br/>measured, numbers only"]
    S["static: apps/web/dist"]
  end
  MCP -. "getters; perform/test at Controle" .-> SUP
  GW -->|"forwards (no lock)"| OL
  GW -->|"forwards (no lock)"| LM
  GW --> UL["UsageLog<br/>usage.json"]

  R --> SUP
  R --> MM
  R --> AL

  subgraph Core["packages/core"]
    MM["MetricsMonitor<br/>(CPU, RAM, disk, network,<br/>GPU, per-Runtime processes)"]
    MM --> MS{{"MetricsSource (seam)"}}
    MS --> WS["Windows: one PowerShell/CIM loop"]
    MS --> LS["Linux: /proc, /sys, nvidia-smi"]
    MS --> XS["macOS: system commands, ioreg"]
    AL["ActivityLog<br/>(diffs Snapshots, timings,<br/>activity.json)"]
    SUP -. snapshots .-> AL
    MM -. busy time .-> AL
    SUP["RuntimeSupervisor<br/>(polling, state machine,<br/>action locks, events, cache)"]
    SUP --> P{{"RuntimeProvider (seam)"}}
    P --> OA[OllamaProvider]
    P --> LA[LmStudioProvider]
    P --> FA["FakeProvider (tests)"]
    OA --> CR{{"CommandRunner (seam)"}}
    LA --> CR
  end

  OA -->|HTTP :11434| OL[(Ollama)]
  OA -->|ollama serve / taskkill| OL
  LA -->|HTTP :1234| LM[(LM Studio)]
  LA -->|lms server/load/unload| LM
```

`packages/shared` holds the zod schemas (Snapshot, Action, Notice, Metrics, ActivityEvent, Settings) used by both the Daemon and the web UI, and in `@reator-llm-local/shared/mcp` the inputs and outputs of the MCP tools. `i18n.ts` holds the app's language (ADR-0023): one current language per process and `tr(pt, en)`, called when the text is needed, never while a module loads. The page takes its language from the settings the Daemon sends (`logic/language.ts`) and keeps it in `localStorage` only for the first paint; `apps/web/test/language.test.tsx` reads the sources and fails on a Portuguese text without its English, or on a `tr` that runs at load. The desktop app asks the system for its display language, hands it to the Daemon it starts (`REATOR_LLM_LOCAL_SYSTEM_LANGUAGE`), and rereads the Daemon's choice for the tray and the menus when the page says it changed.

## Modules

### `RuntimeProvider` (seam, `packages/core`)

One adapter per Runtime type. Small interface, no knowledge of polling, events or other Runtimes.

```ts
interface RuntimeProvider {
  readonly id: string; // "ollama", "lmstudio", "llamacpp"
  readonly displayName: string;
  readonly processPerModel?: boolean; // llama.cpp: no start; load starts the model's process
  detect(): Promise<Detection>; // { installed, path?, error? }, cheap, no side effects
  status(): Promise<ProviderStatus>; // { running, externallyStarted, instances[], crash? }, no side effects
  start(signal?: AbortSignal): Promise<void>; // resolves when the API answers; throws on timeout/failure
  stop(): Promise<void>; // resolves when the API stops answering
  listModels(): Promise<ModelInfo[]>; // works when stopped (best effort, fields may be unknown)
  load(
    modelId: string,
    signal?: AbortSignal,
    options?: { profile?: ExecutionProfile },
  ): Promise<void>;
  unload(modelId: string): Promise<void>;
  // Teste de modelo (ADR-0010): one bounded question to a loaded model, or one embedding.
  testModel(modelId: string, opts: { prompt; maxTokens; signal? }): AsyncIterable<ModelTestEvent>;
  testEmbedding(modelId: string, opts: { text; signal? }): Promise<ModelTestResult>;
}
```

Invariants: `detect`, `status` and `listModels` never change the machine's state. `start` and `load` honour an AbortSignal ("Cancelar"): on abort they undo what they began — Ollama kills the process it spawned or asks the model out of memory (`keep_alive: 0`), LM Studio kills the `lms` command and runs `lms server stop` / `lms unload` — and throw `ActionCancelledError`. Cancelling never touches model files. Actions only run a fixed set of commands. Adapters receive dependencies (base URL, paths, `CommandRunner`, timeouts) and never create them.

`testModel` / `testEmbedding` never load a model: Ollama checks `/api/ps` first and answers ❌ "O modelo não está na memória." without sending the question, and sends the model's current `keep_alive` (-1, or the seconds left) so the test doesn't reset its timer; a `load_duration` ≥ 1 s still turns into ❌. The HTTP clients are pure functions in `packages/core/src/model-test.ts`, shared by the Providers and `ServerDirectory`: Ollama `/api/chat` (stream, `think: false`, `num_predict` 64, temperature 0.1; tokens/s = `eval_count / eval_duration`) and `/api/embed`; OpenAI-compatible `/v1/chat/completions` (stream with `stream_options.include_usage`; tokens/s = `completion_tokens / (total − first token)`, `estimated` when the server sent no usage) and `/v1/embeddings`. Reasoning chunks count as tokens but are never shown. 60 s total limit; the signal aborts the HTTP request.

Adapters:

- **OllamaProvider**: HTTP `/api/version`, `/api/tags`, `/api/show`, `/api/ps`, `/api/generate|embed` (`keep_alive` -1/0). Offline listing reads `~/.ollama/models/manifests`. Start = spawn `ollama.exe serve` with `OLLAMA_CONTEXT_LENGTH` (the user's limit, else 1.048.576 = each model's maximum, ADR-0017); stop = kill own process tree, or `ollama app.exe` + `ollama.exe` when externally started. The pid and context of the `ollama serve` it started live in `ollama.json`, so a restarted Daemon adopts it (if that pid still runs) and stops only that pid (`killPid`). The file is written beside itself and renamed over, and a read error other than "no file" (Windows locking it a moment) is retried at the next status instead of forgetting the process.
- **LmStudioProvider**: HTTP `/api/v0/models` for state, models and loaded instances. Offline listing scans `.gguf` files under `~/.lmstudio/models`. Actions via `lms server start|stop`, `lms load|unload`; `lms load --context-length` is the user's limit or the model's `max_context_length` (ADR-0017). `contextEstimate` reads the model's GGUF (its own file, or the only one of the size the API reports) for the load check.
- **LlamaCppProvider** (ADR-0014): one `llama-server` per loaded model, started through the launcher on a free port in 4400–4499 (`127.0.0.1`), from a Perfil de execução (`buildLlamaServerArgs`: `--fit off -c -np 1 -ngl`, `--n-cpu-moe`, q8_0 cache). The executable comes from the settings (`config()` is read on every call) or PATH/winget; detection runs `--list-devices` once per executable and turns a Smart App Control block into `Detection.error`. Library: the user's folders, scanned for `.gguf` (ids `<folder>/<path>`), described by the GGUF reader. The processes it started live in `llamacpp.json`; one is loaded while `/health` is 200 and `/props` names its file; ending one is `killPid(pid, image)`. `baseUrlFor(modelId)` gives the Gateway and the Teste de modelo the model's own server.
- **FakeProvider**: in memory, scriptable (crash, fail load, slow start). Used by core, daemon and contract tests.

### `CommandRunner` (internal seam of the adapters)

```ts
interface CommandRunner {
  run(file, args, { timeoutMs }): Promise<{ exitCode; stdout; stderr }>;
  spawn(file, args, { logName? }): Promise<SpawnedProcess>; // { pid, exited: Promise<{code, stderrTail}> }
  killTree(pid): Promise<void>;
  killPid(pid, imageName): Promise<void>; // only if that pid still runs that (allowed) image
  killImage(imageName): Promise<void>;
}
```

What differs between systems besides metrics and processes (folders, executables, the words the web shows) is `Platform` (`platform.ts`, ADR-0019), built once by the Daemon. The runner's `Trash` (`trash/`, ADR-0021) has one implementation per system.

Two adapters: `NodeCommandRunner` (child_process + `taskkill`, with an allowlist of executables fixed at construction plus the `llama-server` the user configured, read on every call; `run` reports a process Windows refused to start as `spawnError`) and `RecordingCommandRunner` (tests). On Windows `spawn` goes through a short-lived launcher so the Runtime is not in the Daemon's process tree and survives even a tree kill of the Daemon (ADR-0006); its stderr goes to `%TEMP%\reator-llm-local\<exe or logName>.stderr.log`. The launcher passes every argument separately, quoted the Windows way (PowerShell 5.1 hands a JSON array down the pipeline as one object, which used to glue them into one; Ollama's single `serve` hid it). HTTP needs no seam: adapter tests point the base URL at a local fake HTTP server serving payloads captured from the real Runtimes.

### `RuntimeSupervisor` (deep module, `packages/core`)

The only thing the Daemon talks to.

```ts
interface RuntimeSupervisor {
  start(): void; // begins detection + polling
  dispose(): Promise<void>;
  getSnapshot(): Snapshot;
  subscribe(listener: (e: SupervisorEvent) => void): () => void; // 'snapshot' | 'notice'
  perform(action: Action): Promise<void>; // throws Conflict / NotFound / NotAllowed / ActionFailed / Cancelled
  test(request: { runtimeId; modelId; prompt }, signal?): AsyncIterable<ModelTestEvent>; // Teste de modelo
  rescan(runtimeId): Promise<void>; // detect and list again now (settings changed)
}
```

Hidden inside: detection every 30 s; status polling 2 s (running) / 5 s (otherwise); the state machine (`not_installed`, `stopped`, `starting`, `running`, `stopping`, `error`); one Action at a time per Runtime (`Conflict` → HTTP 409); `load`/`unload` refused when not running, except `load` on a `processPerModel` Runtime (which refuses `start` instead, and a second load of a loaded model); a `Detection.error` makes the state `error` with that message; refreshing models after transitions and Actions; merging offline model lists with the last full list (cache file); emitting a new Snapshot only when something changed; turning unexpected stops and failed Actions into Notices; isolating Provider exceptions.

`test()` refuses synchronously, before anything streams (unknown model 404, Runtime off or model not loaded 422 "Carregue o modelo para testar.", busy 409). Then it holds the Runtime's slot as `pendingAction { kind: "test" }` until the stream ends however it ends, so no Action runs during a test and no test during an Action. `{ kind: "cancel" }`, the caller's signal or a caller that stops reading all stop it (outcome `cancelled`). Embedding models get the fixed sentence. Every finished test is a `test` SupervisorEvent.

### `MetricsMonitor` (`packages/core/src/metrics.ts`)

```ts
interface MetricsMonitor {
  start(): void;
  stop(): void;
  latest(): Metrics | null;
  subscribe(listener: (m: Metrics) => void): () => void;
}
```

Fed by a `MetricsSource` seam: on Windows one long-lived PowerShell loop over `Win32_PerfFormattedData_*` CIM classes (ADR-0005), on Linux `/proc`, `/sys` and `nvidia-smi`, on macOS the system's own commands and `ioreg`, none of them with `sudo`. Each sample carries Task Manager level detail (CPU %, speed, cores, processes, threads, handles, uptime; RAM used, committed, cached; disk active time and throughput; network send/receive; GPU busiest engine, dedicated and shared VRAM) and a `RuntimeUsage` per Runtime: its processes' CPU share, private memory, GPU and VRAM. Child processes count for their parent's Runtime (Ollama runs models in `llama-server.exe`). Unknown values are `null`.

### `ActivityLog` (`packages/core/src/activity.ts`)

```ts
interface ActivityLog {
  start(): Promise<void>; // loads activity.json
  observe(runtimes: RuntimeView[]): void; // every Snapshot
  observeUsage(usage: RuntimeUsage[]): void; // every Metrics sample
  list(): ActivityEvent[]; // newest first
  clear(): void;
  subscribe(listener: (events: ActivityEvent[]) => void): () => void;
  flush(): Promise<void>;
}
```

`recordQuery({ client, tool })` records an MCP call (ADR-0011) as a `queried` event ("Cursor consultou via MCP · get_status · 3 chamadas") with `mcp { client, tools, calls, since }`, never the arguments. Calls of one client up to 10 min after its last one update that event (same id, moved to the top) instead of adding one per call. `recordAgentAction({ client, tool, action, runtimeId, modelId? })` records a request made through an MCP control tool (ADR-0012) as an `agent_action` event ("Claude Code pediu: carregar qwen3:8b"), one per request, never grouped. `sanitizeClientName` keeps the client's self-chosen name to 64 characters without control characters.

`recordTest(record)` turns a finished Teste de modelo into a `tested` event ("qwen3:8b testado · 42,5 tokens/s") with only its numbers (`test: ModelTestSummary`), never the question or the answer; cancelled tests are skipped. Server tests have `runtimeId: null` and `server { url, name }`.

Turns consecutive Snapshots into `ActivityEvent`s ("Ollama ligado", "qwen3:8b carregado · 5.2 GB", "… saiu da memória") with the model's details and durations: start-up time, load time, time in memory, time switched on, and busy time while loaded (Runtime processes above 10% GPU or 20% CPU). Keeps the newest 200 in `%LOCALAPPDATA%\reator-llm-local\activity.json` with a `lastId` so ids never go back (ADR-0004).

### `UsageLog` (`packages/core/src/usage.ts`)

What agents spent through the Gateway (ADR-0013). `begin({ agent, runtimeId, modelId, api, kind })` opens a live request and returns a handle: `firstToken()`, `progress(outputTokens)` (published at most every 500 ms), `finish({ outcome, status, inputTokens, outputTokens, estimated, generationMs? })` → a `UsageRecord` (tokens/s from the Runtime's own generation time when it gives one, else from the first token to the end). Each record is added to its `UsageDay` (local day × agent × model). Records are kept 7 days (at most 5,000), days 90; `usage.json` is written 1 s after the last change and on `flush()`. `view()` → `UsageView` `{ live, recent (50), days (all 90) }`; `clear()` forgets records and days and saves at once. Never holds text.

### `ServerDirectory` (`packages/core/src/servers.ts`)

```ts
interface ServerDirectory {
  start(): Promise<void>; // loads servers.json, checks once, then every 15 s
  stop(): void;
  list(): LocalServer[];
  refresh(): Promise<void>; // check now (the Servidores tab calls it when it opens)
  add(input: string): Promise<LocalServer>; // normalized http(s) base URL, no credentials
  remove(url: string): Promise<void>;
  subscribe(listener: (servers: LocalServer[]) => void): () => void;
  test(input: { url; modelId; prompt }, signal?): AsyncIterable<ModelTestEvent>; // ADR-0010
}
```

Finds local AI servers: the well-known ports of this machine (Ollama 11434, LM Studio 1234, llama.cpp/LocalAI 8080, vLLM 8000, text-generation-webui 5000, KoboldCpp 5001, Jan 1337, GPT4All 4891) plus addresses the user added, which may be other machines. `probeServer` only sends GETs with a 1.5 s timeout: `/api/version` + `/api/tags` (Ollama API) and `/v1/models` (OpenAI-compatible). Known ports are listed only while they answer; added addresses always (online or not), kept in `servers.json`. Read-only by design: nothing here starts or stops a server (ADR-0008). The one exception is `test()` (ADR-0010): only an address in the list and a model it exposes, one test per address. With the Ollama API it checks `/api/ps` and keeps `keep_alive` like the Provider; otherwise it uses the OpenAI-compatible API, trusts LM Studio's `/api/v0/models` when present, and flags `mayLoad` when the server can't tell what is in memory. Servers that are Runtimes are tested through the Supervisor instead (the Daemon routes them), so they share its lock.

### GGUF reader (`packages/core/src/gguf/`)

```ts
readGgufHeader(file): Promise<GgufHeader>; // version, metadata, tensors with their byte size
readGgufSummary(file): Promise<GgufSummary>; // any part of a split model reads all parts
```

Reads only the header of a `.gguf` file (versions 2 and 3), sequentially in 1 MiB chunks, never the weights: a 5 GB model with a 151k-token vocabulary takes ~0.2 s. Arrays longer than 4,096 items (the vocabulary) are skipped without being kept; counts and strings have sanity limits, so a corrupt or hostile file fails with a `GgufFormatError` (pt-BR message) instead of exhausting memory. A tensor's size is the distance to the next tensor's offset (the last one ends at the file's end), so it is exact for every ggml type, even ones the reader doesn't know. `GgufSummary` gives the architecture, layers, maximum context, attention shape (heads, KV heads per layer, key/value length, for the KV cache), MoE (`experts`, `activeExperts`, `sharedExperts`) or `null`, the quantization (`general.file_type`, else the type with the most bytes), and bytes by group, in total and per layer: `attention`, `experts` (`*_exps`, what `--n-cpu-moe` moves to the CPU), `denseFfn` (dense FFN, shared experts, router), `other`, plus `embeddings` and `output`. Tests build small GGUF files in the test itself (`packages/core/test/helpers/gguf-writer.ts`), so CI needs no real model.

### Assistente de memória (`packages/core/src/assistant/`, ADR-0015)

```ts
plan(summary: GgufSummary, machine: Machine, { contextSize, kvCache, speedFactor? }): Plan; // pure
createProfileLog(store): ProfileLog; // profiles.json: outcome + measured tok/s per file × machine
buildAssistantView({ modelId, summary, machine, contextSize, kvCache, fileKey, machineKey, log, command }): Promise<AssistantView>;
```

`plan` has no I/O: budgets (VRAM free − 0.5 GB − 5 %, RAM free − 2 GB), KV bytes per layer, the four profiles (`gpu`; `experts_ram` with the smallest `--n-cpu-moe`; `partial` with the largest `-ngl`; `experts_disk` only when no profile keeps the experts in RAM), each with VRAM, RAM, bytes left on disk, tokens/s from bytes over bandwidth, speed class, warnings and `needsConfirm`; sorted fastest first; `verdict` when none fits. `ProfileLog` keys entries by `fileKey` (name + size + mtime) and `machineKey` (GPU + VRAM + RAM), gives `measured`, `lastWorking` and `speedFactor` (median measured/estimated). `buildAssistantView` clamps the context to the model's, applies the factor and adds each profile's command and measurement. `MetricsSource.diskKindOf(file)` gives the disk type (Windows: `Get-Partition | Get-Disk` bus type + `Get-PhysicalDisk` media type, once per drive letter); the Provider adds `describe`, `previewCommand`, `profileOf`, `rememberedProfile` and `onLoadResult`, which `main.ts` wires to the log (a Teste de modelo's tokens/s is recorded from the Supervisor's `test` event).

### Daemon (`apps/daemon`)

`buildServer({ supervisor, metrics, activity, webDir, port })` → Fastify instance, bound to `127.0.0.1:4317`. `main.ts` takes the activity baseline after the Supervisor's first detection, then feeds it every Snapshot and Metrics sample.

- `GET /api/health` → `{ app: "reator-llm-local", version }`
- `GET /api/snapshot` → `Snapshot`
- `GET /api/metrics` → latest `Metrics` (or `null` before the first sample)
- `GET /api/activity` → `ActivityEvent[]`, newest first
- `POST /api/activity/clear` → forgets the history
- `GET /api/servers` → `LocalServer[]`; `POST /api/servers/refresh` checks now; `POST /api/servers` `{ url }` adds (400 when invalid); `POST /api/servers/remove` `{ url }`
- `POST /api/models/:runtimeId/:modelId/test` `{ prompt? }` (ids URL-encoded; prompt trimmed, 1–500 characters, default "Responda apenas: OK") and `POST /api/servers/test` `{ url, modelId, prompt? }` → the Teste de modelo (ADR-0010). Refusals come first as JSON with the usual codes (400 bad body, 404, 409, 422); otherwise `200 application/x-ndjson`, one `ModelTestEvent` per line: `{type:"token",text}`… `{type:"reasoning"}`… then one `{type:"result",result}`. Closing the request (Cancelar, closed tab) aborts the test. Finished tests go to the Histórico.
- `GET /api/events` → SSE: `snapshot` (whole Snapshot, it's small), `notice`, `metrics` (every sample, ~2.5 s) and `activity` (the whole list after every change), `servers` (the whole list when it changes), `settings` (the MCP level, its address and the agents connected, the Gateway; on every change) and `usage` (the Gateway's `UsageView`). On connect it sends the current Snapshot, the history, the settings, the usage and the latest Metrics.
- `POST /api/updates` `{ command }` (ADR-0024) → an update button pressed in a browser tab: `check`, `download`, `updateNow`, `cancel`, `skip`, `later`, `install`, `openFolder` or `policyChanged`, and no other field (400). The Daemon (`updater.ts`) passes it to what started it, the desktop app through `process.parentPort` or the starter of `npm start` through Node's IPC; 404 when nothing can update this Reator. The status comes back on the SSE as `updates` (an `UpdateStatus`, or `null`). Never reachable from the MCP or the Gateway.
- `GET /api/settings` → `SettingsView` `{ mcp: { level, url, sessions[] }, gateway: { enabled, allowLoad, url }, llamacpp: { serverPath, modelDirs }, context: { ollama, lmstudio } }`; `POST /api/settings` takes a patch, `{ mcp?: { level }, gateway?: { enabled?, allowLoad? }, llamacpp?: { serverPath?, modelDirs? }, context?: { ollama?, lmstudio? }, language? }` (`language` is `pt-BR` | `en` | `null` for the system's, and the view answers `{ choice, current }`; `level` is `off` | `read` | `control`; the ADR-0011 `{ enabled }` still parses), merges it, saves `settings.json` (400 when invalid) and answers the new view. A `llamacpp` patch first passes `checkLlamaCpp` (`checkLlamaCppSettings`: an absolute path to an existing `llama-server(.exe)`, existing folders, no repeats; 400 with the reason otherwise); `onSettings` hands the saved settings to `main.ts`, which feeds the llama.cpp Provider and the runner's allowlist and calls `Supervisor.rescan("llamacpp")`.
- `GET /api/usage` → `UsageView`.
- `GET /api/storage` → `StorageView` (ADR-0016): each drive holding models (`fs.statfs`; `low` below 10% or 20 GB free), every model with its size, the bytes a delete frees, the download-again command and why "Apagar" is blocked, the Removidos list and the Runtimes that can `pull`. `POST /api/removed/forget` `{ id }` takes an entry out of Removidos (400 bad id, 404 unknown). `RemovedLog` (`packages/core/src/storage.ts`) keeps `removed.json`: deletes the Supervisor reports, and models that vanish from a Runtime between two listings in the same online/offline state ("sumiu fora do Reator").
- `POST /api/usage/clear` → forgets the Gateway's token counts (`usage.json`); never touches models or the history.
- `GET /api/load-check?runtimeId=ollama|lmstudio&modelId` → `{ check: LoadCheck | null }` (ADR-0017): whether a load at the context the Runtime will use fits the free memory, and the largest limit that would; null when unknown (Ollama started elsewhere, an MLX model, no single GGUF of the size LM Studio reports).
- `GET /api/llamacpp/assistant?modelId&contextSize?&kvCache=f16` → `AssistantView` (ADR-0015; without `contextSize`, the model's maximum, and `largestFit` when that doesn't fit on the GPU, ADR-0017); 400 for a bad query, 404 with the reason for an unknown model or an unreadable header.
- `GET|POST /gateway/<runtimeId>/<route>` → the Gateway (ADR-0013), below.
- `/mcp` → the MCP endpoint (ADR-0011, ADR-0012), below.
- `POST /api/actions` with an `Action` body (`{ kind, runtimeId, modelId? }`). It waits for the Action to finish. Errors: 404 not_found, 409 conflict, 422 not_allowed, 502 action_failed. Model ids go in the body because LM Studio keys contain `/`. `{ kind: "delete", runtimeId, modelId, repo? }` deletes a model the Runtime doesn't hold in memory (Ollama `DELETE /api/delete`; GGUFs to the Recycle Bin through `CommandRunner.recycle`; `repo` corrects the guessed Hugging Face repository of the download-again command); `{ kind: "pull", runtimeId, modelId }` downloads an Ollama model, reporting `pendingAction.progress` on the Snapshot. `{ kind: "recover", runtimeId, modelId, repo? }` brings a removed model back (ADR-0016, amended): GGUFs from the Recycle Bin (`CommandRunner.recycled`/`unrecycle`, which read the bin's `$I` files in `recycle-bin.ts`), else downloaded from Hugging Face (`hf-download.ts`: repository listing, free-space check, `.part` + rename, nothing left on failure or cancel), Ollama models through `pull`; never over an existing file. None of the three is reachable from the MCP or the Gateway. `{ kind: "cancel", runtimeId }` aborts the start, load or pull in progress and answers when it has been undone; the cancelled request then answers `200 { ok: false, cancelled: true }` (not an error).
- `/*` → `apps/web/dist`

**MCP endpoint** (`apps/daemon/src/mcp/`, ADR-0011). `tools.ts` holds the six tools as pure functions of a `ReatorReadView` (`version`, `snapshot()`, `metrics()`, `activity()`, `servers()`): getters only, so no tool can reach `perform`, `test` or the ServerDirectory's probes. `endpoint.ts` serves them with the SDK's `StreamableHTTPServerTransport`: one `McpServer` + transport per session (`Mcp-Session-Id`, in memory, at most 16, closed after 30 min idle), POSTs answered as SSE (so a long Ação can send progress), `GET` 405, unknown session 404, no session and no `initialize` 400. Level `off` (the default) → 404; any level change closes every session, so clients reconnect to the new tool list. A request with an `Origin` other than the Daemon's own gets 403. Tools: `get_status`, `list_models`, `get_resources`, `list_servers`, `get_model_benchmarks` (the `tested` events of the Histórico), `recommend_model` (loaded models only, ranked by the latest test; `recommended: null` with the reason otherwise); every one `readOnlyHint: true`, with input and output JSON Schema from the zod in `packages/shared/src/mcp.ts`, answering `structuredContent` plus a text block (one-line summary + the JSON). Resources: `reator://snapshot`, `reator://metrics`. Every call and read becomes `activity.recordQuery` with the session's `clientInfo.name`. At the `control` level (ADR-0012) a session also gets `control.ts`'s tools: `start_runtime`, `stop_runtime`, `load_model`, `unload_model`, `cancel` (`runAction` → `Supervisor.perform`; progress notifications every 5 s; past 50 s `done: false` with the Ação still running) and `test_model` (`runTest` → `Supervisor.test` with the default question; numbers only). Each checks the level when it runs, records `activity.recordAgentAction` and raises an `info` Notice ("Claude Code pediu: …") on the SSE stream; Supervisor refusals come back as tool errors (`isError`) with their code.

**Gateway** (`apps/daemon/src/gateway/`, ADR-0013). `routes.ts` holds the closed list (Ollama's `api/chat|generate|embed|embeddings|show|tags|ps|version`, OpenAI's `v1/chat/completions|completions|embeddings|models`, Anthropic's `v1/messages`), the error shape of each API, `agentName` (Bearer or `x-api-key`, else the `User-Agent`'s product) and `sameModel` (`llama3` = `llama3:latest` on Ollama). `gateway.ts` answers 404 while off or for a route off the list, 503 when the Runtime isn't running or refuses the connection, 409 when the model isn't in memory and `allowLoad` is off; otherwise it forwards to the Runtime (`upstreams`, default `127.0.0.1:11434` / `:1234`) with only `content-type`, `accept` and `anthropic-*` headers, keeping the query string, and streams the answer back. A streamed OpenAI chat without `stream_options.include_usage` gets it added. `meter.ts` reads the answer by its Content-Type (SSE, NDJSON or one JSON) as it passes: first content chunk → `firstToken`, chunk count → `progress`, the Runtime's counts → the record (Ollama `prompt_eval_count`/`eval_count`/`eval_duration`, OpenAI `usage`, Anthropic `message_start`/`message_delta` usage), and drops the usage-only chunk it asked for. No Runtime lock is taken. The agent closing the connection aborts the request (`cancelled`). Body limit 32 MB. A `processPerModel` Runtime (llama.cpp, ADR-0014) has no single address: measured routes go to `upstreamFor(runtimeId, model)`, the loaded model's own server, and a model that isn't loaded is refused (409) whatever `allowLoad` says; `GET v1/models` is answered from the snapshot (the models in memory) and other non-inference routes answer 404. `runAction` refuses `load` on such a Runtime (`not_allowed`): a person loads with a profile.

Guard: requests whose `Host` isn't `127.0.0.1|localhost:<port>` get 403 (DNS rebinding), and POSTs without `Content-Type: application/json` get 415 (a cross-site page can't send them without a CORS preflight, which the Daemon never grants). Binding to localhost alone doesn't stop a web page in your browser from calling the Daemon.

Timeouts: Ollama start 90 s (cold start does GPU discovery before opening its port, ~40 s observed), LM Studio start 90 s, stop 15 s, load/unload 180 s (qwen3:8b cold load ~50 s).

### Web UI (`apps/web`)

Logic (no JSX, tested):

- `api/daemon-client.ts`: the only way to reach the Daemon (EventSource + JSON POSTs, zod-validated). Swapped for a fake in tests.
- `hooks/useDashboard.ts`: exposes `{ snapshot, connected, notices, events, metrics, perform, dismissNotice, clearActivity, servers…, modelTest, settings, setMcpEnabled }`; keeps ~6 min of Metrics.
- `hooks/useModelTest.ts`: the one open Teste de modelo card (`target`, `state`, `toggle`, `run`, `cancel`, `close`); reads the NDJSON stream from `daemon-client` (`testModel` / `testServer`); Cancelar aborts the request and sends the `cancel` Ação; leaving the tab closes the card.
- `logic/integrations.ts` (each agent's MCP config to copy, the sessions label), `logic/agents.ts` (token totals, each agent's Gateway config, who is using a model now), `logic/working.ts` (which Runtimes are doing something now: only those move on screen).
- `logic/first-step.ts` (what to do next while there is no model: install, start Ollama, download, or get it elsewhere)
- `logic/present.ts` (labels, which buttons a model row shows and why not — `rowView`, the details line under its name, bytes), `logic/performance.ts` (the Desempenho view model: resources, 60 s series, scales, stats), `logic/history.ts` (durations, event details, usage per model, days), `logic/servers.ts` (endpoints to copy, labels, order), `logic/model-test.ts` (card state from stream lines, metrics and headline in pt-BR), `logic/storage.ts` (drive bars and the low-disk warning, the delete summary, the command with a corrected repository, the download in progress, when "Baixar de novo" works).

Visual (props in, callbacks out; the Reator DS in `styles.css`):

- `DashboardView` (top bar, tabs, full-screen layout), `RuntimeCard`, `Gauge`, `ModelRow`, `ActivityMenu`, `PerformanceView` (two columns: computer | local AI, each with its own pick) + `PerfChart`, `StorageView` (Armazenamento: drives, models with "Apagar" and its confirmation, Removidos), `ServersView`, `HistoryView`, `AgentsView` (Uso: `AgentUsage` — live requests, token totals, latest requests; Configuração: `AgentsConfig` — MCP level, Gateway switches, a config per agent for MCP or Gateway), `CopyField`, `ModelTestCard` (row expansion: question, streaming answer in a `role="log"` box, ✅/❌ in a polite live region), `NoticeList`, `Icon`.

Each tab fits the viewport (no page scroll) from ~900×600 up; long lists scroll inside their panel; below that the page scrolls normally.

Accessibility: the tabs follow the WAI-ARIA tabs pattern (`tablist`/`tab`/`tabpanel`, `aria-selected`, roving tabindex, arrow keys and Home/End); filter chips expose `aria-pressed`; every Desempenho chart has a "Tabela" toggle with the same 60 s of values; `:focus-visible` draws a yellow DS ring; text tokens meet WCAG AA contrast on every surface.

Numbers follow the app's language everywhere through one formatter (`formatNumber`, `fmtNum` in the web: "5,2 GB" / "5.2 GB"); the Daemon writes history text the same way.

### Desktop (`apps/desktop`)

`main.ts`: `GET /api/health`; if it's our Daemon, adopt it; otherwise start the bundled Daemon in an Electron utility process (`utilityProcess.fork`, ADR-0009) and wait for health; open a `BrowserWindow` on `http://127.0.0.1:4317/?shell=desktop`. On quit, kill the Daemon only if it started it (Runtimes start outside its tree and keep running). The installer turns the `RunAsNode` fuse and other Node entry points off (ADR-0009).

The window uses the Reator look: `assets/icon.ico|png|svg`, graphite background (no white flash), hidden title bar with tinted native buttons (`titleBarOverlay`); with `?shell=desktop` the UI makes its top bar the drag region. Sandbox, context isolation, no permissions, external links go to the OS browser. A preload (`preload.ts`) exposes only `window.reatorUpdates` to pages served by the Daemon.

Updates (ADR-0018): `packages/core/src/updates/` (`@reator-llm-local/core/updates`) has the step machine (`UpdateController`: check → available → downloading → ready → waiting → installing/blocked; portable: saved; `updateNow` goes through all of them on one click, ADR-0024), tested without Electron; `updater-electron.ts` wires it to electron-updater (`autoDownload` and `autoInstallOnAppQuit` off), the files saved by `release-file.ts` (SHA-256 against `SHA256SUMS.txt`: the portable exe and the Linux and macOS packages), `packages.ts` (what each package does with its file; the `.deb` adds the steps opened → installed), the Daemon (`/api/settings` for the choice, `/api/snapshot` `pendingAction` for "busy") and IPC. The window reads it through `api/desktop-updates.ts` (the preload), a browser tab through the Daemon's SSE, both in `hooks/useUpdates.ts`; nothing is checked while `settings.updates.check` is `null`.

From source (ADR-0024): `npm start` runs `apps/daemon/src/source/starter.ts`, which forks the Daemon, drives the same step machine and restarts it in the new version. `checkout.ts` has the folder's part: `problem()` (why it can't update), `prepare()` (fetch, `npm ci` and build in `.git/reator-update`) and `swap()` (renames and a fast-forward, with `undo` and `done`), tested with the real git and npm on small repositories (`apps/daemon/test/checkout.test.ts`).

Tray (ADR-0007): closing the window hides it and the app stays in the tray ("Abrir Reator LLM Local", "Sair"), so the Daemon keeps measuring; a second launch shows the window. `startup.ts` is "Iniciar com o Windows" (installed Windows app only): at sign-in Windows passes `--hidden` and the window is created only when asked for. Packaging: ADR-0007 (Windows) and ADR-0022 (Linux, macOS). `system.ts` holds what the shell does differently on each system: who draws the title bar (`?frame=`), whether there is a tray, the Daemon's environment without the AppImage's own folders.

## Repo layout

```
apps/daemon     Fastify server, wires real Providers, Metrics and the ActivityLog
apps/web        React + Vite UI (logic in api/hooks/logic, visual in components + styles.css)
apps/desktop    Electron shell: window, tray (+ assets/ icon)
packages/shared zod schemas + types for the Daemon API
packages/core   RuntimeProvider, Supervisor, adapters, CommandRunner, metrics, activity, GGUF reader
design/         Reator design system (plain HTML/CSS/JS, offline)
docs/           this file, ADRs (index in docs/README.md)
.github/        CI workflow
```

## Vertical slices

Each slice ends with something visible and tests at the interface of the modules it touches.

1. **Skeleton + read-only Ollama**: monorepo, shared schemas, Supervisor (detection, polling, snapshot, events) tested with FakeProvider; OllamaProvider `detect/status/listModels` (offline manifests + online API); Daemon `snapshot` + SSE + static; web shows Runtimes and models live.
2. **Ollama start/stop**: CommandRunner, Supervisor transitions/locks/notices, buttons in UI.
3. **Ollama load/unload**: `keep_alive`, loaded instances with RAM/VRAM, buttons in UI. _(MVP done criterion met here, on web.)_
4. **LM Studio**: read-only (HTTP + `.gguf` scan), then actions via `lms`.
5. **Desktop**: Electron shell adopting/spawning the Daemon.
6. **Reator UI**: the design system applied to the web (cores, model table), Reator icon and window on the desktop.
7. **Metrics**: MetricsMonitor + Windows CIM loop, `metrics` SSE, the Desempenho tab (Task Manager structure in the Reator DS).
8. **Activity history**: ActivityLog in the Daemon with durations and busy time, `activity` SSE, top-bar Atividade menu, Histórico tab with clear.
9. **Full-screen layout + accessibility**: every tab fits the viewport, AA contrast tokens.

10. **Hardening**: CI on Windows with screen tests and real-process tests; Runtimes started outside the Daemon's tree (ADR-0006); numbers in pt-BR; desktop tray and the installer plan (ADR-0007); accessibility (tabs, chart tables, focus).

11. **Teste de modelo** (ADR-0010): `testModel` / `testEmbedding` on the Providers, `Supervisor.test` under the Runtime's lock, `ServerDirectory.test`, NDJSON routes, the card in Controle and Servidores, "testado" in the Histórico.

12. **MCP, read-only** (ADR-0011): `settings.json` and `/api/settings`, `ActivityLog.recordQuery`, the six tools over `ReatorReadView`, the `/mcp` Streamable HTTP endpoint, the Integrações tab and the MCP filter of the Histórico.
13. **MCP levels and control** (ADR-0012): `mcp.level` in `settings.json`, the control tools over `Supervisor.perform`/`test`, `ActivityLog.recordAgentAction` and agent Avisos, the three-level choice in Integrações.
14. **Gateway and token usage** (ADR-0013): `/gateway/<runtime>` over a closed list of routes, `UsageLog` and `usage.json`, `get_token_usage`, the Agentes tab (Uso and Configuração).
15. **llama.cpp as a managed Runtime** (ADR-0014): the GGUF reader, `ExecutionProfile` and `buildLlamaServerArgs`, `LlamaCppProvider` (library folders, one `llama-server` per model, `llamacpp.json`), `processPerModel` in the Supervisor, the web and the Gateway, `killPid`, the Configurar dialog.
16. **Assistente de memória** (ADR-0015): `plan`, `ProfileLog` and `profiles.json`, `diskKindOf`, `GET /api/llamacpp/assistant`, the dialog (profiles, command, confirmation, Testar agora) and plain Carregar using the last profile that worked (ADR-0017: the user's own choice, else the model's maximum when it fits, else the Assistente with the largest context that fits).

## Testing and CI

| Layer                 | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Where                                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Presenters and hook   | pure rules (`present`, `performance`, `history`), `useDashboard` against a fake `DaemonClient`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `apps/web/test/useDashboard.test.tsx`                                                                                                          |
| Screens               | the real components rendered in jsdom and driven by role and accessible name (buttons send the right Action, tabs and arrow keys, Atividade unread count, Limpar asks first, chart tables)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `apps/web/test/components.test.tsx`                                                                                                            |
| Core                  | Supervisor with `FakeProvider`; Ollama and LM Studio adapters against a fake HTTP server serving payloads captured from the real Runtimes; metrics parsing; ActivityLog with a fake clock and a real temp file                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `packages/core/test/`                                                                                                                          |
| Daemon                | HTTP API, guards (Host, JSON), SSE, metrics and activity endpoints                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `apps/daemon/test/`                                                                                                                            |
| One system only       | real processes through `NodeCommandRunner` (the Runtime's parent is not the test process; a crash reports its stderr) and the real metrics of each system, the Linux and macOS trash (CI only)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `packages/core/test/*.windows.test.ts`                                                                                                         |
| Real Runtime          | Ollama start → load → unload → stop, only with `INTEGRATION=1`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `packages/core/test/ollama.integration.test.ts`                                                                                                |
| MCP                   | each tool against the Supervisor with `FakeProvider`, a real ActivityLog and fake metrics/servers (`apps/daemon/test/mcp-tools.test.ts`); end to end with the SDK's own `Client` over HTTP: every tool and resource, nothing changed (no Action, test, server probe or other route), off = 404, foreign Origin/Host = 403, 16 sessions; at `read` no control tool listed; at `control` each Ação goes through `perform`, refusals are tool errors, each request is an `agent_action` event and a Notice on the SSE stream, a level change closes sessions; `runAction` answers "still in progress" without cancelling (`mcp-control.test.ts`); `recordQuery` grouping; settings file and routes; the Integrações tab and Histórico filter on screen                                                                                                                            | `apps/daemon/test/mcp-*.test.ts`, `apps/daemon/test/settings.test.ts`, `apps/web/test/integrations.test.tsx`                                   |
| Gateway               | against a fake Runtime serving real recorded answers of Ollama 0.32 in small pieces (`apps/daemon/test/fixtures/gateway/`): same bytes to the agent, tokens and first token per API, `include_usage` added and its chunk dropped, closed list, 409/503 without reaching the Runtime, hang-up → cancelled, no text in `usage.json`; `UsageLog` totals and retention; the Agentes tab on screen                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `apps/daemon/test/gateway.test.ts`, `packages/core/test/usage.test.ts`, `apps/web/test/agents.test.tsx`                                        |
| Teste de modelo       | HTTP clients against recorded Ollama streams (native and `/v1`), Providers, Supervisor lock and cancel, ServerDirectory, NDJSON routes, the card on screen; with `INTEGRATION=1`, the real Ollama (`INTEGRATION_CHAT_MODEL`, `INTEGRATION_EMBED_MODEL`, models already installed)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `*model-test*.test.ts(x)`, `packages/core/test/model-test.integration.test.ts`                                                                 |
| GGUF reader           | dense and MoE headers built in the test (`helpers/gguf-writer.ts`): groups and per-layer bytes add up to the data region, long vocabulary skipped, per-layer KV heads, custom alignment, split models summed and a missing part named, bad magic / old version / truncated / absurd counts rejected                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `packages/core/test/gguf.test.ts`                                                                                                              |
| llama.cpp             | the command of every profile and only confirmed options (`llamacpp-args.test.ts`); the Provider against a fake `llama-server` and a recording runner: library from generated GGUF files, default and given profiles, 503 while loading, death while loading explained, Cancelar and time limit end the process (`killPid`), unload/stop, crash with its log, a stranger on the port, found again after a restart, Teste de modelo on the model's own server, Smart App Control block; settings checks; the Supervisor with a `processPerModel` FakeProvider; the MCP refusing `load` and the Gateway per model (never loading); the card and the Configurar dialog on screen; on Windows, the launcher passing arguments one by one; with `INTEGRATION=1` and `REATOR_LLAMACPP_BIN` + `REATOR_LLAMACPP_TEST_MODEL`, a real `llama-server`: load with a profile → test → unload | `packages/core/test/llamacpp*.test.ts`, `supervisor-per-model.test.ts`, `apps/daemon/test/llamacpp.test.ts`, `apps/web/test/llamacpp.test.tsx` |
| Assistente de memória | simulated machines and models: everything fits, only experts in RAM (the fewest layers), only partial (the most layers), only disk (marked slow, confirmed), nothing fits (and why); margins never crossed; KV bytes f16/q8_0; confirmation above half the free RAM; fastest first and corrected by measurements; profile log across restarts; the view clamps the context; the Provider reports each load and uses the remembered profile; the route checks its query; on screen: radio group, command, confirmation, nothing-fits, context/cache refetch, Testar agora, plain Carregar                                                                                                                                                                                                                                                                                       | `packages/core/test/assistant.test.ts`, `llamacpp.test.ts`, `apps/daemon/test/llamacpp.test.ts`, `apps/web/test/assistant.test.tsx`            |

CI is one workflow per check in `.github/workflows/`, each its own PR check: `eslint.yml` (`npm run lint -- --max-warnings=0`), `prettier.yml` (`npm run format:check`) and `typecheck.yml` on `ubuntu-latest`; `test.yml` (`npm test`, everything above except the real-Runtime test) and `build.yml` on `windows-latest`. All run on every pull request into `main` and every push to `main`; each starts with the shared local action `.github/actions/setup` (Node 24, the only place CI pins it, and `npm ci` with Electron's binary skipped). A newer push to a PR cancels its older run; every commit on `main` keeps its own. Dependabot (`.github/dependabot.yml`) bumps the Actions weekly in one grouped PR; npm dependencies are updated by hand. Packaging (ADR-0007): `installer.yml` builds the installer and the portable exe and runs `scripts/installer-smoke.ps1` (fuses, install, open, an Ollama round trip, quit, both uninstalls, portable) on PRs that touch packaging and on demand; it is not a required check. `release.yml` runs on `v*` tags: the five checks, `npm run dist`, the same test without Ollama, `SHA256SUMS.txt`, then the GitHub Release. `eslint.yml` and `typecheck.yml` also run on Windows and macOS (macOS on a Linux machine, with the packages npm installs on a Mac), and `test.yml` on Ubuntu and macOS. GitHub often has no Mac to give and cancels the job after 15 minutes: `Tests (macOS)` and `Packages (macOS)` read the result of the job that runs on the Mac (`scripts/mac-result.mjs`) and skip only that case, with a warning; any other result that isn't a success fails. `release.yml` skips nothing. `packages.yml` builds the Linux and macOS packages and runs `scripts/packages-smoke.mjs` on a clean machine (ADR-0022): install, sandbox, close, an Ollama round trip, Ollama as a systemd service, uninstall, AppImage; then `scripts/packages-update.mjs` updates an older build to the new packages, served from the runner itself (ADR-0024). `release.yml` publishes only when the three systems pass.

The ruleset "Proteger main" requires 11 checks before a merge, and nobody can bypass it: ESLint, Typecheck and Tests on the three systems, Prettier and Build. It matches them by job name, so renaming a job means changing the ruleset too, or every PR waits for a check that never reports. The packaging workflows (`installer.yml`, `packages.yml`, `update-e2e.yml`) can't be required, because they don't run on every PR; when they do run, they must be green before the merge all the same.

Not automated: clicking the tray and the uninstall page (the installer test only takes screenshots), and LM Studio in CI.

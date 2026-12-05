# MCP permission levels: off, read-only, control

Status: **in effect**. Supersedes ADR-0011's "read-only by design" and "plain JSON answers"; everything else in ADR-0011 stands.

## Decided

The user chooses what agents may do through the MCP, with one setting for every agent:

| Level          | `/mcp`  | Tools                                                                                                      |
| -------------- | ------- | ---------------------------------------------------------------------------------------------------------- |
| **Desligado**  | 404     | —                                                                                                          |
| **Só leitura** | answers | the read tools of ADR-0011                                                                                 |
| **Controle**   | answers | the read tools, plus `start_runtime`, `stop_runtime`, `load_model`, `unload_model`, `cancel`, `test_model` |

- **Stored** in `settings.json` as `{ "mcp": { "level": "off" | "read" | "control" } }`; the ADR-0011 shape (`enabled: true|false`) still loads, as `read` / `off`. Switching on from the tab starts at **Só leitura**: Controle is always an explicit choice.
- **Changing the level closes every open session**, like switching off. Clients open a new one on the 404 and get the new tool list; no notification channel is needed, and a session never holds tools it may no longer use. Each control tool also checks the level when it runs.
- **Control goes through the Supervisor**, nothing else: the same Ações (`perform`), the same Teste de modelo (`test`), the same locks, refusals and timeouts as the buttons. No new command, no new executable. `test_model` sends the default question and returns only the numbers, never the answer's text.
- **Long Ações.** Loading a model (~45 s) or starting Ollama (~40 s) outlasts many clients' tool timeout. A control tool sends a progress notification every 5 s while it waits (clients that support it reset their timeout) and, past 50 s, answers "still in progress, follow with get_status" **without cancelling** the Ação; `cancel` stays available. To carry those notifications, POSTs to `/mcp` now answer as an SSE stream (the SDK's default) instead of ADR-0011's plain JSON; `GET` stays 405.
- **Always visible.** Every Ação or test an agent asks for becomes an Aviso on screen ("Claude Code pediu: carregar qwen3:8b") and an `agent_action` event in the Histórico, which shows in the top-bar Atividade (it changes state). The Runtime's own events (carregando, carregado…) follow as usual. Refusals and failures come back to the agent as tool errors with the Supervisor's message.
- **Annotations.** Control tools are `readOnlyHint: false`; `stop_runtime`, `unload_model` and `cancel` are `destructiveHint: true`.

## Why

- Agents that run code want to switch models for a task (load a coder model, unload it after). Asking the user each time defeats the purpose; letting any agent do it silently breaks the panel's promise. A level the user picks, plus every Ação on screen, keeps both.
- One global level is what a single-user machine needs; per-agent permissions would need a way to tell agents apart that agents can't fake, which local processes without auth don't have (ADR-0002).
- Reusing the Supervisor means a control tool can't do anything the buttons can't: the invariants about model files, the launcher (ADR-0006), `lms` (ADR-0003) and "a test never loads" (ADR-0010) hold for agents too.

## Considered Options

- **Per-tool switches** (start/stop, load/unload, test): finer, but more choices than the risk warrants; revisit if users ask.
- **Agents may only undo what agents did**: protects what the user loaded, but surprises an agent that needs to switch models, and needs ownership tracking for every instance.
- **Confirm each Ação in the UI** (MCP elicitation or a dialog): safest, but most clients don't support elicitation yet, and an agent waiting on a dialog nobody sees stalls.
- **Notify `tools/list_changed` instead of closing sessions**: needs the standalone GET stream that `/mcp` doesn't offer.

## Consequences

- `Settings.mcp` is `{ level }`; `SettingsView.mcp` carries `level`. `ActivityKind` gains `agent_action` with `agent: { client, tool, action }`.
- The Integrações tab's switch becomes a three-way choice. The Histórico's MCP filter shows queries and agent Ações.
- AGENTS.md: "The MCP only changes state at the Controle level, always through the Supervisor."

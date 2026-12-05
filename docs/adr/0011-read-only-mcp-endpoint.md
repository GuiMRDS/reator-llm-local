# A read-only MCP endpoint inside the Daemon

Status: **in effect**, amended by [ADR-0012](0012-mcp-permission-levels-and-control.md): the user picks a level (off, read-only, control), and POSTs answer as SSE.

## Decided

Agents (Claude Code, Claude Desktop, Cursor, OpenCode, VS Code) can ask the Reator about this machine's local AI through the **Model Context Protocol**. This first step is **read-only**: no MCP tool or resource starts, stops, loads, unloads or tests anything.

- **Where.** An endpoint in the Daemon itself, `http://127.0.0.1:4317/mcp`, with the Streamable HTTP transport of the official TypeScript SDK (`@modelcontextprotocol/sdk`). No extra executable and no Node on the user's machine: the packaged app can't act as a Node to run a stdio server, because ADR-0009 turns the `RunAsNode` fuse off.
- **Off by default.** A switch in the new **Integrações** tab turns it on; the choice lives in `%LOCALAPPDATA%\reator-llm-local\settings.json` (`{ "mcp": { "enabled": false } }`), read and written by `GET`/`POST /api/settings` and pushed to every open tab with a `settings` SSE event. While off, `/mcp` answers 404. Turning it off closes the open sessions at once.
- **Sessions in memory.** Each `initialize` opens a session (`Mcp-Session-Id`) that remembers the client's name (`clientInfo.name`, at most 64 characters, control characters removed), so the Histórico can say who asked. At most 16 sessions: one more drops the one idle the longest; 30 min idle closes a session. A Daemon restart forgets them, and clients open a new one on the 404, as the spec asks. Answers are plain JSON (`enableJsonResponse`); `GET /mcp` (the server-to-client stream) answers 405 because nothing is ever pushed.
- **Guards.** Every guard of ADR-0002 still applies (Host header, `application/json` POSTs). On top, a request with an `Origin` header is refused (403) unless the origin is the Daemon's own (`http://127.0.0.1:<port>`, `http://localhost:<port>`); command-line agents send no `Origin`. No token: like the rest of the Daemon API, anything running as a local process can read it, and nothing it exposes is more than the UI already shows.
- **Read-only by construction.** The MCP module only receives a `ReatorReadView` (`snapshot()`, `metrics()`, `activity()`, `servers()`), never the Supervisor or the `ServerDirectory`, so a tool can't call `perform`, `test`, `add` or `refresh` — it doesn't type-check. `list_servers` returns what the `ServerDirectory` already knows (it checks every 15 s) instead of probing on an agent's behalf.
- **Tools** (all `readOnlyHint: true`, `openWorldHint: false`): `get_status`, `list_models`, `get_resources`, `list_servers`, `get_model_benchmarks` (the latest "tested" events of the Histórico) and `recommend_model` (picks among models **already loaded**, by the latest Teste de modelo, and says why when none fits). **Resources**: `reator://snapshot` and `reator://metrics`. Inputs and outputs are zod schemas in `packages/shared`, turned into JSON Schema by the SDK; every answer carries `structuredContent` and the same JSON as text with a one-line summary.
- **English for agents.** Names, descriptions, summaries and messages of the MCP are in English (what MCP clients expect, and what the agent reads); numbers are raw (bytes, %, ms). This is the one exception to "everything the user reads is pt-BR": the user reads the agent's answer, not the MCP's.
- **Histórico.** MCP calls become `queried` events ("Claude Code consultou via MCP · get_status, list_models · 7 chamadas") with the client, the tools used and how many calls, never the arguments. Calls from one client up to 10 min after its last one update that event (same id, moved to the top) instead of adding one per call, so agents don't push Runtime events and test results out of the 200 kept. They don't show in the top-bar Atividade menu nor count as unread: they change nothing.

## Why

- **Inside the Daemon** because it already owns the data and the guards, runs in every setup (web, desktop, the future installer) and needs nothing installed.
- **Read-only first** because an agent that can load models can fill the GPU or unload the model the user is working with. Control by agents, if it comes, will be a new Ação-level decision with its own ADR.
- **Sessions** because tool calls carry no client name; without one the Histórico could only say "someone asked".
- **Grouping in the Histórico** because an agent can make dozens of calls a minute; one event per call would turn a 200-event history into a call log.

## Considered Options

- **A stdio server in `apps/mcp`** calling the Daemon's HTTP API: what every client speaks, but it needs Node on the machine (the packaged app can't be one, ADR-0009) and is a second program to ship. Clients that only speak stdio (Claude Desktop's config file) use the community bridge `npx mcp-remote http://127.0.0.1:4317/mcp`, which also needs Node; the Integrações tab says so.
- **Stateless Streamable HTTP**: simpler, but the client name would have to come from `User-Agent`.
- **A token** in the URL or a header: protects nothing the rest of the Daemon API doesn't already expose to local processes, and makes every copied config secret. Revisit with network access (ADR-0008).
- **One Histórico event per call**: rejected, see Why.
- **Benchmarks kept apart from the Histórico** (e.g. in `cache.json`): survive "Limpar histórico", but a second source of truth. `get_model_benchmarks` says so when there are none.

## Consequences

- New `ActivityKind` `"queried"` with `mcp: { client, tools, calls, since }`; `ActivityLog.recordQuery({ client, tool })`.
- New file `settings.json`; new routes `GET`/`POST /api/settings`; new SSE event `settings`.
- Client support for resources varies (OpenCode and Claude Code read them; Cursor's support was not confirmed), so the resources only repeat what the tools return.
- The configs the tab copies follow each client's documentation: Claude Code and VS Code (`.mcp.json`, `"type": "http"`), OpenCode (`opencode.json`, `mcp.servers`, `"type": "remote"`, `"oauth": false`), Cursor (`mcp.json`, `"url"`), Claude Desktop (`mcp-remote` bridge).

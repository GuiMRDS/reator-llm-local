# A Gateway that lets agents use local models through the Reator

Status: **in effect**.

## Decided

Coding agents (Claude Code, OpenCode, Aider, Continue, Cline…) can use a local model as their "brain" by pointing their base URL at the Reator instead of at the Runtime. The Reator forwards each request to the Runtime and measures it: tokens in and out, time to first token, tokens per second, duration, outcome. That is the only way to see what an agent spends: Ollama and LM Studio don't report per-request usage to anyone but the caller.

- **Where.** Inside the Daemon, `http://127.0.0.1:4317/gateway/<runtimeId>/…`, one prefix per Runtime (`ollama`, `lmstudio`); no extra port. The agent picks the model by the Runtime's own name. ADR-0002's guards still apply (Host header, `application/json` POSTs).
- **A closed list of routes**, the three APIs a Runtime may speak, anything else 404:
  - Ollama's own: `POST api/chat`, `api/generate`, `api/embed`, `api/embeddings`, `api/show`; `GET api/tags`, `api/ps`, `api/version`.
  - OpenAI-compatible: `POST v1/chat/completions`, `v1/completions`, `v1/embeddings`; `GET v1/models`.
  - Anthropic Messages (Ollama ≥ 0.14, LM Studio): `POST v1/messages`. Claude Code runs with `ANTHROPIC_BASE_URL=http://127.0.0.1:4317/gateway/ollama`.
    `api/pull`, `api/delete`, `api/create`, `api/copy`, `api/push` never pass. The query string is kept (Claude Code sends `?beta=true`).
- **Off by default**, its own switch in `settings.json` (`gateway.enabled`), separate from the MCP level: the MCP is an agent asking and administering, the Gateway is an agent using a model. While off, `/gateway/*` answers 404.
- **Never starts a Runtime.** A request for a Runtime that isn't running gets 503 "Ligue o Runtime no Reator ou pelo MCP" in the API's own error shape. A Runtime that doesn't accept the connection (refused, or 10 s to connect) is also 503. There is no limit on how long it takes to start answering: a long prompt or a load can take a minute before the first byte.
- **Loads a model only if the user allows it.** Asking Ollama for a model that isn't in memory loads it. With `gateway.allowLoad` off (the default), such a request is refused (409, "O modelo não está na memória…") before reaching the Runtime; on, it is forwarded and the load shows in the Histórico like any other. GET routes and `api/show` don't load and always pass.
- **No Runtime lock.** Gateway requests don't take the Supervisor's per-Runtime lock: the Runtime queues requests itself, and a lock would grey out the user's Descarregar/Desligar while an agent chats. A Teste de modelo run while an agent uses the same model measures less; the card says so while there is Gateway traffic on that model.
- **Who.** Agents put their "API key" in `Authorization: Bearer …` or `x-api-key`; the Gateway takes that value as the **agent's name** (the copied configs already fill it: `opencode`, `aider`, `claude-code`), else the `User-Agent`'s product, else "Agente desconhecido". It is a label, never a secret: not required, not checked, not forwarded to the Runtime.
- **What is kept**, per request: time, agent, Runtime, model, API, input and output tokens, time to first token, tokens/s, duration, outcome (`ok`, `error`, `cancelled`). **Never** the text of the request or of the answer (as ADR-0010). Requests live in `usage.json` (7 days, at most 5,000), apart from the Histórico (they are many); totals per day, agent and model live there for 90 days. Gateway requests don't enter the Histórico; what changes state (a load the Gateway caused) still does, through the Supervisor's own observation.
- **Counting tokens.**
  - Ollama's API: `prompt_eval_count`, `eval_count`, `eval_duration` of the final chunk or the single answer.
  - OpenAI's API: `usage`. A streamed answer only carries it when the request asks with `stream_options.include_usage`; the Gateway adds that option when the agent didn't, and drops the extra usage-only chunk before it reaches the agent.
  - Anthropic's API: `message_start.message.usage.input_tokens` and `message_delta.usage.output_tokens` (or the single answer's `usage`).
  - With no counts from the Runtime, chunks with content are counted and the number is marked estimated ("≈").
- **Limits.** Body up to 32 MB (images in base64). No time limit on generation. When the agent closes the connection the request to the Runtime is aborted and counted as `cancelled`.
- **On screen.** The Integrações tab becomes **Agentes**: requests in progress (agent, model, tokens/s, time to first token), token totals for today and the last 7 days by agent and by model, the latest requests, and the config panel (MCP level, Gateway switch and "pode carregar modelos", ready-to-paste configs for MCP and Gateway). The MCP gains the read tool `get_token_usage`.

## Why

- **Measure what passes through.** Per-request tokens only exist in the response; a proxy is the one place that sees them without changing the agent.
- **Inside the Daemon** for the same reasons as ADR-0011: it owns the Runtimes' state and the guards, and needs nothing installed.
- **A closed list** keeps the Gateway from becoming a way around the Ações: pulling, deleting or creating models stays outside the Reator, and nothing reaches a route the Reator doesn't understand.
- **Never storing text** keeps the promise ADR-0010 made: the Reator shows numbers about the AI, not the user's conversations.

## Considered Options

- **A separate port imitating Ollama exactly**, for tools that don't accept a path in the base URL: one more port and listener to guard; revisit if a popular agent needs it.
- **One route that finds the Runtime by model name**: names repeat across Runtimes.
- **Delegation through MCP** (`ask_local_model`, a cloud agent sending subtasks to a local model): turns the MCP into a chat, which ADR-0010 refused; later, if asked.
- **Taking the Runtime lock per request**: rejected, see Decided.
- **Keeping requests in the Histórico**: hundreds per hour would push Runtime events out of the 200 kept.

## Consequences

- `settings.json` gains `gateway: { enabled, allowLoad }` (both false when missing). New file `usage.json`. New SSE event `usage`; `GET /api/usage`.
- `ReatorReadView` gains `usage()`; new MCP tool `get_token_usage`.
- AGENTS.md: "The Gateway forwards a closed list of routes, never starts a Runtime, loads a model only if the user allows it, and never stores the text of requests or answers."
- Cursor can't use the Gateway: it only reaches models through a public address.

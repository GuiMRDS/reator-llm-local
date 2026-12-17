# Full context by default; a limit only when the user picks one

Status: **in effect**. Changes ADR-0015 ("Context: … 8k (default)") and ADR-0014's default profile (8k).

## Decided

Local models come **without a context limit of the Reator**: each model gets the context it was trained with. A limit is something the user picks, per Runtime, never a default.

- **llama.cpp.** The default profile (ADR-0014) is everything on the GPU at the **model's maximum context**, read from the GGUF (8192 only when the header doesn't say). Plain "Carregar":
  1. the newest profile **the user picked in the Assistente** that loaded on this machine (`profiles.json` entries now carry `chosen`; entries written before this ADR have no flag, so their 8k from the old default doesn't count as a choice; they still show as "Já carregou aqui");
  2. otherwise, if the whole model fits on the GPU at its maximum, it loads at once;
  3. otherwise the **Assistente opens on the maximum**, says why it doesn't fit ("Com 40.960 tokens de contexto o modelo não cabe inteiro na GPU: o cache do contexto ocupa 5,6 GB") and offers **the largest context that fits** ("Usar 22.528 tokens"), found on the spot by a binary search over the plan (multiples of 1024, at least 2048). The profiles that use the RAM stay on offer. The Reator **never loads a limited context silently**.
- **The Assistente** opens on the user's last choice, else on the maximum (`GET /api/llamacpp/assistant` without `contextSize`). Its selector: "Máximo do modelo", then, largest first, 32k, 16k, 8k, 4k and "Maior que cabe na GPU".
- **Ollama.** When the Reator starts Ollama it sets `OLLAMA_CONTEXT_LENGTH` (the launcher hands extra environment variables to the Runtime, `SpawnOptions.env`): the user's limit, or 1.048.576 for "no limit". Ollama gives each model the smaller of that and the model's own maximum: checked on Ollama 0.32: with 1.048.576 set, `ollama ps` shows `nomic-embed-text` at 2048, its own maximum, and the server log shows `OLLAMA_CONTEXT_LENGTH:1048576` when the Reator starts it. If the user set `OLLAMA_CONTEXT_LENGTH` themselves and leaves "Máximo do modelo", theirs is kept. An Ollama started outside the Reator keeps its own setting, and the dialog says so; a change applies the next time the Reator starts Ollama.
- **Ollama asks before a load that won't fit.** Before "Carregar" on an Ollama the Reator started, the Daemon estimates the load at the context Ollama will give the model (`GET /api/load-check?runtimeId=ollama`; `/api/ollama/load-check` until 1.1.0): the weights (the model's GGUF blob) plus its KV cache at that context (f16, from the GGUF header, as in ADR-0015) plus 0,5 GB, against the free VRAM + RAM less the Assistente's margins. When it doesn't fit, a dialog says how much it needs and how much is free, and offers **"Carregar assim mesmo"** or **"Limitar a N tokens e reiniciar o Ollama"** (N = the largest of 32k, 16k, 8k, 4k that fits): it saves the limit, stops and starts Ollama (the variable is read at start; the dialog says that its loaded models leave memory) and loads. Unknown cases (Ollama started elsewhere, a model whose header doesn't say its maximum) load as before.
- **LM Studio.** `lms load --context-length N`: the user's limit capped at the model's maximum, else that maximum (`max_context_length` from LM Studio's listing); without either, the flag is left out (LM Studio's own default).
- **LM Studio asks too (1.1.0).** The same check before "Carregar" (`GET /api/load-check?runtimeId=lmstudio`), at the context `lms load` will ask for: the weights (the GGUF file's size) plus the KV cache at that context (f16, LM Studio's default, from the GGUF header) plus 0,5 GB, against the same budget. LM Studio's API gives no file path, so a model it lists (by its key) is matched to **the only GGUF in its models folder of exactly the `size_bytes` it reports** (all parts of a split model together); a model listed from the disk is its own file. The dialog offers **"Carregar assim mesmo"** or **"Limitar a N tokens e carregar"**: the limit is saved as LM Studio's limit in Configurar, like Ollama's, and goes on that very load (`--context-length`); nothing is switched off. Unknown cases load as before: an MLX model (`format: "mlx"`), no context to ask for (LM Studio off and no limit: `lms load` then uses LM Studio's own default), no GGUF of that size or more than one, a header without the maximum.
- **Where the user limits it.** "Configurar" on the Ollama and LM Studio cards: "Contexto do Ollama / do LM Studio" with **Máximo do modelo (padrão)**, até 32.768, 16.384, 8.192 or 4.096 tokens. Kept in `settings.json` as `context: { ollama, lmstudio }` (`null` = no limit; 2048–1.048.576 otherwise). For llama.cpp the limit is the Assistente's context selector, per model.
- **What runs is visible.** `LoadedInstance.contextLength` (Ollama's `/api/ps` `context_length`, the llama.cpp profile's context) shows in the model's row: "308 MB VRAM · 0 B RAM · contexto 2.048".

## Why

- The user asked for models "sem limite, com possibilidade de limitar". An 8k default quietly cut models trained for 32k–128k, and nothing on screen said so.
- A context that doesn't fit is not a reason to cut it in silence: the Assistente already knows the memory, so it can say what fits and let the user choose between a smaller context and a slower placement.
- Ollama's own default (4096 below 24 GB of VRAM) is a limit the user never chose either.

## Considered Options

- **Keep 8k and add a "máximo" choice.** Rejected: the user asked for no limit by default.
- **Load at the largest context that fits, automatically.** Rejected: that is a limit the user didn't pick; the Assistente shows it as one click instead.
- **`num_ctx` on each Ollama request.** Rejected: it would reload a model each time a different client asks with another value, and the Gateway forwards requests unchanged (ADR-0013).

## Consequences

- A large context takes memory: on an 8 GB card Ollama may keep part of `qwen3:8b` on the CPU at 40.960 tokens. The dialog says so; "Até 8.192 tokens" brings the old behaviour back.
- 1.1.0: `GET /api/load-check?runtimeId&modelId` replaces `/api/ollama/load-check` (only the web, shipped with the Daemon, used it); `OllamaLoadCheck` is now `LoadCheck`; `LmStudioProvider.contextEstimate`.
- An agent's load through the MCP or the Gateway is not checked, on either Runtime: there is no one to answer the dialog.
- `Settings.context`, `SettingsPatch.context`, `SettingsView.context`; `AssistantQuery.contextSize` optional; `AssistantView.lastChosen` and `largestFit`; `ProfileLog.lastChosen` and `recordLoad(…, chosen)`; `SpawnOptions.env`; `CONTEXT_LIMITS`.

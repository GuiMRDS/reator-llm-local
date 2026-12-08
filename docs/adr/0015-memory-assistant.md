# Assistente de memória: how it estimates, what it decides, its limits

Status: **in effect**; the default context and plain "Carregar" changed in ADR-0017 (the model's maximum, the user's own choice).

## Decided

For a llama.cpp model (ADR-0014), the **Assistente de memória** reads the model's GGUF header and the machine's free memory, and proposes **Perfis de execução** from the fastest to the one that saves the most memory, each with its estimated VRAM and RAM, an expected speed and the exact `llama-server` command. The user picks one; the Reator loads with it; a Teste de modelo measures it; what was measured is kept and shown next to the estimate.

- **Inputs.** The GGUF summary (`packages/core/src/gguf/`): bytes per layer split into attention, experts, dense FFN and other, plus embeddings and output; layers; KV heads per layer, key and value lengths; experts and active experts. The machine, from the Daemon's latest metrics sample (ADR-0005): VRAM free = dedicated total − used, RAM free = total − used, and the disk's **type** (NVMe, SSD, HD) from Windows' storage cmdlets through `MetricsSource.diskKindOf`, once per drive letter. No disk benchmark.
- **Margins, never crossed.** VRAM: free − (0.5 GB + 5 % of the card). RAM: free − 2 GB. A profile that needs more than that is not offered. If none fits, the Assistente says so ("Não cabe nesta máquina…", with the numbers and, for MoE, how much free RAM would be enough) and offers nothing to load.
- **The estimate.**
  - Weights per place, from the header's bytes. Token embeddings always stay in RAM (llama.cpp keeps them on the host).
  - KV cache = context × Σ layers (KV heads × (key + value length)) × 2 bytes (f16) or 34/32 bytes (q8_0).
  - GPU compute buffer: 0.5 GB. llama-server turns flash attention on by itself where the backend has it, so there is no context-sized score matrix. Measured on the reference machine (Qwen3-8B Q4_K_M, 8,192 tokens, Vulkan): weights + KV + 0.5 GB came within 0.2 GB of what the process held.
  - RAM overhead of the process: 0.5 GB.
- **The four profiles** (llama.cpp offloads the _last_ `-ngl` layers; `--n-cpu-moe N` keeps the experts of the _first_ N layers on the CPU):
  1. **Tudo na GPU** — `-ngl all`. When it fits, nothing slower is offered.
  2. **Experts na RAM** (MoE) — `-ngl all --n-cpu-moe N` with the **smallest** N whose remaining VRAM fits; offered only if the moved experts fit in RAM.
  3. **Parcial** — `-ngl K` with the **largest** K that fits in VRAM (K = 0 is CPU only, with a warning); the rest, its KV and the output layer in RAM.
  4. **Experts no disco** (MoE) — only when no profile keeps the experts in RAM: the same placement as Experts na RAM (or CPU only), with mmap on (llama.cpp's default) and never `--mlock`, so expert pages the RAM can't hold are read from the file as needed. Needs at least 1 GB of RAM beyond the fixed part. Always marked "Muito lento: pode levar segundos por palavra" and always confirmed.
- **Speed.** Generating a token reads every weight it uses once: dense weights whole, experts at their active share (8 of 128 → 1/16). Time per token = 2.5 ms + bytes in VRAM / 250 GB/s + bytes in RAM / 40 GB/s + expert bytes left on disk / disk speed (NVMe 2, SSD 0.5, HD 0.1 GB/s). Classes: **alta** ≥ 15 tok/s, **média** 4–15, **baixa** < 4. Checked on the reference machine: Qwen3-0.6B estimated 282, measured 278 tok/s; Qwen3-8B estimated ~47, measured 47.4.
- **Learning from measurements.** `profiles.json` (data folder) keeps, per model file (name + size + mtime) and per machine (GPU + VRAM + RAM), each profile's outcome (loaded / failed with its reason), the estimate shown and the latest Teste de modelo tokens/s. The Assistente shows "Medido aqui: …" or "Falhou aqui: …" beside the estimate, and multiplies later estimates on that machine by the median measured / estimated (clamped to ¼–4×), saying "ajustados pelos seus testes".
- **Choices the user makes.** Context: 4k, 8k (default), 16k, 32k or the model's maximum (never above it; ADR-0017 made the maximum the default). KV cache f16 or q8_0 (`-ctk q8_0 -ctv q8_0 -fa on`).
- **Confirmation.** A profile using more than half of the free RAM, and every disk profile, needs a checkbox stating the RAM it will take before "Carregar com este perfil" is enabled.
- **Plain "Carregar".** Uses the newest profile that loaded this model on this machine; with none, it opens the Assistente instead of guessing. A load reaching the Daemon without a profile uses that remembered profile too, else ADR-0014's default (everything on the GPU).
- **Where.** The estimate and the log are pure core code (`packages/core/src/assistant/`); the Daemon serves `GET /api/llamacpp/assistant?modelId&contextSize&kvCache`; the web shows it in a modal dialog (radio group of profiles, copyable command, confirmation, "Testar agora"). Agents don't get the Assistente: they may not load llama.cpp models (ADR-0014).

## Why

- **Promise numbers before loading.** Ollama and LM Studio find out by trying; a failed load of an 18 GB model takes minutes and can push the machine into swap. Here the user sees what will happen and why.
- **Never cross the margin** is the user's safety: on Windows, a GPU driver silently spills into shared memory (system RAM) when VRAM runs out (seen on the reference machine: 1.2 GB spilled), which slows everything and doesn't fail.
- **A simple, checkable model** (bytes over bandwidth) is right to within a few percent for the common case and is corrected by measurements; a learned model would need data the Reator doesn't have.

## Considered Options

- **Letting llama.cpp place the model (`--fit on`)**: no numbers before loading; ADR-0014 turns it off.
- **`-ot` / `--override-tensor` regexes** for finer placement: free text into the command; `--n-cpu-moe` covers the MoE case with a number.
- **A disk benchmark** for the disk profile: minutes of I/O for a profile that is slow anyway; the type is enough to warn.
- **Using "available" RAM including the standby cache**: the OS gives it back, but slowly and not always; free − 2 GB stays honest.

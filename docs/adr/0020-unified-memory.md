# Unified memory: one budget, two profiles

Status: **in effect** from 2.0. Extends ADR-0015 (the estimate) and ADR-0017 (the check before a load) to machines whose CPU and GPU share the RAM. Only **Apple Silicon** counts as unified; PCs with an integrated GPU stay as in ADR-0015.

## Decided

- **One budget**: the smaller of the free RAM less the 2 GB margin and what the GPU may still take (its limit less what it uses now). VRAM and RAM are never added up.
- **The GPU's limit** is `iogpu.wired_limit_mb` when the user set it, else 2/3 of the RAM up to 36 GB and 3/4 above. Apple doesn't document the default: these are measurements by others. The Reator only reads the setting; changing it needs an administrator.
- **Two profiles.** _Tudo na GPU_ (`-ngl all`) and, for a MoE that doesn't fit, _Experts no disco_ (`-ngl all --n-cpu-moe <all layers>`, the CPU reading the experts from the mapped file). _Experts na RAM_ and _Parcial_ move bytes from one place to the same place, so they are not offered.
- **Speed.** The formula of ADR-0015 with the chip's published bandwidth for every byte in memory (the lower figure where a chip has two); 100 GB/s for a chip not listed. Tests on the machine correct it, as before.
- **Confirmation.** _Tudo na GPU_ asks for none, since plain "Carregar" loads it directly (ADR-0017) and the budget has already kept its margin; _Experts no disco_ always asks.
- **On screen and to agents.** `Metrics.gpu.unifiedMemory` says it, without naming a system. The screen shows "Memória unificada" and measures the Runtimes by the RAM they hold (macOS doesn't tell each process's share of the GPU); `get_resources` tells agents that `vram` is part of `ram`.

## Why

- Adding VRAM and RAM on a Mac would promise the same bytes twice, and the load would push the machine into swap: the failure ADR-0015 exists to prevent.

## Consequences

- With a lot of free RAM and a model between the GPU's limit and that RAM, the budget is conservative: a dense model is refused although the CPU alone could run it.
- The estimates have **not been measured on a real Mac**: the reference machine runs Windows, and CI's Macs are virtual. The first tests on each machine correct the speed.

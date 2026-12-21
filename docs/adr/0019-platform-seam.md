# What differs between systems lives in `Platform`, `MetricsSource` and `CommandRunner`

Status: **in effect** from 2.0. Carries out the Linux and macOS part of ADR-0008; Windows behaves as in ADR-0005 and ADR-0006.

## Decided

- **`Platform`** (`packages/core/src/platform.ts`), built once by the Daemon, holds the data folder, the log folder, where each Runtime's executables are, the Ollama models folder, and the **words** the web shows about the system (the trash's name, the install command). The web receives the words as `settings.host` and never asks which system it runs on.
- **Folders.** Linux follows XDG (`~/.local/share/reator-llm-local`, logs in `~/.local/state/reator-llm-local/logs`); macOS uses `~/Library/Application Support/reator-llm-local` and `~/Library/Logs/reator-llm-local`.
- **Launcher.** On Linux and macOS a Runtime starts detached, leading its own process group, and writes stdout and stderr to private log files (0600), never to a pipe: when the Daemon died, the Runtime's next write to a pipe would kill it (SIGPIPE).
- **Stopping.** SIGTERM, then SIGKILL after 5 s. A process is recognised by the **full path** of what it runs, so a reused pid or another program of the same name is left alone. Windows keeps comparing by file name with `taskkill`.
- **System services.** An Ollama run by systemd (system or user unit) or a launchd agent was started outside the Reator and belongs to the system: it is shown, measured, loaded and tested, but **never switched off**. The card shows the command the user may run; the Reator never runs it. Nothing ever uses `sudo` or asks for an administrator's password.
- **Metrics.** Linux reads `/proc` and `/sys`, plus `nvidia-smi` for NVIDIA and sysfs/fdinfo for AMD; Intel GPUs show "—". macOS runs short commands (`ps`, `vm_stat`, `netstat`, `ioreg`) every 2.5 s. What a system doesn't report is null, shown as "—", never 0.

## Why

- One place that knows the system keeps the Supervisor, the shared schemas and the web the same everywhere, and every system's rules testable on any system.
- Stopping a service would need a password, and the service manager could start it again: a button that seems not to work.

## Considered Options

- **`process.platform` checks where needed**: each one would be a place to forget when a system changes.
- **`powermetrics` on macOS, `rocm-smi` on AMD**: the first needs an administrator, the second isn't installed by default.

## Consequences

- An Ollama service that is installed but stopped isn't detected: "Ligar" starts the user's own `ollama serve`.
- Linux on ARM and Intel GPU metrics are left for later (`docs/ROADMAP.md`).

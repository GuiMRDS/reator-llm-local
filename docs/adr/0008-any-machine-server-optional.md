# Local AI on any machine; server use is an option, not the focus

Status: **in effect** for Linux and macOS since 2.0 (ADR-0019 to ADR-0022). Network access is still deferred.

## Decided

The Reator is a platform to run and watch **local AI on any machine**: a laptop, a desktop or a server. Running on a server is one option among others, never what the design is built around. Concretely, when this is implemented:

- **Windows, Linux and macOS.** The seams that make this possible already exist: `MetricsSource` (Windows CIM loop today, a Node fallback elsewhere) and `CommandRunner` (the hidden-console launcher of ADR-0006 is Windows-only; a detached child is enough elsewhere). What's missing: Linux/macOS metrics with GPU (NVIDIA via `nvidia-smi`, AMD via `rocm-smi`, Apple via `powermetrics`/IOKit), per-process usage, and controlling Runtimes that run as system services (systemd, launchd).
  _Done in 2.0. Two changes to this list: Apple's GPU is read with `ioreg` and not `powermetrics`, which needs `sudo`; and a Runtime run by a system service is shown, measured and used, never switched on or off (ADR-0019)._
- **Network access is optional and off by default.** Local mode stays the default and the safest (ADR-0002: bound to `127.0.0.1`, no login). Opening the Daemon to the network will require login and HTTPS, and is an explicit choice of whoever installs it.
- **Watching other machines is already possible, read-only.** The "Servidores" tab accepts addresses of other machines (e.g. a GPU server at home), shows whether they answer, their APIs and models, and never controls them. This needs no change to the security model: the Daemon only _queries_ addresses the user added. (ADR-0010 adds one exception: the Teste de modelo the user starts sends one bounded question to a model the server exposes.)

## Consequences

- Nothing Windows-specific should leak into the shared schemas, the Supervisor or the web UI; it stays behind the two seams above.
- The installer work (electron-builder, ADR-0007) and the multi-platform work are planned as one final stage, so packaging is designed once for every OS.

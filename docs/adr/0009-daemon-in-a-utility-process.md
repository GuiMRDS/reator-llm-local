# The desktop starts the Daemon in a utility process; the RunAsNode fuse goes off

Status: **in effect**. The fuses are set by the installer build since 1.0.0 (ADR-0007, "As built"), and the clean-machine test checks that `RunAsNode` is off. Supersedes ADR-0007's line "the Daemon runs on Electron itself with `ELECTRON_RUN_AS_NODE=1`".

## Decided

**Daemon start.** When no Daemon answers `GET /api/health`, `apps/desktop/src/main.ts` starts the bundled `daemon.mjs` with `utilityProcess.fork` (`serviceName: "Reator Daemon"`, stdout/stderr piped for the error dialog) instead of `spawn(process.execPath)` with `ELECTRON_RUN_AS_NODE=1`. Everything else stays: adopt a running Daemon (ADR-0002), stop on "Sair" only the Daemon this app started (ADR-0007), never the Runtimes.

**Fuses (set by the installer).** The packaged executable has these Electron fuses flipped, through electron-builder's `electronFuses` option (or `@electron/fuses` in an `afterPack` hook if the version in use lacks it):

| Fuse                                    | Value | Why                                                                                       |
| --------------------------------------- | ----- | ----------------------------------------------------------------------------------------- |
| `RunAsNode`                             | off   | `ELECTRON_RUN_AS_NODE` would turn our signed-looking exe into a plain Node.js for anyone. |
| `EnableNodeOptionsEnvironmentVariable`  | off   | `NODE_OPTIONS` (`--require`, `--inspect`) could inject code into the app.                 |
| `EnableNodeCliInspectArguments`         | off   | `--inspect` would open a debugger port on the app.                                        |
| `EnableCookieEncryption`                | on    | Cookies at rest encrypted with the OS key store.                                          |
| `EnableEmbeddedAsarIntegrityValidation` | on    | The app's asar is checked against the hash baked into the exe.                            |
| `OnlyLoadAppFromAsar`                   | on    | The app code only loads from that verified asar.                                          |
| `GrantFileProtocolExtraPrivileges`      | off   | The UI loads from `http://127.0.0.1`, never `file://`.                                    |

Nothing in the app needs the fuses that go off: the Daemon no longer uses `ELECTRON_RUN_AS_NODE`, and neither the shell nor the Daemon reads `NODE_OPTIONS` or `--inspect`.

## Why

Electron's security guidance is to turn `RunAsNode` off: while it is on, any process can run our executable with `ELECTRON_RUN_AS_NODE=1` as an ordinary Node.js, which also borrows the app's identity and any trust Windows grants it (Smart App Control, firewall rules, a future signature). With `ELECTRON_RUN_AS_NODE` the fuse had to stay on; a utility process runs Node inside Electron without it.

## Considered Options

- **Keep `ELECTRON_RUN_AS_NODE`** (ADR-0007's plan): works, but forces `RunAsNode` on.
- **Ship a separate `node.exe`**: no fuse needed, but ~80 MB more and a second runtime to update.
- **Run the Daemon inside the main process**: rejected in ADR-0002 (the web would only work while the desktop is open).

## Consequences

- Verified on Windows with Electron 45.5, comparing the old and new start side by side: the real `daemon.mjs` (ESM) runs in the utility process with the same memory (~122 MB); the ADR-0006 launcher works from inside it, and what it starts survives both a normal quit and `taskkill /T /F` of the app; the Daemon itself ends with the app (quit, tree kill or a crash of the main process), as before.
- The utility process can only be forked after `app.whenReady()`, which is where `ensureDaemon` already runs.
- In Task Manager the Daemon shows under the app as "Reator Daemon" (an `electron.exe --type=utility`), not as a separate Node.
- `daemon.mjs` stays outside the asar (ADR-0007), so asar integrity doesn't cover it. Accepted: the per-user install folder is writable by the user, and anyone who can write there already runs code as that user.
- In development (`npm run desktop`) the fuses stay as Electron ships them; only the installer's executable is fused.
- With the stock executable, `ELECTRON_RUN_AS_NODE=1 electron.exe -e "…"` runs the script as Node: the risk is real today. A fused copy could not be run on the reference machine: writing fuses (like any change electron-builder makes to the exe) breaks Electron's signature, and **Smart App Control blocks unsigned executables outright** ("Uma política de Controle de Aplicativo bloqueou este arquivo"), not only with the SmartScreen warning ADR-0007 expects. Whoever builds the installer must test the fused exe on a machine without Smart App Control and revisit ADR-0007's "no code signing" for machines that have it on. _Update (1.0)_: the exe electron-builder produces (fuses written, then the asar integrity resource) ran on the reference machine with Smart App Control on, even marked as downloaded; the fused exe is tested on a fresh CI runner every release. What Smart App Control does with an unsigned file depends on its cloud reputation, so ADR-0007 keeps the README warning.

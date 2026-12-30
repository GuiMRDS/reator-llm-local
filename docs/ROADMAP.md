# What's next

What comes next, what was left for later and why. A decision that is hard to reverse gets an ADR before it is implemented.

The Reator is for **anyone who runs AI on their own machine**: one panel over the engines that already exist, not one more engine. At most one version with new features a month; fixes come out when needed.

## Next

- **Signed executable.** The app ships unsigned: SmartScreen may warn, and Smart App Control, which decides by each file's reputation, may block it (on the reference machine it opened; the Electron of `npm run desktop` is blocked). The chosen path is the [SignPath Foundation](https://signpath.org), free for open source; the application hasn't been sent yet. If it is refused, or there is no answer in about 4 weeks, we apply again once the project has more users; a paid OV certificate only comes in if reports show that Windows is stopping people from installing. The signature must also cover the Electron DLLs that come unsigned (`ffmpeg.dll` and others). It ships with a new ADR, and then the in-app update ([ADR-0018](adr/0018-update-with-consent.md)) starts checking the signature (`publisherName`).
- **The first minutes (2.2)**: what someone sees when opening the Reator without any runtime or model.
- **Start with the system (2.2)** ([ADR-0007](adr/0007-desktop-packaging-and-tray.md)): an option in the tray menu, off by default, only in the installed app.
- **Linux and macOS out of beta.** They are proven in CI, not on real machines. Each one leaves beta with two reports from different people, on real machines, covering install, starting a runtime, loading a model and seeing the GPU, with no serious error open. On macOS, one of them must compare the predicted speed, which comes from public tables, with the measured one ([ADR-0020](adr/0020-unified-memory.md)). [Send yours](https://github.com/GuiMRDS/reator-llm-local/issues/new?template=real-machine.yml).

## When people ask for it

These wait for real requests: [open an issue](https://github.com/GuiMRDS/reator-llm-local/issues/new/choose) if you need one.

- **Network access** ([ADR-0008](adr/0008-any-machine-server-optional.md)): off by default; when on, it requires login and HTTPS and shows who is connected. It is the riskiest change on this list: today the Daemon only answers on `127.0.0.1` and has no authentication ([ADR-0002](adr/0002-standalone-daemon-on-fixed-localhost-port.md)).
- **Linux on ARM (arm64)** and **Windows on ARM (arm64)**: only x64 is built.
- **Windows 10 tested**: it has only been tested on Windows 11.
- **Intel GPUs, and shared memory on AMD APUs on Linux**: today there are no Intel GPU metrics, and the memory assistant treats the APU as an ordinary card.
- **Notarization on macOS**: removes the warning on the first launch and would let the app replace itself when updating. It needs a paid Apple account.

## Never

- **Telemetry**, not even optional. What we learn about use comes from issues.

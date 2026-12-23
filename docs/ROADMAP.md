# What's next

What was left out of 1.0 and why. 1.0 closed without new features: ideas that came up along the way land here instead of becoming code. A decision that is hard to reverse gets an ADR before it is implemented.

## Right after 1.0

- **Signed executable.** 1.0 ships unsigned: SmartScreen may warn, and Smart App Control, which decides by each file's reputation, may block the app (on the reference machine it opened; the Electron of `npm run desktop` is blocked). The chosen path is the [SignPath Foundation](https://signpath.org) (free for open source, applied for after the Apache-2.0 license); without an answer in about 4 weeks, an OV certificate. The signature must also cover the Electron DLLs that come unsigned (`ffmpeg.dll` and others). It ships in a later version, with a new ADR. With it, the in-app update (1.1.0, [ADR-0018](adr/0018-update-with-consent.md)) starts checking the signature (`publisherName`) and is no longer blocked by Smart App Control.

## After 2.0

2.0 brought Linux and macOS ([ADR-0019](adr/0019-platform-seam.md) to [ADR-0022](adr/0022-linux-and-macos-packages.md)). Left for later:

- **Linux on ARM (arm64)**: 2.0 only builds x64.
- **Intel GPUs, and shared memory on AMD APUs on Linux**: today there are no Intel GPU metrics, and the memory assistant treats the APU as an ordinary card.
- **Notarization on macOS**: removes the warning on the first launch and allows updating inside the app. It needs a paid Apple account.
- **Updates inside the app on Linux and macOS**: today it only announces the version and opens the release page.
- **Estimated speed on Macs**: it comes from public tables; it still has to be checked on a real machine.
- **Network access, with a token** ([ADR-0008](adr/0008-any-machine-server-optional.md)): off by default; when on, it requires a token and shows who is connected. Today the Daemon only answers on `127.0.0.1` and has no authentication ([ADR-0002](adr/0002-standalone-daemon-on-fixed-localhost-port.md)).
- **Start with the system** ([ADR-0007](adr/0007-desktop-packaging-and-tray.md)): an option in the tray menu, off by default, only in the installed app.
- **Windows on ARM (arm64)** and **Windows 10 tested**: only x64 is built, and it has only been tested on Windows 11.

## Vision

- **An engine of its own**: an inference engine made by the Reator (the Reator Engine), controlled by the dashboard as one more Runtime, through the same Ações and with the same guarantees: nothing starts or gets deleted without the user, and closing the app never switches a Runtime off.

# Desktop packages for Linux and macOS

Status: **in effect** from 2.0. Extends ADR-0007 (Windows, unchanged), ADR-0009 (fuses) and ADR-0018 (updates).

## Decided

- **Linux x64: AppImage and `.deb`.** The `.deb` is the one to recommend on Ubuntu: it registers the AppArmor permission Chromium's sandbox needs since 24.04.
- **Never without the sandbox.** electron-builder's AppImage launcher adds `--no-sandbox` by itself where the system restricts user namespaces. The Reator then says to use the `.deb` and closes, without starting the Daemon.
- **The AppImage's own variables** (`LD_LIBRARY_PATH`, its folders in `PATH`…) are taken out of the Daemon's environment, so no Runtime inherits a folder that vanishes with the app.
- **macOS: one `.dmg` per chip** (x64, arm64), signed ad-hoc (Apple Silicon runs nothing unsigned) and not notarized: the user allows the app once in System Settings.
- **Window.** macOS keeps the page as the title bar, buttons on the left. Linux uses the desktop's own title bar.
- **Closing.** macOS: the app stays in the menu bar and the Dock reopens it. Linux: it stays in the tray; on a desktop without one (asked over D-Bus) it minimizes, and the menu with "Sair" stays in sight. In every case the Daemon stops with the app only if the app started it, and Runtimes keep running.
- **Fuses** as in ADR-0009, except cookie encryption, off here: it opens the system's keyring, which can ask for a password, and the UI has no cookies.
- **Updates only tell** (changed by ADR-0024: from 2.1 the app downloads and checks the package). With the same consent as ADR-0018, the app asks GitHub for the newest release, and the button opens its page. A `.deb` needs the administrator, and macOS doesn't replace an unsigned app in place.
- **Uninstalling never deletes data** on Linux and macOS.

## Considered Options

- **`--no-sandbox` for the AppImage** (electron-builder's default): opens everywhere, without the protection between the page and the system.
- **One universal `.dmg`**: twice the download for everyone.

## Consequences

- An AppImage doesn't open on a stock Ubuntu 24.04; the message says what to install.
- Linux on ARM, notarization and updates inside the app stay in `docs/ROADMAP.md`.

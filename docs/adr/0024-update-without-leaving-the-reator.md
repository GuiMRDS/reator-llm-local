# Update without leaving the Reator: one click, on every way of running it

Status: **accepted**, delivered in three parts for 2.1.0, all in effect. Changes ADR-0018 ("a click per step", "Only the desktop") and ADR-0022 ("Updates only tell").

## Decided

The consent of ADR-0018 stays as it is: nothing is checked before the answer, and nothing is downloaded or installed without a click. What changes is how many clicks it takes and where the button is.

### Part 1: one click, and browser tabs of the desktop app

- **Atualizar agora** (Update now) is the main button of a new version: it downloads, checks the SHA-512, waits for what is running (ADR-0018, "Never in the middle of something") and opens the installer. **Só baixar** (Download only) keeps the two-step way. **Cancelar** during the download, or **Depois** while waiting, stops it.
- **A browser tab commands the app that started its Daemon.** `POST /api/updates` takes one command from a closed list, with no other field: the caller never picks a version, an address or a file. The Daemon passes it to the desktop app through Electron's private channel (`process.parentPort`), which exists only between the app and the Daemon it started; the app decides and does the work. The status comes back the same way and reaches the tabs over SSE (`updates`, `null` when nothing can update this Reator).
- **A desktop app that only adopted a running Daemon** updates itself from its own window; the tabs of that Daemon don't command it.
- **The tab comes back by itself**: it reloads when the Daemon answers with another version.
- **The portable exe stays as in ADR-0018**: it saves the new one to Downloads. Replacing a running `.exe` needs a helper program, unsigned, which Smart App Control may block.

### Part 2: running from source (`npm start`)

- **`npm start` runs a starter** (`apps/daemon/src/source/starter.ts`), which opens the Daemon and is its updater, over Node's IPC, with the same commands and status as the desktop app. The Daemon itself runs no git and no npm: its fixed set of Ações and executables stays as it was.
- **What it updates to**: the latest **published release**, never `main` in progress, with a fixed sequence of git and npm commands where only the version varies. The code always comes from the official repository's address, written in the starter. Only a clean `main` that points to it and has no commits of its own; a fork, a folder without git, local changes or another branch get the reason and what to do instead.
- **Prepared apart**: code, `npm ci` from the release's lockfile and build happen in `.git/reator-update`: same disk, so the swap is only renames, and out of sight of git, editors and tools. The panel works meanwhile, and a failure or **Cancelar** leaves nothing behind.
- **Swapped with a way back**: the Daemon saves and closes, `node_modules` and the builds change places, and git fast-forwards `main`. If a step fails, or the new version doesn't answer with its number in 60 s, everything goes back and the old version opens again. Files git doesn't know are never touched.
- **In the same terminal**: the new version's own starter takes over, so the next update already runs new code, and Ctrl+C keeps working.
- **A Daemon started by hand** (`node apps/daemon/dist/daemon.mjs`) opens a starter beside itself: it prepares and swaps, and the card asks the user to restart the Daemon. In development (`npm run dev:daemon`) there is no updater.
- **If the machine goes down in the middle of the swap**, `npm install` puts the folder right again.

### Part 3: Linux and macOS

The desktop app downloads the release's own file and checks it against the SHA-256 in the same release's `SHA256SUMS.txt`, as the portable exe does; there is no second update feed to publish. The card says, before the click, what the system will ask. A failure keeps the current version running and says where the checked file is.

- **AppImage**: replaces itself. The new file is downloaded next to the current one and renamed over it, so the file is always one whole version and keeps its name; the Reator closes and opens again.
- **`.deb`**: saved to Downloads and opened in the system's installer, which asks for the password; the Reator never does. The Reator stays open, asks `dpkg-query` whether the new version is in place, and then offers **Reiniciar** (Restart).
- **macOS**: the `.dmg` is saved to Downloads and opened, and the Reator closes, because macOS doesn't replace an open app. The user drags the new version to Applications and opens it. An Intel build running on Apple Silicon gets the Apple Silicon one.
- **In development**, on both, the button still only opens the release page.

### Never through agents

Neither the MCP nor the Gateway can check, download or install an update, at any level.

## Accepted risks

- **Any program of the user on this machine can send the command**, as with every other route of the Daemon (ADR-0002: no auth, localhost only). It can only bring forward an update to the release the app would offer anyway. Web pages can't: the Host and JSON guards apply.
- **From source, `npm ci` runs the dependencies' install scripts**, as a manual `npm install` does.
- The installer is still unsigned (ADR-0018).
- **The SHA-256 comes from the same release as the file**: it catches a broken or swapped download, not a release published by someone else. Signing is what would.
- **A `.deb` opened by the system depends on the desktop**: where no program opens `.deb` files, the card gives the `apt` command.

## Considered Options

- **The Daemon downloads and installs by itself, also under the desktop app**: two updaters for the same app, and the Daemon would have to close the app that owns it.
- **An HTTP route where the desktop app registers as updater**: any local program could register in its place.
- **electron-updater on Linux**: it needs a second feed in every release and deletes the old AppImage before the new one is in place; for the `.deb` it asks for the administrator password itself.
- **Updating the source checkout in place**: shorter, but a failed `npm ci` or build leaves no working version.

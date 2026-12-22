# Deleted models go to the system's own trash, on every system

Status: **in effect** from 2.0. Extends ADR-0016, which had only the Windows Recycle Bin; Windows behaves as before.

## Decided

- **A `Trash` behind `CommandRunner`** (`packages/core/src/trash/`): `recycle`, `recycled`, `unrecycle`, one implementation per system. The Providers, the Supervisor and the web don't know which one runs.
- **Linux: the freedesktop.org trash**, the one file managers show. A file on the home folder's disk goes to `$XDG_DATA_HOME/Trash`; on another disk, to that disk's `.Trash/<uid>` (only when `.Trash` is a real, sticky folder) or `.Trash-<uid>`. A disk that can't have a trash **refuses the delete**: the Reator doesn't copy 18 GB across disks, and doesn't delete for good.
- **macOS: `NSFileManager.trashItemAtURL`**, called through `osascript` with the path as an argument. macOS doesn't let an app list `~/.Trash` without Full Disk Access, which the Reator never asks for, so it notes where each file went in `trash.json` (data folder) and can bring back only what it put there.
- **When macOS refuses to let a file out**, the Reator says to use "Colocar de volta" in the Finder, and stops offering the restore for that file; a download from Hugging Face stays available.
- **Never over another file.** On Linux and macOS a plain rename replaces the target, so files move by `link` + `unlink`, which fails when the name is taken. Disks without hard links are checked first, then renamed.
- **All or nothing.** When a part of a split model can't go, the parts already moved come back.

## Why

- The user's promise is that a deleted model can be brought back with the system's own tools, also without the Reator.

## Considered Options

- **`gio trash`**: not installed everywhere, and it doesn't say where the file went.
- **Finder through AppleScript**: needs the user to allow the automation.
- **The macOS note in `removed.json`** (the first plan): the Supervisor and the Providers would have to carry a path that only macOS needs; a file of the seam's own keeps it out of them.

## Consequences

- On macOS, a model deleted in the Finder isn't offered for restore by the Reator; one deleted by it is.
- New data file on macOS: `trash.json`.

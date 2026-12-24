/** Windows: the Recycle Bin, through the Shell's own delete (ADR-0016). */
import { execFile } from "node:child_process";
import { listRecycled, restoreRecycled } from "../recycle-bin.ts";
import type { Trash } from "./trash.ts";
import { tr } from "@reator-llm-local/shared";

/** Sends each file in $env:REATOR_RECYCLE (JSON array) to the Recycle Bin; prints errors. */
const RECYCLER = String.raw`
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName Microsoft.VisualBasic
  $files = @(($env:REATOR_RECYCLE | ConvertFrom-Json) | ForEach-Object { $_ })
  foreach ($f in $files) {
    [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($f, 'OnlyErrorDialogs', 'SendToRecycleBin')
  }
  @{ ok = $true } | ConvertTo-Json -Compress
} catch {
  @{ error = $_.Exception.Message } | ConvertTo-Json -Compress
}`;
const RECYCLER_ENCODED = Buffer.from(RECYCLER, "utf16le").toString("base64");

export function createWindowsTrash(): Trash {
  return {
    async recycle(files) {
      const out = await new Promise<string>((resolve) => {
        execFile(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-EncodedCommand",
            RECYCLER_ENCODED,
          ],
          {
            windowsHide: true,
            timeout: 120_000,
            env: { ...process.env, REATOR_RECYCLE: JSON.stringify(files) },
          },
          (err, stdout) =>
            resolve(err ? JSON.stringify({ error: err.message }) : String(stdout).trim()),
        );
      });
      let parsed: { ok?: boolean; error?: string } = {};
      try {
        parsed = JSON.parse(out) as typeof parsed;
      } catch {
        parsed = { error: out || tr("a Lixeira não respondeu", "the Recycle Bin didn't answer") };
      }
      if (!parsed.ok)
        throw new Error(
          tr(
            `Não foi possível mover para a Lixeira: ${parsed.error}`,
            `Couldn't move to the Recycle Bin: ${parsed.error}`,
          ),
        );
    },
    recycled: (dirs) => listRecycled(dirs),
    unrecycle: (files) => restoreRecycled(files),
  };
}

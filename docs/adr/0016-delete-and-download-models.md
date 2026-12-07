# Deleting and downloading models again; Armazenamento and Removidos

Status: **in effect**.

## Decided

The user can **delete a model from the disk** and, for Ollama, **download it again**, from a new **Armazenamento** tab that also shows how much each model and each drive holds. Every model the Reator saw go away is kept in **Removidos** with the command that brings it back.

- **Two new Ações, `delete` and `pull`.** They go through the Supervisor like the others: they take the Runtime's lock, refuse while another Ação or a Teste de modelo runs, and become Histórico events ("apagado do disco", "baixado de novo") with the model's size. `pull` can be cancelled with the "Cancelar" Ação; `delete` cannot (it is quick and not undone halfway).
- **Only the user deletes or downloads.** The buttons on screen are the only way: the MCP control tools never get `delete` or `pull` (ADR-0012), and the Gateway never changes what is on the disk (ADR-0013).
- **Never a loaded model.** `delete` refuses a model that is in memory ("Descarregue antes de apagar"). The web asks for confirmation first, showing the space it frees and the command to download it again.
- **How each Runtime deletes:**
  - **Ollama** through its own API, `DELETE /api/delete` (what `ollama rm` does): Ollama knows which blobs other models still share. It needs Ollama running; while it is off, the button says to switch it on, and the Reator doesn't switch it on by itself. The space freed is estimated from the manifests: the blobs no other model uses.
  - **llama.cpp and LM Studio**: the `.gguf` file (every part of a split one) goes to the **Windows Recycle Bin**, never deleted for good, so the user can restore it. Only files the Provider listed from its own folders. This goes through a new `CommandRunner.recycle(files)`, the Windows seam (ADR-0008); other systems refuse until they have their own.
- **`pull` only for Ollama**, through `POST /api/pull` with its progress (bytes done / total) shown on the model while it runs. What was downloaded before a cancel stays with Ollama, which resumes it next time. Nothing else downloads models: the GGUF Runtimes get a command to copy.
- **Removidos** (`removed.json` in the data folder): one entry per model that went away, with Runtime, name, size, when, how (`reator` = by the button, `outside` = it vanished from a listing while the Runtime's other models stayed) and the command to get it back. "Esquecer" removes an entry; "Baixar de novo" (Ollama) runs `pull`; "Copiar comando" copies it. The file also keeps the last models seen with their commands, so a model deleted while the Daemon was off still has one. Never the model itself.
- **The command to get it back:**
  - Ollama: `ollama pull <name>`.
  - LM Studio: `lms get <publisher>/<repo>`, from the folders LM Studio downloads into.
  - llama.cpp: `hf download <owner>/<repo> <file> --local-dir "<folder>"`. A GGUF only says who quantized it (`general.repo_url`, e.g. `https://huggingface.co/unsloth`) and its base name (`Qwen3-8B`), so the Reator **guesses** `unsloth/Qwen3-8B-GGUF`, says it is a guess, and the user confirms or corrects the repository in the confirmation before deleting.
- **Armazenamento**: every drive that holds models (free, used by models, used by the rest, from `fs.statfs`) with a warning below 10 % or 20 GB free, the models of every Runtime from the largest down, each with "Apagar", and the Removidos list.

## Why

- **Disk is the scarce resource** on the reference machine (13 GB free on C:, where Ollama keeps its models), and models are the largest files the user has. Seeing them next to the free space is the step before deciding what to keep.
- **The Recycle Bin and the command** make deleting cheap to undo: a GGUF comes back from the bin, an Ollama model from `ollama pull`, and every model has its way back written down.
- **Ollama's own API** is the only safe way to delete there: blobs are shared between models, and removing files by hand would break the others.
- **Agents never delete** because it is the only Ação that loses data the user may not get back (a GGUF whose source is unknown).

## Considered Options

- **Deleting GGUFs for good**: frees the space at once, but a mistaken click loses a file that may have no known source. The Recycle Bin costs a second step to really free the space; the confirmation says so.
- **`ollama rm` through the CommandRunner**: the same result through a process; the API is already what the Provider talks to, answers errors in JSON and is testable with the fake server.
- **Downloading GGUFs from Hugging Face in the Reator**: needs the exact repository (often unknown), a download manager and authentication for gated models. The command keeps that with the tool made for it.
- **A setting for the disk warning**: 10 % or 20 GB is enough to start; a setting can come when someone needs another number.

## Consequences

- AGENTS.md: "Cancelling and unloading only touch processes and memory, never model files" gains "`delete` is the only Ação that touches model files, after the user confirms; never through agents".
- New `Action` kinds `delete` (with an optional `repo` for the llama.cpp command) and `pull`; `PendingAction` gains `progress`; new Histórico kinds `deleted` and `pulled`; `GET /api/storage`, `POST /api/removed/forget`.
- `CommandRunner` gains `recycle(files)`; the fake runner records it.

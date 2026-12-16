/**
 * Pure rules for the "Armazenamento" tab (ADR-0016): drives, models on the disk, Removidos and
 * the download in progress. No React.
 */
import type {
  Action,
  HostInfo,
  RemovedModel,
  Snapshot,
  StorageDrive,
  StorageModel,
} from "@reator-llm-local/shared";
import { fromTrash, theTrash, theTrashOfSystem, toTrash, UNKNOWN_HOST } from "./host.ts";
import { fmtNum, formatBytes } from "./present.ts";

/** "C:" from "C:\\"; "/" stays. */
export const driveName = (root: string) => root.replace(/[\\/]+$/, "") || root;

/** Shares of the drive's bar: models, everything else, free (0..1, summing to 1). */
export function driveShares(d: StorageDrive): { models: number; other: number; free: number } {
  if (d.totalBytes <= 0) return { models: 0, other: 0, free: 0 };
  const models = Math.min(1, d.modelsBytes / d.totalBytes);
  const free = Math.min(1 - models, d.freeBytes / d.totalBytes);
  return { models, other: Math.max(0, 1 - models - free), free };
}

/** "13 GB livres de 250 GB · modelos 24 GB". */
export function driveLine(d: StorageDrive): string {
  return `${formatBytes(d.freeBytes)} livres de ${formatBytes(d.totalBytes)} · modelos ${formatBytes(d.modelsBytes)}`;
}

/** The warning of a drive running out of space, or null. */
export function driveWarning(d: StorageDrive): string | null {
  if (!d.low) return null;
  const pct = d.totalBytes > 0 ? (d.freeBytes / d.totalBytes) * 100 : 0;
  return `Pouco espaço no disco ${driveName(d.root)} ${formatBytes(d.freeBytes)} livres (${fmtNum(pct, 0)}%).`;
}

export const runtimeName = (snapshot: Snapshot | null, id: string) =>
  snapshot?.runtimes.find((r) => r.id === id)?.displayName ?? id;

/** GGUFs go to the system's trash; Ollama deletes for good, through its own API. */
export const goesToRecycleBin = (runtimeId: string) => runtimeId !== "ollama";

/** The confirm button of "Apagar": "Mover para a Lixeira" or "Apagar do disco". */
export const deleteLabel = (runtimeId: string, host: HostInfo = UNKNOWN_HOST) =>
  goesToRecycleBin(runtimeId) ? `Mover ${toTrash(host)}` : "Apagar do disco";

/** What the confirmation says will happen. */
export function deleteSummary(
  m: StorageModel,
  runtime: string,
  host: HostInfo = UNKNOWN_HOST,
): string {
  const size = formatBytes(m.freedBytes ?? m.sizeBytes);
  return goesToRecycleBin(m.runtimeId)
    ? `O arquivo vai para ${theTrashOfSystem(host)} (${size}). O espaço só volta quando você esvaziar ${theTrash(host)}.`
    : `O ${runtime} apaga o modelo e libera cerca de ${size}. Para tê-lo de volta, baixe de novo.`;
}

/** The download-again command with the repository the user typed (GGUFs), or as it is. */
export function commandWithRepo(m: StorageModel, repo: string): string | null {
  const cmd = m.reinstall.command;
  const old = m.reinstall.repo;
  if (!cmd || !old || !repo.trim()) return cmd;
  return cmd.replace(old, repo.trim());
}

export const REPO_PATTERN = /^[\w.-]+\/[\w.-]+$/;

/** "Apagado pelo Reator" / "Sumiu fora do Reator". */
export const removedHow = (e: RemovedModel) =>
  e.how === "reator" ? "Apagado pelo Reator" : "Sumiu fora do Reator";

/** "07/12 às 18:43". */
export function when(iso: string): string {
  const d = new Date(iso);
  const date = d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
  const time = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  return `${date} às ${time}`;
}

/** The download running on a Runtime now, with how far it went. */
export interface PullNow {
  runtimeId: string;
  modelId: string;
  /** 0..1 of the layer in progress, null while Ollama reads the manifest. */
  fraction: number | null;
  /** "Baixando · 42% (2,1 GB de 5,0 GB)". */
  text: string;
}

export function pullsNow(snapshot: Snapshot | null): PullNow[] {
  return (snapshot?.runtimes ?? []).flatMap((r) => {
    const p = r.pendingAction;
    if ((p?.kind !== "pull" && p?.kind !== "recover") || !p.modelId) return [];
    const g = p.progress;
    const fraction = g && g.total > 0 ? Math.min(1, g.completed / g.total) : null;
    const text =
      fraction === null
        ? p.kind === "recover"
          ? "Recuperando…"
          : "Preparando o download…"
        : `Baixando · ${fmtNum(fraction * 100, 0)}% (${formatBytes(g!.completed)} de ${formatBytes(g!.total)})`;
    return [{ runtimeId: r.id, modelId: p.modelId, fraction, text }];
  });
}

/** What "Recuperar" offers for one removed model now (ADR-0016). */
export interface RecoverOption {
  /** The button's text; null when only the command can bring it back. */
  label: string | null;
  ok: boolean;
  /** Why the button is off, or what to do instead. */
  hint: string | null;
  /** What the button sends. */
  action: Action | null;
}

export function recoverOption(
  e: RemovedModel,
  snapshot: Snapshot | null,
  host: HostInfo = UNKNOWN_HOST,
): RecoverOption {
  const r = snapshot?.runtimes.find((x) => x.id === e.runtimeId);
  const action: Action = {
    kind: "recover",
    runtimeId: e.runtimeId,
    modelId: e.modelId,
    ...(e.recovery === "download" && e.reinstall.repo ? { repo: e.reinstall.repo } : {}),
  };
  const busy = r?.pendingAction ? "Aguarde a operação em andamento." : null;
  switch (e.recovery) {
    case "recycle":
      return { label: `Restaurar ${fromTrash(host)}`, ok: !busy, hint: busy, action };
    case "download":
      return {
        label: `Baixar do Hugging Face${e.sizeBytes === null ? "" : ` (${formatBytes(e.sizeBytes)})`}`,
        ok: !busy,
        hint: busy,
        action,
      };
    case "pull": {
      const off = !r || r.state !== "running";
      return {
        label: "Baixar de novo",
        ok: !off && !busy,
        hint: off ? `Ligue o ${r?.displayName ?? e.runtimeId} para baixar.` : busy,
        action,
      };
    }
    default:
      return {
        label: null,
        ok: false,
        hint: `Fora ${fromTrash(host)} e sem repositório: copie o comando para baixar de novo.`,
        action: null,
      };
  }
}

/** The Removidos entry of a model deleted in the Histórico, while it can still come back. */
export const removedEntry = (
  removed: RemovedModel[] | undefined,
  runtimeId: string | null,
  modelId: string | undefined,
) => removed?.find((e) => e.runtimeId === runtimeId && e.modelId === modelId) ?? null;

/** Total the models take, and how many there are. */
export function modelsTotal(models: StorageModel[]): { count: number; bytes: number } {
  return { count: models.length, bytes: models.reduce((s, m) => s + (m.sizeBytes ?? 0), 0) };
}

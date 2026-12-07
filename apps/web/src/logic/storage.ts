/**
 * Pure rules for the "Armazenamento" tab (ADR-0016): drives, models on the disk, Removidos and
 * the download in progress. No React.
 */
import type {
  RemovedModel,
  Snapshot,
  StorageDrive,
  StorageModel,
  StorageView,
} from "@reator-llm-local/shared";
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

/** GGUFs go to the Recycle Bin; Ollama deletes for good, through its own API. */
export const goesToRecycleBin = (runtimeId: string) => runtimeId !== "ollama";

/** What the confirmation says will happen. */
export function deleteSummary(m: StorageModel, runtime: string): string {
  const size = formatBytes(m.freedBytes ?? m.sizeBytes);
  return goesToRecycleBin(m.runtimeId)
    ? `O arquivo vai para a Lixeira do Windows (${size}). O espaço só volta quando você esvaziar a Lixeira.`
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
    if (p?.kind !== "pull" || !p.modelId) return [];
    const g = p.progress;
    const fraction = g && g.total > 0 ? Math.min(1, g.completed / g.total) : null;
    const text =
      fraction === null
        ? "Preparando o download…"
        : `Baixando · ${fmtNum(fraction * 100, 0)}% (${formatBytes(g!.completed)} de ${formatBytes(g!.total)})`;
    return [{ runtimeId: r.id, modelId: p.modelId, fraction, text }];
  });
}

/** Whether "Baixar de novo" works for this entry now, and why not. */
export function pullHint(
  e: RemovedModel,
  view: StorageView,
  snapshot: Snapshot | null,
): { ok: boolean; hint: string | null } {
  if (!view.pullable.includes(e.runtimeId)) {
    return { ok: false, hint: "Baixe pelo comando: o Reator só baixa modelos do Ollama." };
  }
  const r = snapshot?.runtimes.find((x) => x.id === e.runtimeId);
  if (!r || r.state !== "running") {
    return { ok: false, hint: `Ligue o ${r?.displayName ?? e.runtimeId} para baixar.` };
  }
  if (r.pendingAction) return { ok: false, hint: "Aguarde a operação em andamento." };
  return { ok: true, hint: null };
}

/** Total the models take, and how many there are. */
export function modelsTotal(models: StorageModel[]): { count: number; bytes: number } {
  return { count: models.length, bytes: models.reduce((s, m) => s + (m.sizeBytes ?? 0), 0) };
}

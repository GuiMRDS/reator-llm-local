import { useState } from "react";
import {
  tr,
  type Action,
  type HostInfo,
  type Snapshot,
  type StorageModel,
  type StorageView as Storage,
} from "@reator-llm-local/shared";
import {
  REPO_PATTERN,
  commandWithRepo,
  deleteLabel,
  deleteSummary,
  driveLine,
  driveName,
  driveShares,
  driveWarning,
  modelsTotal,
  pullsNow,
  removedHow,
  runtimeName,
  when,
} from "../logic/storage.ts";
import { fromTrash, UNKNOWN_HOST } from "../logic/host.ts";
import { formatBytes } from "../logic/present.ts";
import { CopyField } from "./CopyField.tsx";
import { Dialog } from "./Dialog.tsx";
import { Icon } from "./Icon.tsx";
import { RecoverButton } from "./RecoverButton.tsx";

export interface StorageViewProps {
  storage: Storage | null;
  snapshot: Snapshot | null;
  onAction: (action: Action) => void;
  onRefresh: () => void;
  onForget: (id: number) => void;
  /** The system's words (ADR-0019): what its trash is called. */
  host?: HostInfo;
}

/** "Apagar do disco": what it frees, where it goes, and the way back (ADR-0016). */
function DeleteDialog({
  model,
  runtime,
  host,
  onConfirm,
  onClose,
}: {
  model: StorageModel;
  runtime: string;
  host: HostInfo;
  onConfirm: (repo: string | null) => void;
  onClose: () => void;
}) {
  const [repo, setRepo] = useState(model.reinstall.repo ?? "");
  const hasRepo = model.reinstall.repo !== null;
  const repoOk = !hasRepo || REPO_PATTERN.test(repo.trim());
  const command = hasRepo ? commandWithRepo(model, repo) : model.reinstall.command;
  return (
    <Dialog
      title={tr("Apagar do disco", "Delete from disk")}
      label={model.modelId}
      onClose={onClose}
    >
      <div className="sto-dlg">
        <p>{deleteSummary(model, runtime, host)}</p>
        {hasRepo && (
          <label className="cfg-field">
            <span className="label">
              {tr("Repositório no Hugging Face", "Repository on Hugging Face")}
            </span>
            <input
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              spellCheck={false}
              aria-invalid={!repoOk}
            />
            <span className="sto-dim">
              {model.reinstall.guessed
                ? tr(
                    "Palpite a partir do arquivo: confira antes de apagar.",
                    "A guess from the file: check it before deleting.",
                  )
                : tr("Lido do arquivo.", "Read from the file.")}{" "}
              {tr(
                "Fica guardado em Removidos com o comando abaixo.",
                "It is kept in Removed with the command below.",
              )}
            </span>
          </label>
        )}
        {command ? (
          <CopyField label={tr("Para baixar de novo", "To download it again")} value={command} />
        ) : (
          <p className="sto-dim">
            {tr(
              "Não há como saber de onde este arquivo veio: anote a origem antes de apagar.",
              "There is no way to know where this file came from: note its source before deleting.",
            )}
          </p>
        )}
        <div className="sto-dlg-actions">
          <button className="btn sm" onClick={onClose}>
            {tr("Cancelar", "Cancel")}
          </button>
          <button
            className="btn sm danger"
            disabled={!repoOk}
            onClick={() => onConfirm(hasRepo ? repo.trim() : null)}
          >
            <Icon name="x" size={14} />
            {deleteLabel(model.runtimeId, host)}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

/**
 * "Armazenamento" (ADR-0016): each drive that holds models, the models from the largest down
 * with "Apagar", and Removidos with the command that brings each one back.
 */
export function StorageView({
  storage,
  snapshot,
  onAction,
  onRefresh,
  onForget,
  host = UNKNOWN_HOST,
}: StorageViewProps) {
  const [deleting, setDeleting] = useState<StorageModel | null>(null);
  const pulls = pullsNow(snapshot);
  const total = modelsTotal(storage?.models ?? []);

  return (
    <section className="sto">
      <header className="view-head">
        <div>
          <span className="label">
            {total.count} {tr("modelo", "model")}
            {total.count === 1 ? "" : "s"} · {formatBytes(total.bytes)} {tr("no disco", "on disk")}
          </span>
          <h2>{tr("Armazenamento", "Storage")}</h2>
        </div>
        <button className="btn sm" onClick={onRefresh}>
          {tr("Atualizar", "Refresh")}
        </button>
      </header>

      {!storage ? (
        <p className="empty">{tr("Lendo os discos…", "Reading the disks…")}</p>
      ) : (
        <>
          <div className="sto-drives">
            {storage.drives.map((d) => {
              const s = driveShares(d);
              const warn = driveWarning(d);
              return (
                <div key={d.root} className="sto-drive" data-low={d.low || undefined}>
                  <div className="sto-drive-head">
                    <b>{driveName(d.root)}</b>
                    <span>{driveLine(d)}</span>
                  </div>
                  <div
                    className="sto-bar"
                    role="img"
                    aria-label={`${driveName(d.root)}: ${driveLine(d)}`}
                  >
                    <span className="m" style={{ width: `${s.models * 100}%` }} />
                    <span className="o" style={{ width: `${s.other * 100}%` }} />
                  </div>
                  <div className="sto-legend">
                    <span>
                      <i className="m" /> {tr("Modelos", "Models")}
                    </span>
                    <span>
                      <i className="o" /> {tr("Outros arquivos", "Other files")}
                    </span>
                    <span>
                      <i className="f" /> {tr("Livre", "Free")}
                    </span>
                  </div>
                  {warn && (
                    <p className="sto-warn" role="status">
                      <Icon name="alert" size={14} /> {warn}
                    </p>
                  )}
                </div>
              );
            })}
          </div>

          {pulls.map((p) => (
            <div key={`${p.runtimeId}/${p.modelId}`} className="sto-pull" role="status">
              <div>
                <b>{p.modelId}</b>
                <span>{p.text}</span>
              </div>
              <div className="sto-bar">
                <span className="m" style={{ width: `${(p.fraction ?? 0) * 100}%` }} />
              </div>
              <button
                className="btn sm"
                onClick={() => onAction({ kind: "cancel", runtimeId: p.runtimeId })}
              >
                {tr("Cancelar", "Cancel")}
              </button>
            </div>
          ))}

          <div className="sto-cols">
            <div className="table sto-models">
              <div className="hist-bar">
                <span className="label">{tr("Modelos no disco", "Models on disk")}</span>
                <p>
                  {tr(
                    "Do maior para o menor. Descarregue um modelo antes de apagar.",
                    "Largest first. Unload a model before deleting it.",
                  )}
                </p>
              </div>
              <div className="tbody">
                {storage.models.length === 0 ? (
                  <div className="empty">
                    {tr(
                      "Nenhum modelo encontrado nos Runtimes.",
                      "No models found in the Runtimes.",
                    )}
                  </div>
                ) : (
                  <ul className="sto-list" aria-label={tr("Modelos no disco", "Models on disk")}>
                    {storage.models.map((m) => (
                      <li key={`${m.runtimeId}/${m.modelId}`}>
                        <div className="sto-name">
                          <b title={m.modelId}>{m.modelId}</b>
                          <span>
                            {runtimeName(snapshot, m.runtimeId)}
                            {m.drive && ` · ${driveName(m.drive)}`}
                            {m.blocked && ` · ${m.blocked}`}
                          </span>
                        </div>
                        <span className="sto-size">
                          {formatBytes(m.sizeBytes)}
                          {m.freedBytes !== null &&
                            m.sizeBytes !== null &&
                            m.freedBytes < m.sizeBytes * 0.95 && (
                              <small>
                                {tr("libera", "frees")} {formatBytes(m.freedBytes)}
                              </small>
                            )}
                        </span>
                        <button
                          className="btn sm"
                          disabled={m.blocked !== null}
                          title={m.blocked ?? undefined}
                          aria-label={tr(`Apagar ${m.modelId}`, `Delete ${m.modelId}`)}
                          onClick={() => setDeleting(m)}
                        >
                          {tr("Apagar", "Delete")}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            <div className="table sto-removed">
              <div className="hist-bar">
                <span className="label">{tr("Removidos", "Removed")}</span>
                <p>
                  {tr(
                    "Modelos que saíram do disco: recupere",
                    "Models that left the disk: recover them",
                  )}{" "}
                  {fromTrash(host)}
                  {tr(
                    ", baixe de novo ou copie o comando.",
                    ", download them again or copy the command.",
                  )}
                </p>
              </div>
              <div className="tbody">
                {storage.removed.length === 0 ? (
                  <div className="empty">
                    {tr(
                      "Nada removido ainda. O que você apagar aqui, ou sumir dos Runtimes, aparece nesta lista.",
                      "Nothing removed yet. What you delete here, or disappears from the Runtimes, shows up in this list.",
                    )}
                  </div>
                ) : (
                  <ul className="sto-list sto-gone" aria-label={tr("Removidos", "Removed")}>
                    {storage.removed.map((e) => {
                      return (
                        <li key={e.id}>
                          <div className="sto-name">
                            <b title={e.modelId}>{e.modelId}</b>
                            <span>
                              {runtimeName(snapshot, e.runtimeId)} · {removedHow(e)} ·{" "}
                              {when(e.removedAt)}
                              {e.sizeBytes !== null && ` · ${formatBytes(e.sizeBytes)}`}
                            </span>
                          </div>
                          {e.reinstall.command ? (
                            <CopyField
                              label={tr("Comando", "Command")}
                              value={e.reinstall.command}
                            />
                          ) : (
                            <p className="sto-dim">
                              {tr(
                                "Sem comando conhecido para baixar de novo.",
                                "No known command to download it again.",
                              )}
                            </p>
                          )}
                          <div className="sto-gone-actions">
                            <RecoverButton
                              entry={e}
                              snapshot={snapshot}
                              host={host}
                              onAction={onAction}
                            />
                            <button
                              className="btn sm"
                              aria-label={tr(`Esquecer ${e.modelId}`, `Forget ${e.modelId}`)}
                              onClick={() => onForget(e.id)}
                            >
                              {tr("Esquecer", "Forget")}
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          </div>
        </>
      )}

      {deleting && (
        <DeleteDialog
          model={deleting}
          runtime={runtimeName(snapshot, deleting.runtimeId)}
          host={host}
          onClose={() => setDeleting(null)}
          onConfirm={(repo) => {
            onAction({
              kind: "delete",
              runtimeId: deleting.runtimeId,
              modelId: deleting.modelId,
              ...(repo ? { repo } : {}),
            });
            setDeleting(null);
          }}
        />
      )}
    </section>
  );
}

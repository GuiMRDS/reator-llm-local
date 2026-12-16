import { useState } from "react";
import type {
  Action,
  HostInfo,
  Snapshot,
  StorageModel,
  StorageView as Storage,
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
  /** The system's words (ADR-0018): what its trash is called. */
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
    <Dialog title="Apagar do disco" label={model.modelId} onClose={onClose}>
      <div className="sto-dlg">
        <p>{deleteSummary(model, runtime, host)}</p>
        {hasRepo && (
          <label className="cfg-field">
            <span className="label">Repositório no Hugging Face</span>
            <input
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              spellCheck={false}
              aria-invalid={!repoOk}
            />
            <span className="sto-dim">
              {model.reinstall.guessed
                ? "Palpite a partir do arquivo: confira antes de apagar."
                : "Lido do arquivo."}{" "}
              Fica guardado em Removidos com o comando abaixo.
            </span>
          </label>
        )}
        {command ? (
          <CopyField label="Para baixar de novo" value={command} />
        ) : (
          <p className="sto-dim">
            Não há como saber de onde este arquivo veio: anote a origem antes de apagar.
          </p>
        )}
        <div className="sto-dlg-actions">
          <button className="btn sm" onClick={onClose}>
            Cancelar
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
            {total.count} modelo{total.count === 1 ? "" : "s"} · {formatBytes(total.bytes)} no disco
          </span>
          <h2>Armazenamento</h2>
        </div>
        <button className="btn sm" onClick={onRefresh}>
          Atualizar
        </button>
      </header>

      {!storage ? (
        <p className="empty">Lendo os discos…</p>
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
                      <i className="m" /> Modelos
                    </span>
                    <span>
                      <i className="o" /> Outros arquivos
                    </span>
                    <span>
                      <i className="f" /> Livre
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
                Cancelar
              </button>
            </div>
          ))}

          <div className="sto-cols">
            <div className="table sto-models">
              <div className="hist-bar">
                <span className="label">Modelos no disco</span>
                <p>Do maior para o menor. Descarregue um modelo antes de apagar.</p>
              </div>
              <div className="tbody">
                {storage.models.length === 0 ? (
                  <div className="empty">Nenhum modelo encontrado nos Runtimes.</div>
                ) : (
                  <ul className="sto-list" aria-label="Modelos no disco">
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
                              <small>libera {formatBytes(m.freedBytes)}</small>
                            )}
                        </span>
                        <button
                          className="btn sm"
                          disabled={m.blocked !== null}
                          title={m.blocked ?? undefined}
                          aria-label={`Apagar ${m.modelId}`}
                          onClick={() => setDeleting(m)}
                        >
                          Apagar
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            <div className="table sto-removed">
              <div className="hist-bar">
                <span className="label">Removidos</span>
                <p>
                  Modelos que saíram do disco: recupere {fromTrash(host)}, baixe de novo ou copie o
                  comando.
                </p>
              </div>
              <div className="tbody">
                {storage.removed.length === 0 ? (
                  <div className="empty">
                    Nada removido ainda. O que você apagar aqui, ou sumir dos Runtimes, aparece
                    nesta lista.
                  </div>
                ) : (
                  <ul className="sto-list sto-gone" aria-label="Removidos">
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
                            <CopyField label="Comando" value={e.reinstall.command} />
                          ) : (
                            <p className="sto-dim">Sem comando conhecido para baixar de novo.</p>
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
                              aria-label={`Esquecer ${e.modelId}`}
                              onClick={() => onForget(e.id)}
                            >
                              Esquecer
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

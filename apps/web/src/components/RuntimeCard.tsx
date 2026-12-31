import { tr, type Action, type RuntimeView } from "@reator-llm-local/shared";
import { OFFICIAL_SITES } from "../logic/first-step.ts";
import {
  formatBytes,
  gaugeFraction,
  loadedBytes,
  runtimeControls,
  stateLabel,
} from "../logic/present.ts";
import { serviceNote } from "../logic/service.ts";
import { Gauge } from "./Gauge.tsx";
import { Icon } from "./Icon.tsx";

export interface RuntimeCardProps {
  runtime: RuntimeView;
  totalRamBytes: number;
  index: number;
  /** Doing something now (logic/working.ts): only then the halo and the beams move. */
  working?: boolean;
  onAction: (action: Action) => void;
  /** llama.cpp: opens its settings (executable, model folders). */
  onConfigure?: () => void;
}

/** A Runtime as a Reator core: ring, halo and edge beams light up while it runs, and move while it works. */
export function RuntimeCard({
  runtime: r,
  totalRamBytes,
  index,
  working = false,
  onAction,
  onConfigure,
}: RuntimeCardProps) {
  const c = runtimeControls(r);
  const service = serviceNote(r.service);
  const used = loadedBytes(r);
  const inMemory = r.models.filter((m) => m.loaded).length;
  return (
    <article
      className="core enter"
      data-s={r.state}
      data-working={working || undefined}
      style={{ animationDelay: `${200 + index * 120}ms` }}
      aria-label={r.displayName}
    >
      <span className="beam h" />
      <span className="beam v" />
      <div className="core-head">
        <div>
          <div className="core-name">{r.displayName}</div>
          <div className="core-path">
            {r.installPath ?? tr("não encontrado nesta máquina", "not found on this machine")}
          </div>
        </div>
        <span className="badge" data-s={r.state} data-testid={`state-${r.id}`}>
          {stateLabel[r.state]}
        </span>
      </div>

      <Gauge fraction={gaugeFraction(r, totalRamBytes)}>
        {r.state === "not_installed" ? (
          <>
            <Icon name="box" size={26} />
            <span style={{ display: "block", marginTop: 6 }}>{tr("ausente", "absent")}</span>
          </>
        ) : (
          <>
            <b>{used ? formatBytes(used) : "0 GB"}</b>
            <span>
              {inMemory} {tr("na memória", "in memory")}
            </span>
          </>
        )}
      </Gauge>

      {r.error && <div className="core-err">{r.error}</div>}
      {service && (
        <div className="core-service" id={`service-${r.id}`}>
          {service.text} <code>{service.command}</code>
        </div>
      )}

      <div className="core-foot">
        {onConfigure && (
          <button
            className={`btn ${r.processPerModel && r.state === "not_installed" ? "primary" : ""}`}
            onClick={onConfigure}
            aria-label={tr(`Configurar ${r.displayName}`, `Configure ${r.displayName}`)}
          >
            <Icon name="terminal" size={15} />
            {tr("Configurar", "Configure")}
          </button>
        )}
        {r.state === "not_installed" ? (
          <span className="core-meta">
            {r.processPerModel
              ? tr("Aponte o llama-server ou instale-o.", "Point to llama-server or install it.")
              : tr("Instale para controlar daqui.", "Install it to control it from here.")}{" "}
            {OFFICIAL_SITES[r.id] && (
              <a
                href={OFFICIAL_SITES[r.id]}
                target="_blank"
                rel="noreferrer"
                aria-label={tr(`Site do ${r.displayName}`, `${r.displayName} website`)}
              >
                {tr("Site oficial", "Official website")}
              </a>
            )}
          </span>
        ) : (
          <>
            {!r.processPerModel && (
              <button
                className="btn primary"
                disabled={!c.canStart}
                onClick={() => onAction({ kind: "start", runtimeId: r.id })}
              >
                <Icon name="power" size={15} />
                {r.state === "starting" ? tr("Ligando…", "Starting…") : tr("Ligar", "Start")}
              </button>
            )}
            {c.canCancel ? (
              <button
                className="btn danger"
                onClick={() => onAction({ kind: "cancel", runtimeId: r.id })}
                title={tr(
                  "Interrompe a inicialização. Seus modelos não são afetados.",
                  "Stops the start. Your models aren't affected.",
                )}
              >
                <Icon name="x" size={14} />
                {tr("Cancelar", "Cancel")}
              </button>
            ) : (
              <button
                className="btn"
                disabled={!c.canStop}
                aria-describedby={service ? `service-${r.id}` : undefined}
                onClick={() => onAction({ kind: "stop", runtimeId: r.id })}
                title={
                  r.processPerModel
                    ? tr(
                        "Descarrega todos os modelos deste Runtime. Os arquivos não são afetados.",
                        "Unloads every model of this Runtime. The files aren't affected.",
                      )
                    : undefined
                }
              >
                {r.state === "stopping" ? tr("Desligando…", "Stopping…") : tr("Desligar", "Stop")}
              </button>
            )}
            <span className="spacer" />
            <span className="core-meta">
              {r.models.length} {tr("modelo", "model")}
              {r.models.length === 1 ? "" : "s"}
            </span>
          </>
        )}
      </div>
    </article>
  );
}

import type { Action, RuntimeView } from "@reator-llm-local/shared";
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
  onAction: (action: Action) => void;
  /** llama.cpp: opens its settings (executable, model folders). */
  onConfigure?: () => void;
}

/** A Runtime as a Reator core: ring, halo and edge beams light up while it runs. */
export function RuntimeCard({
  runtime: r,
  totalRamBytes,
  index,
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
      style={{ animationDelay: `${200 + index * 120}ms` }}
      aria-label={r.displayName}
    >
      <span className="beam h" />
      <span className="beam v" />
      <div className="core-head">
        <div>
          <div className="core-name">{r.displayName}</div>
          <div className="core-path">{r.installPath ?? "não encontrado nesta máquina"}</div>
        </div>
        <span className="badge" data-s={r.state} data-testid={`state-${r.id}`}>
          {stateLabel[r.state]}
        </span>
      </div>

      <Gauge fraction={gaugeFraction(r, totalRamBytes)}>
        {r.state === "not_installed" ? (
          <>
            <Icon name="box" size={26} />
            <span style={{ display: "block", marginTop: 6 }}>ausente</span>
          </>
        ) : (
          <>
            <b>{used ? formatBytes(used) : "0 GB"}</b>
            <span>{inMemory} na memória</span>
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
            aria-label={`Configurar ${r.displayName}`}
          >
            <Icon name="terminal" size={15} />
            Configurar
          </button>
        )}
        {r.state === "not_installed" ? (
          <span className="core-meta">
            {r.processPerModel
              ? "Aponte o llama-server ou instale-o."
              : "Instale para controlar daqui."}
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
                {r.state === "starting" ? "Ligando…" : "Ligar"}
              </button>
            )}
            {c.canCancel ? (
              <button
                className="btn danger"
                onClick={() => onAction({ kind: "cancel", runtimeId: r.id })}
                title="Interrompe a inicialização. Seus modelos não são afetados."
              >
                <Icon name="x" size={14} />
                Cancelar
              </button>
            ) : (
              <button
                className="btn"
                disabled={!c.canStop}
                aria-describedby={service ? `service-${r.id}` : undefined}
                onClick={() => onAction({ kind: "stop", runtimeId: r.id })}
                title={
                  r.processPerModel
                    ? "Descarrega todos os modelos deste Runtime. Os arquivos não são afetados."
                    : undefined
                }
              >
                {r.state === "stopping" ? "Desligando…" : "Desligar"}
              </button>
            )}
            <span className="spacer" />
            <span className="core-meta">
              {r.models.length} modelo{r.models.length === 1 ? "" : "s"}
            </span>
          </>
        )}
      </div>
    </article>
  );
}

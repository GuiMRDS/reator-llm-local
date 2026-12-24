import { Fragment, useEffect, useId, useState } from "react";
import { CopyField } from "./CopyField.tsx";
import { tr, type LocalServer } from "@reator-llm-local/shared";
import type { ModelTest } from "../hooks/useModelTest.ts";
import { endpointsOf, isLocalAddress, sortServers, sourceLabel } from "../logic/servers.ts";
import { Icon } from "./Icon.tsx";
import { ModelTestCard } from "./ModelTestCard.tsx";

export interface ServersViewProps {
  servers: LocalServer[];
  onRefresh: () => void;
  /** Resolves to an error message, or null when the address was added. */
  onAdd: (url: string) => Promise<string | null>;
  onRemove: (url: string) => void;
  /** The open Teste de modelo card ("Testar conexão"). */
  modelTest?: ModelTest;
}

/** Which of the server's models to test: the card opens once one is picked. */
function ModelPicker({
  server,
  value,
  onPick,
}: {
  server: LocalServer;
  value: string;
  onPick: (modelId: string) => void;
}) {
  const id = useId();
  return (
    <div className="mtest-pick">
      <label htmlFor={id} className="label">
        {tr("Modelo para testar", "Model to test")}
      </label>
      <select id={id} value={value} onChange={(e) => onPick(e.target.value)}>
        {!value && (
          <option value="">
            {tr("Escolha um dos", "Choose one of the")} {server.models.length}{" "}
            {tr("modelos", "models")}
          </option>
        )}
        {server.models.map((m) => (
          <option key={m} value={m}>
            {m}
          </option>
        ))}
      </select>
    </div>
  );
}

/**
 * "Servidores": every local AI server that answers — here or on another machine the user
 * added — with the addresses to paste into other apps. Read-only: nothing is started here.
 */
export function ServersView({ servers, onRefresh, onAdd, onRemove, modelTest }: ServersViewProps) {
  const [address, setAddress] = useState("");
  /** Server whose "Testar conexão" is open (before a model is picked). */
  const [picking, setPicking] = useState<string | null>(null);
  const testing = modelTest?.target?.kind === "server" ? modelTest.target : null;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Fresh check when the tab opens (the Daemon also checks every 15 s).
  useEffect(() => onRefresh(), [onRefresh]);

  const list = sortServers(servers);
  const online = list.filter((s) => s.online).length;

  return (
    <section className="srv">
      <header className="view-head">
        <div>
          <span className="label">
            {online}{" "}
            {tr(
              "respondendo · endereços para conectar seus apps",
              "answering · addresses to connect your apps",
            )}
          </span>
          <h2>{tr("Servidores", "Servers")}</h2>
        </div>
        <form
          className="srv-add"
          onSubmit={(e) => {
            e.preventDefault();
            if (!address.trim()) return;
            setBusy(true);
            void onAdd(address).then((err) => {
              setBusy(false);
              setError(err);
              if (!err) setAddress("");
            });
          }}
        >
          <input
            value={address}
            onChange={(e) => {
              setAddress(e.target.value);
              setError(null);
            }}
            placeholder="http://192.168.0.50:11434"
            aria-label={tr("Endereço de um servidor de IA", "Address of an AI server")}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "srv-add-error" : undefined}
          />
          <button className="btn sm primary" disabled={busy || !address.trim()}>
            {tr("Adicionar", "Add")}
          </button>
          <button type="button" className="btn sm" onClick={onRefresh}>
            {tr("Verificar agora", "Check now")}
          </button>
          {error && (
            <span className="srv-error" id="srv-add-error" role="alert">
              {error}
            </span>
          )}
        </form>
      </header>

      <div className="table srv-list">
        <div className="tbody">
          {list.length === 0 ? (
            <div className="empty">
              {tr(
                "Nenhum servidor de IA respondendo. Ligue um no Controle ou adicione um endereço.",
                "No AI server is answering. Start one in Control or add an address.",
              )}
            </div>
          ) : (
            list.map((s) => {
              const open = picking === s.url || testing?.url === s.url;
              const canTest = s.online && s.models.length > 0;
              const mayLoad = !s.apis.includes("ollama") && !s.runtimeId;
              const pick = (modelId: string) => {
                if (!modelId || !modelTest) return;
                setPicking(null);
                modelTest.toggle({
                  kind: "server",
                  url: s.url,
                  serverName: s.name,
                  modelId,
                  mayLoad,
                });
              };
              const closeTest = () => {
                setPicking(null);
                modelTest?.close();
              };
              const cardId = `srv-test-${s.url.replace(/[^\w-]/g, "-")}`;
              return (
                <Fragment key={s.url}>
                  <article
                    key={s.url}
                    className="srv-row"
                    data-online={s.online || undefined}
                    aria-label={s.name}
                  >
                    <div className="srv-id">
                      <div className="srv-name">
                        <i aria-hidden="true" />
                        <b>{s.name}</b>
                        <span className="srv-state">
                          {s.online
                            ? tr("respondendo", "answering")
                            : tr("sem resposta", "no answer")}
                        </span>
                      </div>
                      <div className="m-rt">
                        {sourceLabel(s)}
                        {!isLocalAddress(s.url) && tr(" · outra máquina", " · another machine")}
                        {s.version && ` · v${s.version}`}
                      </div>
                    </div>

                    <div className="srv-endpoints">
                      {s.online ? (
                        endpointsOf(s).map((e) => <CopyField key={e.label} {...e} />)
                      ) : (
                        <CopyField label={tr("Endereço", "Address")} value={s.url} />
                      )}
                    </div>

                    <div className="srv-models">
                      <span className="label">
                        {s.models.length} {tr("modelo", "model")}
                        {s.models.length === 1 ? "" : "s"}
                      </span>
                      <div>
                        {s.models.slice(0, 4).map((m) => (
                          <span key={m} className="srv-chip">
                            {m}
                          </span>
                        ))}
                        {s.models.length > 4 && (
                          <span className="srv-chip more">+{s.models.length - 4}</span>
                        )}
                      </div>
                    </div>

                    <div className="srv-actions">
                      {modelTest && canTest && (
                        <button
                          className="btn sm"
                          aria-expanded={open}
                          aria-controls={open ? cardId : undefined}
                          onClick={() =>
                            open ? closeTest() : (modelTest.close(), setPicking(s.url))
                          }
                        >
                          <Icon name="pulse" size={14} />
                          {tr("Testar conexão", "Test connection")}
                        </button>
                      )}
                      {s.source === "manual" && (
                        <button
                          className="btn sm"
                          onClick={() => onRemove(s.url)}
                          aria-label={tr(`Remover ${s.url}`, `Remove ${s.url}`)}
                        >
                          <Icon name="x" size={14} />
                          {tr("Remover", "Remove")}
                        </button>
                      )}
                    </div>
                  </article>
                  {open && modelTest && testing?.url === s.url ? (
                    <ModelTestCard
                      key={testing.modelId}
                      id={cardId}
                      modelId={testing.modelId}
                      where={s.name}
                      embedding={false}
                      mayLoad={mayLoad}
                      state={modelTest.state}
                      onRun={modelTest.run}
                      onCancel={modelTest.cancel}
                      onClose={closeTest}
                    >
                      {modelTest.state.phase !== "running" && (
                        <ModelPicker server={s} value={testing.modelId} onPick={pick} />
                      )}
                    </ModelTestCard>
                  ) : open ? (
                    <section
                      id={cardId}
                      className="mtest"
                      aria-label={tr(`Testar conexão: ${s.name}`, `Test connection: ${s.name}`)}
                      onKeyDown={(e) => e.key === "Escape" && closeTest()}
                    >
                      <header className="mtest-head">
                        <div>
                          <span className="label">{tr("Teste de modelo", "Model test")}</span>
                          <div className="m-rt">{s.name}</div>
                        </div>
                        <button
                          className="btn sm"
                          onClick={closeTest}
                          aria-label={tr("Fechar teste", "Close test")}
                        >
                          <Icon name="x" size={14} />
                        </button>
                      </header>
                      <ModelPicker server={s} value="" onPick={pick} />
                    </section>
                  ) : null}
                </Fragment>
              );
            })
          )}
        </div>
      </div>
      <p className="foot-note">
        {tr(
          'O Reator consulta estes endereços a cada 15 s e nunca liga, desliga, carrega ou descarrega nada num servidor que não controla. "Testar conexão" envia uma pergunta curta ao modelo escolhido (no máximo 64 tokens) e mostra a resposta; o Histórico guarda só os números. Portas verificadas nesta máquina: 11434, 1234, 8080, 8000, 5000, 5001, 1337, 4891.',
          'The Reator checks these addresses every 15 s and never starts, stops, loads or unloads anything on a server it doesn\'t control. "Test connection" sends a short question to the chosen model (at most 64 tokens) and shows the answer; the History keeps only the numbers. Ports checked on this machine: 11434, 1234, 8080, 8000, 5000, 5001, 1337, 4891.',
        )}
      </p>
    </section>
  );
}

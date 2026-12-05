import type { Snapshot, UsageView } from "@reator-llm-local/shared";
import {
  API_TEXT,
  fmtCompact,
  fmtTokens,
  liveLabel,
  OUTCOME_TEXT,
  tokenTotals,
  type TokenTotals,
} from "../logic/agents.ts";
import { fmtMs } from "../logic/model-test.ts";
import { fmtNum } from "../logic/present.ts";

export interface AgentUsageProps {
  usage: UsageView | null;
  snapshot: Snapshot | null;
  gatewayOn: boolean;
  /** Opens the Configuração part of the tab. */
  onConfigure: () => void;
  now?: number;
}

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

const runtimeName = (snapshot: Snapshot | null, id: string) =>
  snapshot?.runtimes.find((r) => r.id === id)?.displayName ?? id;

function Totals({ label, t }: { label: string; t: TokenTotals }) {
  return (
    <div className="agu-total">
      <span className="label">{label}</span>
      <dl>
        <div>
          <dt>Entrada</dt>
          <dd>{fmtCompact(t.inputTokens)}</dd>
        </div>
        <div>
          <dt>Saída</dt>
          <dd>{fmtCompact(t.outputTokens)}</dd>
        </div>
        <div>
          <dt>Pedidos</dt>
          <dd>{fmtNum(t.requests)}</dd>
        </div>
      </dl>
    </div>
  );
}

/**
 * Uso in the Agentes tab (ADR-0013): what agents are asking the local models now, the
 * tokens they spent today and in the last 7 days, and the latest requests. Numbers only.
 */
export function AgentUsage({ usage, snapshot, gatewayOn, onConfigure, now }: AgentUsageProps) {
  const live = usage?.live ?? [];
  const recent = usage?.recent ?? [];
  const totals = tokenTotals(usage?.days ?? [], now);

  return (
    <div className="intg-cols agu">
      <section className="table agu-left" aria-label="Tokens">
        <div className="agu-live" aria-labelledby="agu-live-title">
          <div className="hist-bar">
            <span className="label" id="agu-live-title">
              Ao vivo
            </span>
            <p>{liveLabel(live.length)}</p>
          </div>
          {live.length > 0 && (
            <ul aria-label="Pedidos em andamento">
              {live.map((l) => (
                <li key={l.id}>
                  <i aria-hidden="true" />
                  <b>{l.agent}</b>
                  <span className="m-rt">
                    {l.modelId} · {runtimeName(snapshot, l.runtimeId)}
                  </span>
                  <span className="agu-num">
                    {l.tokensPerSecond !== null
                      ? `${fmtNum(l.tokensPerSecond, 1)} tokens/s`
                      : l.firstTokenMs === null
                        ? "aguardando o 1º token"
                        : `${fmtNum(l.outputTokens)} tokens`}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="tbody agu-sums">
          <div className="agu-totals">
            <Totals label="Hoje" t={totals.today} />
            <Totals label="Últimos 7 dias" t={totals.week} />
          </div>
          {totals.byAgent.length > 0 ? (
            <>
              <table className="agu-table" aria-label="Tokens por agente, 7 dias">
                <thead>
                  <tr>
                    <th scope="col">Agente</th>
                    <th scope="col">Entrada</th>
                    <th scope="col">Saída</th>
                    <th scope="col">Pedidos</th>
                  </tr>
                </thead>
                <tbody>
                  {totals.byAgent.map((a) => (
                    <tr key={a.agent}>
                      <th scope="row">{a.agent}</th>
                      <td>{fmtNum(a.inputTokens)}</td>
                      <td>{fmtNum(a.outputTokens)}</td>
                      <td>{fmtNum(a.requests)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <table className="agu-table" aria-label="Tokens por modelo, 7 dias">
                <thead>
                  <tr>
                    <th scope="col">Modelo</th>
                    <th scope="col">Entrada</th>
                    <th scope="col">Saída</th>
                    <th scope="col">Pedidos</th>
                  </tr>
                </thead>
                <tbody>
                  {totals.byModel.map((m) => (
                    <tr key={`${m.runtimeId}/${m.modelId}`}>
                      <th scope="row">
                        {m.modelId}
                        <span className="m-rt"> · {runtimeName(snapshot, m.runtimeId)}</span>
                      </th>
                      <td>{fmtNum(m.inputTokens)}</td>
                      <td>{fmtNum(m.outputTokens)}</td>
                      <td>{fmtNum(m.requests)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : (
            <div className="empty">
              {gatewayOn ? (
                "Nenhum pedido pelo Gateway nos últimos 7 dias."
              ) : (
                <>
                  O Gateway está desligado: os tokens só são contados quando o agente usa o modelo
                  local pelo Reator.{" "}
                  <button className="btn sm" onClick={onConfigure}>
                    Configurar
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        <p className="foot-note intg-foot">
          Tokens que os agentes gastaram nos modelos locais pelo Gateway. Os da nuvem (API da
          Anthropic, OpenAI) não passam pelo Reator.
        </p>
      </section>

      <section className="table agu-recent" aria-labelledby="agu-recent-title">
        <div className="hist-bar">
          <span className="label" id="agu-recent-title">
            Últimos pedidos
          </span>
          <p>Mais recentes primeiro. Guarda 7 dias, só os números.</p>
        </div>
        <div className="tbody">
          {recent.length === 0 ? (
            <div className="empty">Nenhum pedido ainda.</div>
          ) : (
            <ul className="agu-list" aria-label="Últimos pedidos">
              {recent.map((r) => (
                <li key={r.id} data-outcome={r.outcome}>
                  <time dateTime={r.at}>{clock(r.at)}</time>
                  <div>
                    <div>
                      <b>{r.agent}</b> · {r.modelId}
                      <span className="m-rt">
                        {" "}
                        · {runtimeName(snapshot, r.runtimeId)} · API {API_TEXT[r.api]}
                      </span>
                    </div>
                    <div className="agu-facts">
                      <span>entrada {fmtTokens(r.inputTokens)}</span>
                      {r.kind === "chat" && (
                        <span>saída {fmtTokens(r.outputTokens, r.estimated)}</span>
                      )}
                      {r.tokensPerSecond !== null && (
                        <span>{fmtNum(r.tokensPerSecond, 1)} tokens/s</span>
                      )}
                      {r.firstTokenMs !== null && <span>1º token em {fmtMs(r.firstTokenMs)}</span>}
                      <span>total {fmtMs(r.durationMs)}</span>
                      {r.outcome !== "ok" && (
                        <span className="agu-outcome">
                          {OUTCOME_TEXT[r.outcome]}
                          {r.status ? ` (${r.status})` : ""}
                        </span>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}

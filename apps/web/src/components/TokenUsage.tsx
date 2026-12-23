import { useState } from "react";
import { tr, type ActivityEvent, type RuntimeView, type UsageView } from "@reator-llm-local/shared";
import { fmtCompact } from "../logic/agents.ts";
import { formatDuration } from "../logic/history.ts";
import { fmtNum } from "../logic/present.ts";
import {
  niceMax,
  tokenUsage,
  USAGE_PERIODS,
  type DailyTokens,
  type UsagePeriod,
} from "../logic/token-usage.ts";

export interface TokenUsageProps {
  usage: UsageView | null;
  events: ActivityEvent[];
  runtimes: RuntimeView[];
  now: number;
}

const W = 600;
const H = 200;

/** Tokens per day as bars (one series: no legend), with the same numbers as a table. */
function DailyChart({ daily }: { daily: DailyTokens[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  const total = (d: DailyTokens) => d.inputTokens + d.outputTokens;
  const max = niceMax(Math.max(0, ...daily.map(total)));
  const slot = W / daily.length;
  const bar = Math.max(1, slot - 2);
  const h = (v: number) => (v / max) * (H - 4);
  const hd = hover !== null ? daily[hover] : undefined;
  const hx = hover !== null ? ((hover + 0.5) / daily.length) * 100 : 0;
  const busy = daily.filter((d) => total(d) > 0).length;

  return (
    <div className="pc tu-chart" style={{ ["--c" as string]: "var(--yellow)" }}>
      <div className="pc-cap">
        <span>{tr("Tokens por dia", "Tokens per day")}</span>
        <span className="pc-cap-right">
          {!asTable && tr(`máx. ${fmtCompact(max)}`, `max. ${fmtCompact(max)}`)}
          <button
            className="pc-mode"
            aria-pressed={asTable}
            onClick={() => setAsTable((v) => !v)}
            title={
              asTable
                ? tr("Ver como gráfico", "Show as a chart")
                : tr("Ver os valores em tabela", "Show the values in a table")
            }
          >
            {asTable ? tr("Gráfico", "Chart") : tr("Tabela", "Table")}
          </button>
        </span>
      </div>
      {asTable ? (
        <div
          className="pc-table"
          tabIndex={0}
          role="region"
          aria-label={tr("Tokens por dia em tabela", "Tokens per day as a table")}
        >
          <table>
            <caption>{tr("Tokens por dia", "Tokens per day")}</caption>
            <thead>
              <tr>
                <th scope="col">{tr("Dia", "Day")}</th>
                <th scope="col">{tr("Pedidos", "Requests")}</th>
                <th scope="col">{tr("Entrada", "Input")}</th>
                <th scope="col">{tr("Saída", "Output")}</th>
              </tr>
            </thead>
            <tbody>
              {[...daily].reverse().map((d) => (
                <tr key={d.day}>
                  <th scope="row">{d.label}</th>
                  <td>{fmtNum(d.requests)}</td>
                  <td>{fmtNum(d.inputTokens)}</td>
                  <td>{fmtNum(d.outputTokens)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          className="pc-plot tu-plot"
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const i = Math.floor(((e.clientX - r.left) / r.width) * daily.length);
            setHover(Math.max(0, Math.min(daily.length - 1, i)));
          }}
          onPointerLeave={() => setHover(null)}
          role="img"
          aria-label={tr(
            `Tokens por dia, ${daily.length} dias, ${busy} com uso. Use o botão Tabela para ver os valores.`,
            `Tokens per day, ${daily.length} days, ${busy} with usage. Use the Table button to see the values.`,
          )}
        >
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
            {[1, 2, 3].map((i) => (
              <line key={i} className="pc-grid" x1="0" x2={W} y1={(i * H) / 4} y2={(i * H) / 4} />
            ))}
            {daily.map((d, i) => {
              const v = total(d);
              if (v === 0) return null;
              return (
                <rect
                  key={d.day}
                  className={`tu-bar ${hover === i ? "on" : ""}`}
                  x={i * slot + (slot - bar) / 2}
                  y={H - Math.max(2, h(v))}
                  width={bar}
                  height={Math.max(2, h(v))}
                />
              );
            })}
            <line className="pc-base" x1="0" x2={W} y1={H - 0.5} y2={H - 0.5} />
          </svg>
          {busy === 0 && (
            <p className="tu-none">
              {tr(
                "Nenhum pedido de agente pelo Gateway neste período.",
                "No agent requests through the Gateway in this period.",
              )}
            </p>
          )}
          {hd && (
            <div className="pc-tip" style={{ left: `${Math.min(84, Math.max(16, hx))}%` }}>
              <div className="pc-tip-time">{hd.label}</div>
              <div className="pc-tip-row">
                {tr("Entrada", "Input")} <b>{fmtNum(hd.inputTokens)}</b>
              </div>
              <div className="pc-tip-row">
                {tr("Saída", "Output")} <b>{fmtNum(hd.outputTokens)}</b>
              </div>
              <div className="pc-tip-row">
                {tr("Pedidos", "Requests")} <b>{fmtNum(hd.requests)}</b>
              </div>
            </div>
          )}
        </div>
      )}
      {!asTable && (
        <div className="pc-cap pc-foot">
          <span>{daily[0]?.label}</span>
          <span>{daily[daily.length - 1]?.label}</span>
        </div>
      )}
    </div>
  );
}

/**
 * "Tokens" in the Histórico: what agents spent through the Gateway on each model in the
 * period, the tokens of each day, and the Testes de modelo. Numbers only.
 */
export function TokenUsage({ usage, events, runtimes, now }: TokenUsageProps) {
  const [period, setPeriod] = useState<UsagePeriod>("7d");
  const report = tokenUsage(usage?.days ?? [], events, runtimes, period, now);
  const t = report.totals;

  return (
    <div className="tu">
      <div className="tu-top">
        <div className="chips" role="group" aria-label={tr("Período", "Period")}>
          {USAGE_PERIODS.map((p) => (
            <button
              key={p.id}
              className={`chip ${period === p.id ? "on" : ""}`}
              aria-pressed={period === p.id}
              onClick={() => setPeriod(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>
        <dl className="tu-sums" aria-label={tr("Totais do período", "Totals for the period")}>
          <div>
            <dt>{tr("Pedidos", "Requests")}</dt>
            <dd>{fmtNum(t.requests)}</dd>
          </div>
          <div>
            <dt>{tr("Entrada", "Input")}</dt>
            <dd>{fmtCompact(t.inputTokens)}</dd>
          </div>
          <div>
            <dt>{tr("Saída", "Output")}</dt>
            <dd>{fmtCompact(t.outputTokens)}</dd>
          </div>
          <div>
            <dt>Total</dt>
            <dd className="tu-total">{fmtCompact(t.inputTokens + t.outputTokens)}</dd>
          </div>
          <div>
            <dt>{tr("Testes", "Tests")}</dt>
            <dd>{fmtNum(t.tests)}</dd>
          </div>
        </dl>
      </div>

      {period === "today" ? null : (
        <div className="table tu-chart-box">
          <DailyChart daily={report.daily} />
        </div>
      )}

      <div className="table tu-models">
        <div className="tbody">
          {report.rows.length === 0 ? (
            <div className="empty">
              {tr(
                "Nenhum token neste período. Os pedidos dos agentes pelo Gateway e os Testes de modelo aparecem aqui.",
                "No tokens in this period. Agent requests through the Gateway and Model tests show up here.",
              )}
            </div>
          ) : (
            <table
              className="agu-table tu-table"
              aria-label={tr("Tokens por modelo", "Tokens per model")}
            >
              <thead>
                <tr>
                  <th scope="col">{tr("Modelo", "Model")}</th>
                  <th scope="col">{tr("Pedidos", "Requests")}</th>
                  <th scope="col">{tr("Entrada", "Input")}</th>
                  <th scope="col">{tr("Saída", "Output")}</th>
                  <th scope="col">Total</th>
                  <th scope="col">{tr("Tempo", "Time")}</th>
                  <th scope="col">{tr("Saída/s", "Output/s")}</th>
                  <th scope="col">{tr("Mais usou", "Top user")}</th>
                  <th scope="col">{tr("Testes", "Tests")}</th>
                </tr>
              </thead>
              <tbody>
                {report.rows.map((r) => (
                  <tr key={`${r.where}\n${r.modelId}`}>
                    <th scope="row" title={`${r.modelId} · ${r.whereName}`}>
                      {r.modelId}
                      <span className="tu-where"> · {r.whereName}</span>
                    </th>
                    <td>{fmtNum(r.requests)}</td>
                    <td>{fmtNum(r.inputTokens)}</td>
                    <td>{fmtNum(r.outputTokens)}</td>
                    <td className="tu-total">{fmtNum(r.inputTokens + r.outputTokens)}</td>
                    <td>{r.durationMs > 0 ? formatDuration(r.durationMs) : "—"}</td>
                    <td>{r.outputPerSecond === null ? "—" : fmtNum(r.outputPerSecond, 1)}</td>
                    <td className="tu-agent">{r.topAgent ?? "—"}</td>
                    <td>
                      {r.tests === 0 ? "—" : `${fmtNum(r.tests)}× · ${fmtNum(r.testTokens)} tok`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <p className="foot-note">
          {tr(
            'Pedidos, entrada e saída: o que os agentes gastaram pelo Gateway (o Reator guarda 90 dias). "Saída/s" divide os tokens de saída pelo tempo dos pedidos, contando a leitura da pergunta. Testes: os Testes de modelo do Histórico (últimos 200 eventos), fora da soma.',
            'Requests, input and output: what the agents spent through the Gateway (the Reator keeps 90 days). "Output/s" divides the output tokens by the time of the requests, counting the reading of the question. Tests: the Model tests in the History (last 200 events), not in the sum.',
          )}
        </p>
      </div>
    </div>
  );
}

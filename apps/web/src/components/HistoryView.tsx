import { useEffect, useState } from "react";
import type {
  Action,
  ActivityEvent,
  HostInfo,
  RemovedModel,
  Snapshot,
  UsageView,
} from "@reator-llm-local/shared";
import {
  activityColor,
  eventDetails,
  formatDuration,
  groupByDay,
  modelUsage,
} from "../logic/history.ts";
import { formatBytes } from "../logic/present.ts";
import { removedEntry } from "../logic/storage.ts";
import { Icon } from "./Icon.tsx";
import { RecoverButton } from "./RecoverButton.tsx";
import { TokenUsage } from "./TokenUsage.tsx";

export interface HistoryViewProps {
  events: ActivityEvent[];
  snapshot: Snapshot | null;
  onClear: () => void;
  /** The Gateway's token counts (ADR-0013); null until the Daemon sends them. */
  tokenUsage?: UsageView | null;
  /** Forgets the token counts (usage.json); never models nor the events. */
  onClearUsage?: () => void;
  /** Removidos (ADR-0016): a deleted model's event offers "Recuperar" while it is there. */
  removed?: RemovedModel[];
  onAction?: (action: Action) => void;
  /** The system's words (ADR-0018), for "Recuperar". */
  host?: HostInfo;
}

type Mode = "events" | "tokens";

type Filter = "all" | "models" | "runtimes" | "mcp";
const FILTERS: [Filter, string][] = [
  ["all", "Tudo"],
  ["models", "Modelos"],
  ["runtimes", "Runtimes"],
  ["mcp", "MCP"],
];

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
const ago = (iso: string, now: number) => `há ${formatDuration(now - Date.parse(iso))}`;

const viaMcp = (e: ActivityEvent) => e.kind === "queried" || e.kind === "agent_action";

/** What agents did through MCP (ADR-0011, ADR-0012) has a filter of its own. */
function matchesFilter(e: ActivityEvent, filter: Filter): boolean {
  if (filter === "all") return true;
  if (filter === "mcp") return viaMcp(e);
  if (viaMcp(e)) return false;
  return filter === "models" ? !!e.modelId : !e.modelId;
}

/** "Histórico": usage per model beside the full timeline; clearing asks for confirmation. */
export function HistoryView({
  events,
  snapshot,
  onClear,
  tokenUsage = null,
  onClearUsage = () => {},
  removed,
  onAction,
  host,
}: HistoryViewProps) {
  const [mode, setMode] = useState<Mode>("events");
  const [filter, setFilter] = useState<Filter>("all");
  const [confirming, setConfirming] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  // Open sessions ("na memória agora") keep counting.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  // The confirm button gives up after a few seconds.
  useEffect(() => {
    if (!confirming) return;
    const t = setTimeout(() => setConfirming(false), 5000);
    return () => clearTimeout(t);
  }, [confirming]);

  const runtimes = snapshot?.runtimes ?? [];
  const usage = modelUsage(events, runtimes, now);
  const visible = events.filter((e) => matchesFilter(e, filter));
  // "Recuperar" sits on the newest deletion of each model only.
  const recoverOn = new Map<number, boolean>();
  const seenDeleted = new Set<string>();
  for (const e of events) {
    if (e.kind !== "deleted") continue;
    const key = `${e.runtimeId}/${e.modelId}`;
    recoverOn.set(e.id, !seenDeleted.has(key));
    seenDeleted.add(key);
  }
  const days = groupByDay(visible, now);
  const nameOf = (id: string) => runtimes.find((r) => r.id === id)?.displayName ?? id;
  const plural = (n: number) => `${n} evento${n === 1 ? "" : "s"}`;
  const hasUsage = (tokenUsage?.days.length ?? 0) > 0 || (tokenUsage?.recent.length ?? 0) > 0;
  const tokens = mode === "tokens";

  return (
    <section className="hist">
      <header className="view-head">
        <div>
          <span className="label">Salvo pelo daemon · {plural(events.length)}</span>
          <h2>Histórico</h2>
        </div>
        <div className="hist-actions">
          <div className="chips" role="group" aria-label="Visão">
            {(
              [
                ["events", "Eventos"],
                ["tokens", "Tokens"],
              ] as const
            ).map(([m, label]) => (
              <button
                key={m}
                className={`chip ${mode === m ? "on" : ""}`}
                aria-pressed={mode === m}
                onClick={() => {
                  setMode(m);
                  setConfirming(false);
                }}
              >
                {label}
              </button>
            ))}
          </div>
          {!tokens && (
            <div className="chips" role="group" aria-label="Filtro">
              {FILTERS.map(([f, label]) => (
                <button
                  key={f}
                  className={`chip ${filter === f ? "on" : ""}`}
                  aria-pressed={filter === f}
                  onClick={() => setFilter(f)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {confirming ? (
            <>
              <button className="btn sm" onClick={() => setConfirming(false)}>
                Cancelar
              </button>
              <button
                className="btn sm danger"
                onClick={() => {
                  setConfirming(false);
                  if (tokens) onClearUsage();
                  else onClear();
                }}
              >
                <Icon name="x" size={14} />
                {tokens ? "Apagar o uso de tokens" : `Apagar ${plural(events.length)}`}
              </button>
            </>
          ) : (
            <button
              className="btn sm"
              disabled={tokens ? !hasUsage : events.length === 0}
              onClick={() => setConfirming(true)}
            >
              <Icon name="x" size={14} />
              {tokens ? "Limpar uso" : "Limpar histórico"}
            </button>
          )}
        </div>
      </header>

      {tokens ? (
        <TokenUsage usage={tokenUsage} events={events} runtimes={runtimes} now={now} />
      ) : (
        <div className="hist-cols">
          <div className="table hist-usage">
            <div className="hist-bar">
              <span className="label">Uso por modelo</span>
              <p>Vezes carregado, tempo na memória, tempo trabalhando e o último teste.</p>
            </div>
            <div className="tbody">
              {usage.length === 0 ? (
                <div className="empty">Nenhum modelo foi carregado ainda.</div>
              ) : (
                usage.map((u) => (
                  <div
                    key={`${u.runtimeId}/${u.modelId}`}
                    className="hist-model"
                    data-loaded={u.loadedSince ? true : undefined}
                  >
                    <div className="hist-model-head">
                      <div>
                        <div className="m-id">{u.modelId}</div>
                        <div className="m-rt">
                          {u.runtimeName}
                          {u.spec && ` · ${u.spec}`}
                          {u.bytes !== null && ` · ${formatBytes(u.bytes)}`}
                        </div>
                      </div>
                      {u.loadedSince ? (
                        <span className="hist-live">
                          <i /> na memória
                        </span>
                      ) : (
                        <span className="m-rt">{ago(u.lastAt, now)}</span>
                      )}
                    </div>
                    <div className="hist-model-stats">
                      <div>
                        <span className="label">Carregado</span>
                        <b>{u.loads}×</b>
                      </div>
                      <div>
                        <span className="label">Na memória</span>
                        <b>{formatDuration(u.inMemoryMs)}</b>
                      </div>
                      <div>
                        <span className="label">Em uso</span>
                        <b>{u.activeMs ? formatDuration(u.activeMs) : "—"}</b>
                      </div>
                      <div>
                        <span className="label">Último teste</span>
                        <b className="hist-speed">{u.lastSpeed ?? "—"}</b>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
            <p className="foot-note">
              "Em uso": runtime trabalhando (GPU &gt; 10% ou CPU &gt; 20%) com o modelo na memória;
              conhecido quando o modelo sai da memória.
            </p>
          </div>

          <div className="table hist-timeline">
            <div className="hist-bar">
              <span className="label">Linha do tempo</span>
              <p>Mais recentes primeiro. Guarda os últimos 200 eventos.</p>
            </div>
            <div className="tbody">
              {days.length === 0 ? (
                <div className="empty">
                  {events.length === 0
                    ? "Histórico vazio. Ligar, desligar, carregar, descarregar, testar e as consultas via MCP aparecem aqui."
                    : "Nada neste filtro."}
                </div>
              ) : (
                days.map((d) => (
                  <div key={d.label} className="hist-day">
                    <div className="hist-day-label label">{d.label}</div>
                    <ol>
                      {d.events.map((e) => {
                        const details = eventDetails(e);
                        const back =
                          e.kind === "deleted" && recoverOn.get(e.id)
                            ? removedEntry(removed, e.runtimeId, e.modelId)
                            : null;
                        return (
                          <li key={e.id}>
                            <time dateTime={e.at}>{time(e.at)}</time>
                            <i style={{ ["--c" as string]: activityColor[e.kind] }} />
                            <div>
                              <div className="hist-text">
                                {viaMcp(e) && <span className="hist-tag">MCP</span>}
                                {e.text}
                                {e.modelId && (
                                  <span className="hist-rt">
                                    {" "}
                                    · {e.server?.name ?? nameOf(e.runtimeId ?? "")}
                                  </span>
                                )}
                              </div>
                              {details.length > 0 && (
                                <div className="hist-details">
                                  {details.map((x) => (
                                    <span key={x}>{x}</span>
                                  ))}
                                </div>
                              )}
                              {back && onAction && (
                                <div className="hist-recover">
                                  <RecoverButton
                                    entry={back}
                                    snapshot={snapshot}
                                    {...(host && { host })}
                                    onAction={onAction}
                                  />
                                </div>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

import { useEffect, useRef, useState } from "react";
import type {
  LlamaCppSettings as LlamaCppSettingsValue,
  OllamaLoadCheck,
  AssistantQuery,
  AssistantView,
  ExecutionProfile,
  Action,
  ActivityEvent,
  LocalServer,
  Metrics,
  Notice,
  SettingsView,
  Snapshot,
  McpLevel,
  StorageView as StorageViewData,
  UsageView,
} from "@reator-llm-local/shared";
import type { ModelTest } from "../hooks/useModelTest.ts";
import { testTargetKey } from "../logic/model-test.ts";
import { formatBytes } from "../logic/present.ts";
import { ActivityMenu } from "./ActivityMenu.tsx";
import { GaugeDefs } from "./Gauge.tsx";
import { ModelRow } from "./ModelRow.tsx";
import { NoticeList } from "./NoticeList.tsx";
import { RuntimeCard } from "./RuntimeCard.tsx";
import { PerformanceView } from "./PerformanceView.tsx";
import { HistoryView } from "./HistoryView.tsx";
import { ServersView } from "./ServersView.tsx";
import { AgentsView } from "./AgentsView.tsx";
import { StorageView } from "./StorageView.tsx";
import { LlamaCppSettings } from "./LlamaCppSettings.tsx";
import { ContextSettings } from "./ContextSettings.tsx";
import { LoadRiskDialog } from "./LoadRiskDialog.tsx";
import { MemoryAssistant } from "./MemoryAssistant.tsx";
import { assistantStatus, loadsWithoutAssistant } from "../logic/assistant.ts";
import { agentsOn } from "../logic/agents.ts";

export interface DashboardViewProps {
  snapshot: Snapshot | null;
  connected: boolean;
  notices: Notice[];
  events: ActivityEvent[];
  metrics: Metrics[];
  onAction: (action: Action) => void;
  onDismissNotice: (id: string) => void;
  onClearHistory: () => void;
  /** Forgets the Gateway's token counts. */
  onClearUsage?: () => void;
  servers: LocalServer[];
  onRefreshServers: () => void;
  onAddServer: (url: string) => Promise<string | null>;
  onRemoveServer: (url: string) => void;
  /** The open Teste de modelo card (Controle and Servidores). */
  modelTest?: ModelTest;
  /** Integrations: the MCP level and agents connected (ADR-0011, ADR-0012). */
  settings?: SettingsView | null;
  onMcpLevel?: (level: McpLevel) => Promise<string | null>;
  /** Gateway requests and token totals (ADR-0013). */
  usage?: UsageView | null;
  onGateway?: (patch: { enabled?: boolean; allowLoad?: boolean }) => Promise<string | null>;
  /** llama.cpp settings (ADR-0014): resolves with the problem, or null when saved. */
  onLlamaCpp?: (next: LlamaCppSettingsValue) => Promise<string | null>;
  /** Context limit of Ollama or LM Studio (ADR-0017): the problem, or null when saved. */
  onContextLimit?: (
    runtimeId: "ollama" | "lmstudio",
    limit: number | null,
  ) => Promise<string | null>;
  /** Before an Ollama load (ADR-0017): whether it fits; null when unknown. */
  ollamaLoadCheck?: (modelId: string) => Promise<OllamaLoadCheck | null>;
  /** Saves Ollama's limit, restarts it and loads the model; the problem, or null. */
  onLimitAndReload?: (limit: number, modelId: string) => Promise<string | null>;
  /** Assistente de memória (ADR-0015): the view of one llama.cpp model. */
  assistant?: (q: AssistantQuery) => Promise<AssistantView>;
  onLoadProfile?: (
    runtimeId: string,
    modelId: string,
    profile: ExecutionProfile,
  ) => Promise<string | null>;
  /** Armazenamento (ADR-0016): drives, models, Removidos. */
  storage?: StorageViewData | null;
  onRefreshStorage?: () => void;
  onForgetRemoved?: (id: number) => void;
}

type Tab = "control" | "usage" | "storage" | "servers" | "history" | "agents";
const TABS: [Tab, string][] = [
  ["control", "Controle"],
  ["usage", "Desempenho"],
  ["storage", "Armazenamento"],
  ["servers", "Servidores"],
  ["history", "Histórico"],
  ["agents", "Agentes"],
];

type Filter = "all" | "chat" | "embedding" | "loaded";
const FILTERS: [Filter, string][] = [
  ["all", "Todos"],
  ["chat", "Chat"],
  ["embedding", "Embedding"],
  ["loaded", "Na memória"],
];

/** Title revealed letter by letter (Reator). */
function RevealTitle({ lines }: { lines: string[] }) {
  let i = 0;
  return (
    <h1>
      {lines.map((line, li) => (
        <span key={li} className={li ? "dim" : undefined} style={{ display: "block" }}>
          {[...line].map((ch, ci) => (
            <span key={ci} className="char" style={{ animationDelay: `${i++ * 28}ms` }}>
              {ch === " " ? " " : ch}
            </span>
          ))}
        </span>
      ))}
    </h1>
  );
}

export function DashboardView({
  snapshot,
  connected,
  notices,
  events,
  metrics,
  onAction,
  onDismissNotice,
  onClearHistory,
  onClearUsage,
  servers,
  onRefreshServers,
  onAddServer,
  onRemoveServer,
  modelTest,
  settings = null,
  onMcpLevel = () => Promise.resolve(null),
  usage = null,
  onGateway = () => Promise.resolve(null),
  onLlamaCpp = () => Promise.resolve(null),
  onContextLimit = () => Promise.resolve(null),
  ollamaLoadCheck,
  onLimitAndReload = () => Promise.resolve(null),
  assistant,
  onLoadProfile = () => Promise.resolve(null),
  storage = null,
  onRefreshStorage = () => {},
  onForgetRemoved = () => {},
}: DashboardViewProps) {
  const [filter, setFilter] = useState<Filter>("all");
  /** The Runtime whose "Configurar" is open. */
  const [configuring, setConfiguring] = useState<string | null>(null);
  /** An Ollama load that won't fit at full context, waiting for the user (ADR-0017). */
  const [risk, setRisk] = useState<{ modelId: string; check: OllamaLoadCheck } | null>(null);
  /** The model whose Assistente de memória is open (llama.cpp). */
  const [assisting, setAssisting] = useState<{ runtimeId: string; modelId: string } | null>(null);
  const [tab, setTab] = useState<Tab>("control");
  // Leaving a tab closes its test card (and stops a test still running).
  const closeTest = modelTest?.close;
  const shownTab = useRef(tab);
  useEffect(() => {
    if (shownTab.current === tab) return;
    shownTab.current = tab;
    closeTest?.();
  }, [tab, closeTest]);
  const openKey = modelTest?.target ? testTargetKey(modelTest.target) : null;
  const total = snapshot?.system.totalRamBytes ?? 0;
  const used = snapshot ? total - snapshot.system.freeRamBytes : 0;
  const models = snapshot?.runtimes.flatMap((r) => r.models.map((m) => ({ r, m }))) ?? [];
  const visible = models.filter(
    ({ m }) => filter === "all" || (filter === "loaded" ? m.loaded !== null : m.kind === filter),
  );
  const running = snapshot?.runtimes.filter((r) => r.state === "running").length ?? 0;
  const trafficOn = (runtimeId: string, modelId: string) =>
    agentsOn(usage?.live ?? [], runtimeId, modelId);

  return (
    <div className={`wrap view-${tab}`}>
      <GaugeDefs />
      <header className="top">
        <div className="brand">
          <span className="brand-mark" />
          Reator <small>LLM Local</small>
        </div>
        <div
          className="chips tabs"
          role="tablist"
          aria-label="Seções"
          onKeyDown={(e) => {
            // Arrow keys move between tabs (Home/End jump), like any tab strip.
            const i = TABS.findIndex(([k]) => k === tab);
            const next =
              e.key === "ArrowRight"
                ? (i + 1) % TABS.length
                : e.key === "ArrowLeft"
                  ? (i - 1 + TABS.length) % TABS.length
                  : e.key === "Home"
                    ? 0
                    : e.key === "End"
                      ? TABS.length - 1
                      : -1;
            if (next < 0) return;
            e.preventDefault();
            setTab(TABS[next]![0]);
            document.getElementById(`tab-${TABS[next]![0]}`)?.focus();
          }}
        >
          {TABS.map(([key, label]) => (
            <button
              key={key}
              id={`tab-${key}`}
              role="tab"
              aria-selected={tab === key}
              aria-controls="view"
              tabIndex={tab === key ? 0 : -1}
              className={`chip ${tab === key ? "on" : ""}`}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <span
          className={`live ${connected ? "" : "off"}`}
          title={connected ? "Conectado ao daemon em 127.0.0.1:4317" : undefined}
        >
          <i />
          {connected ? "ao vivo" : "sem conexão"}
        </span>
        <span className="spacer" />
        <ActivityMenu events={events} onOpenHistory={() => setTab("history")} />
        {snapshot && (
          <div className="ram">
            <span className="label">RAM</span>
            <div className="ram-bar">
              <span style={{ width: `${(used / total) * 100}%` }} />
            </div>
            <span className="ram-text">
              {formatBytes(used)} / {formatBytes(total)}
            </span>
          </div>
        )}
      </header>

      <main className="view" id="view" role="tabpanel" aria-labelledby={`tab-${tab}`}>
        {tab === "usage" ? (
          <PerformanceView snapshot={snapshot} metrics={metrics} live={usage?.live ?? []} />
        ) : tab === "storage" ? (
          <StorageView
            storage={storage}
            snapshot={snapshot}
            onAction={onAction}
            onRefresh={onRefreshStorage}
            onForget={onForgetRemoved}
          />
        ) : tab === "servers" ? (
          <ServersView
            servers={servers}
            onRefresh={onRefreshServers}
            onAdd={onAddServer}
            onRemove={onRemoveServer}
            modelTest={modelTest}
          />
        ) : tab === "agents" ? (
          <AgentsView
            settings={settings}
            usage={usage}
            snapshot={snapshot}
            onMcpLevel={onMcpLevel}
            onGateway={onGateway}
          />
        ) : tab === "history" ? (
          <HistoryView
            events={events}
            snapshot={snapshot}
            onClear={onClearHistory}
            tokenUsage={usage}
            {...(onClearUsage && { onClearUsage })}
            removed={storage?.removed ?? []}
            onAction={onAction}
          />
        ) : !snapshot ? (
          <p className="empty">Conectando ao daemon…</p>
        ) : (
          <>
            <section className="hero">
              <div>
                <span className="label">Painel de runtimes</span>
                <RevealTitle lines={["Seus modelos,", "sob controle."]} />
              </div>
              <div className="stats">
                <div className="stat">
                  <b>{running}</b>
                  <span>ligados</span>
                </div>
                <div className="stat">
                  <b>{models.length}</b>
                  <span>modelos</span>
                </div>
                <div className="stat">
                  <b>{models.filter(({ m }) => m.loaded).length}</b>
                  <span>na memória</span>
                </div>
              </div>
            </section>

            <section className="cores">
              {snapshot.runtimes.map((r, i) => (
                <RuntimeCard
                  key={r.id}
                  runtime={r}
                  totalRamBytes={total}
                  index={i}
                  onAction={onAction}
                  {...(settings && { onConfigure: () => setConfiguring(r.id) })}
                />
              ))}
            </section>

            <section className="models">
              <div className="section-head">
                <div>
                  <span className="label">Biblioteca local</span>
                  <h2>Modelos</h2>
                </div>
                <div className="chips">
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
              </div>
              <div className="table">
                <div className="thead label">
                  <span>Modelo</span>
                  <span>Tamanho</span>
                  <span>Memória</span>
                  <span />
                </div>
                <div className="tbody">
                  {visible.length === 0 ? (
                    <div className="empty">Nenhum modelo neste filtro.</div>
                  ) : (
                    visible.map(({ r, m }, i) => (
                      <ModelRow
                        key={`${r.id}/${m.id}`}
                        runtime={r}
                        model={m}
                        index={i}
                        onAction={onAction}
                        agentTraffic={trafficOn(r.id, m.id)}
                        {...(r.id === "ollama" &&
                          ollamaLoadCheck && {
                            onLoad: () => {
                              const load = () =>
                                onAction({ kind: "load", runtimeId: r.id, modelId: m.id });
                              void ollamaLoadCheck(m.id)
                                .catch(() => null)
                                .then((check) =>
                                  check && !check.fits ? setRisk({ modelId: m.id, check }) : load(),
                                );
                            },
                          })}
                        {...(r.processPerModel &&
                          assistant && {
                            onAssistant: () => setAssisting({ runtimeId: r.id, modelId: m.id }),
                            // The user's last choice, or the model's maximum context when it
                            // fits on the GPU; otherwise the Assistente explains (ADR-0017).
                            onLoad: () => {
                              void assistant({ modelId: m.id, kvCache: "f16" })
                                .then(loadsWithoutAssistant)
                                .catch(() => false)
                                .then((known) =>
                                  known
                                    ? onAction({ kind: "load", runtimeId: r.id, modelId: m.id })
                                    : setAssisting({ runtimeId: r.id, modelId: m.id }),
                                );
                            },
                          })}
                        {...(modelTest && {
                          test:
                            openKey ===
                            testTargetKey({
                              kind: "runtime",
                              runtimeId: r.id,
                              modelId: m.id,
                              embedding: false,
                            })
                              ? modelTest.state
                              : null,
                          onToggleTest: () =>
                            modelTest.toggle({
                              kind: "runtime",
                              runtimeId: r.id,
                              modelId: m.id,
                              embedding: m.kind === "embedding",
                            }),
                          onRunTest: modelTest.run,
                          onCancelTest: modelTest.cancel,
                          onCloseTest: modelTest.close,
                        })}
                      />
                    ))
                  )}
                </div>
              </div>
            </section>
          </>
        )}
      </main>
      {configuring === "llamacpp" && settings && (
        <LlamaCppSettings
          settings={settings.llamacpp}
          onSave={onLlamaCpp}
          onClose={() => setConfiguring(null)}
        />
      )}
      {(configuring === "ollama" || configuring === "lmstudio") &&
        settings &&
        snapshot?.runtimes.some((r) => r.id === configuring) && (
          <ContextSettings
            runtime={snapshot.runtimes.find((r) => r.id === configuring)!}
            limit={settings.context[configuring]}
            onSave={(limit) => onContextLimit(configuring, limit)}
            onClose={() => setConfiguring(null)}
          />
        )}
      {risk && (
        <LoadRiskDialog
          modelId={risk.modelId}
          check={risk.check}
          onLoadAnyway={() =>
            onAction({ kind: "load", runtimeId: "ollama", modelId: risk.modelId })
          }
          onLimit={(limit) => onLimitAndReload(limit, risk.modelId)}
          onClose={() => setRisk(null)}
        />
      )}
      {assisting && assistant && snapshot && (
        <MemoryAssistant
          modelId={assisting.modelId}
          {...assistantStatus(snapshot, assisting)}
          fetchView={assistant}
          onLoad={(p) => onLoadProfile(assisting.runtimeId, assisting.modelId, p)}
          onCancelLoad={() => onAction({ kind: "cancel", runtimeId: assisting.runtimeId })}
          onTest={() => {
            const target = assisting;
            setAssisting(null);
            modelTest?.toggle({ kind: "runtime", ...target, embedding: false });
          }}
          onClose={() => setAssisting(null)}
        />
      )}
      <NoticeList notices={notices} onDismiss={onDismissNotice} />
    </div>
  );
}

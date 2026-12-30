import { useEffect, useRef, useState } from "react";
import {
  tr,
  type LlamaCppSettings as LlamaCppSettingsValue,
  type LoadCheck,
  type LoadCheckRuntime,
  type AssistantQuery,
  type AssistantView,
  type ExecutionProfile,
  type Action,
  type ActivityEvent,
  type LocalServer,
  type Metrics,
  type Notice,
  type SettingsView,
  type Snapshot,
  type McpLevel,
  type StorageView as StorageViewData,
  type UsageView,
  type LanguageChoice,
} from "@reator-llm-local/shared";
import type { ModelTest } from "../hooks/useModelTest.ts";
import { hostOf } from "../logic/host.ts";
import { formatBytes } from "../logic/present.ts";
import { workingRuntimes } from "../logic/working.ts";
import { ActivityMenu } from "./ActivityMenu.tsx";
import { GaugeDefs } from "./Gauge.tsx";
import type { Updates } from "../hooks/useUpdates.ts";
import { needsConsent } from "../logic/update.ts";
import { NoticeList } from "./NoticeList.tsx";
import { UpdateCard, UpdateConsent, UpdatesMenu } from "./Updates.tsx";
import { PerformanceView } from "./PerformanceView.tsx";
import { HistoryView } from "./HistoryView.tsx";
import { ServersView } from "./ServersView.tsx";
import { AgentsView } from "./AgentsView.tsx";
import { StorageView } from "./StorageView.tsx";
import { ControlView } from "./ControlView.tsx";
import { LanguageMenu } from "./LanguageMenu.tsx";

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
  loadCheck?: (runtimeId: LoadCheckRuntime, modelId: string) => Promise<LoadCheck | null>;
  /** Saves Ollama's limit, restarts it and loads the model; the problem, or null. */
  onLimitAndReload?: (
    runtimeId: LoadCheckRuntime,
    limit: number,
    modelId: string,
  ) => Promise<string | null>;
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
  /** The app's language, null for the system's (ADR-0023). */
  onLanguage?: (choice: LanguageChoice) => Promise<string | null>;
  /** The in-app update (ADR-0018); only the desktop app has one. */
  updates?: Updates;
}

type Tab = "control" | "usage" | "storage" | "servers" | "history" | "agents";
const tabs = (): [Tab, string][] => [
  ["control", tr("Controle", "Control")],
  ["usage", tr("Desempenho", "Performance")],
  ["storage", tr("Armazenamento", "Storage")],
  ["servers", tr("Servidores", "Servers")],
  ["history", tr("Histórico", "History")],
  ["agents", tr("Agentes", "Agents")],
];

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
  loadCheck,
  onLimitAndReload = () => Promise.resolve(null),
  assistant,
  onLoadProfile = () => Promise.resolve(null),
  storage = null,
  onRefreshStorage = () => {},
  onForgetRemoved = () => {},
  onLanguage = () => Promise.resolve(null),
  updates,
}: DashboardViewProps) {
  const allTabs = tabs();
  const [tab, setTab] = useState<Tab>("control");
  /** The first update question, closed without an answer: asked again next time. */
  const [consentClosed, setConsentClosed] = useState(false);
  // Leaving a tab closes its test card (and stops a test still running).
  const closeTest = modelTest?.close;
  const shownTab = useRef(tab);
  useEffect(() => {
    if (shownTab.current === tab) return;
    shownTab.current = tab;
    closeTest?.();
  }, [tab, closeTest]);
  const total = snapshot?.system.totalRamBytes ?? 0;
  const used = snapshot ? total - snapshot.system.freeRamBytes : 0;

  const working = workingRuntimes(snapshot, metrics, usage?.live ?? []);

  return (
    <div className={`wrap view-${tab}`} data-working={working.size > 0 || undefined}>
      <GaugeDefs />
      <header className="top">
        <div className="brand">
          <span className="brand-mark" />
          Reator <small>LLM Local</small>
        </div>
        <div
          className="chips tabs"
          role="tablist"
          aria-label={tr("Seções", "Sections")}
          onKeyDown={(e) => {
            // Arrow keys move between tabs (Home/End jump), like any tab strip.
            const i = allTabs.findIndex(([k]) => k === tab);
            const next =
              e.key === "ArrowRight"
                ? (i + 1) % allTabs.length
                : e.key === "ArrowLeft"
                  ? (i - 1 + allTabs.length) % allTabs.length
                  : e.key === "Home"
                    ? 0
                    : e.key === "End"
                      ? allTabs.length - 1
                      : -1;
            if (next < 0) return;
            e.preventDefault();
            setTab(allTabs[next]![0]);
            document.getElementById(`tab-${allTabs[next]![0]}`)?.focus();
          }}
        >
          {allTabs.map(([key, label]) => (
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
          title={
            connected
              ? tr(
                  "Conectado ao daemon em 127.0.0.1:4317",
                  "Connected to the daemon at 127.0.0.1:4317",
                )
              : undefined
          }
        >
          <i />
          {connected ? tr("ao vivo", "live") : tr("sem conexão", "no connection")}
        </span>
        <span className="spacer" />
        <ActivityMenu events={events} onOpenHistory={() => setTab("history")} />
        {settings?.language && (
          <LanguageMenu choice={settings.language.choice} onChoose={onLanguage} />
        )}
        {updates?.available && (
          <UpdatesMenu updates={updates} check={settings?.updates.check ?? null} />
        )}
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
            host={hostOf(settings)}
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
            host={hostOf(settings)}
          />
        ) : !snapshot ? (
          <p className="empty">{tr("Conectando ao daemon…", "Connecting to the daemon…")}</p>
        ) : (
          <ControlView
            snapshot={snapshot}
            working={working}
            onAction={onAction}
            modelTest={modelTest}
            settings={settings}
            usage={usage}
            onLlamaCpp={onLlamaCpp}
            onContextLimit={onContextLimit}
            loadCheck={loadCheck}
            onLimitAndReload={onLimitAndReload}
            assistant={assistant}
            onLoadProfile={onLoadProfile}
          />
        )}
      </main>
      <NoticeList notices={notices} onDismiss={onDismissNotice} />
      {updates && <UpdateCard updates={updates} />}
      {updates && !consentClosed && needsConsent(settings, updates.available) && (
        <UpdateConsent onChoose={updates.choose} onClose={() => setConsentClosed(true)} />
      )}
    </div>
  );
}

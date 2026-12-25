import { useDashboard } from "./hooks/useDashboard.ts";
import { desktopUpdates } from "./api/desktop-updates.ts";
import { useUpdates } from "./hooks/useUpdates.ts";
import { DashboardView } from "./components/DashboardView.tsx";

/** Wires logic (hook) to visuals (components). The only place they meet. */
export function App() {
  const d = useDashboard();
  const updates = useUpdates(
    d.setUpdates,
    d.settings?.language?.current ?? null,
    desktopUpdates(),
    { status: d.updateStatus, run: d.runUpdate },
  );
  return (
    <DashboardView
      snapshot={d.snapshot}
      connected={d.connected}
      notices={d.notices}
      events={d.events}
      metrics={d.metrics}
      onAction={(action) => void d.perform(action)}
      onDismissNotice={d.dismissNotice}
      onClearHistory={() => void d.clearActivity()}
      onClearUsage={() => void d.clearUsage()}
      servers={d.servers}
      onRefreshServers={() => void d.refreshServers()}
      onAddServer={d.addServer}
      onRemoveServer={(url) => void d.removeServer(url)}
      modelTest={d.modelTest}
      settings={d.settings}
      onMcpLevel={d.setMcpLevel}
      usage={d.usage}
      onGateway={d.setGateway}
      onLlamaCpp={d.setLlamaCpp}
      onContextLimit={d.setContextLimit}
      loadCheck={d.loadCheck}
      onLimitAndReload={d.limitAndReload}
      assistant={d.assistant}
      onLoadProfile={d.loadWithProfile}
      storage={d.storage}
      onRefreshStorage={() => void d.refreshStorage()}
      onForgetRemoved={(id) => void d.forgetRemoved(id)}
      onLanguage={d.setLanguageChoice}
      updates={updates}
    />
  );
}

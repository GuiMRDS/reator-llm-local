import { useCallback, useEffect, useRef, useState } from "react";
import {
  tr,
  type Action,
  type ActivityEvent,
  type AssistantQuery,
  type AssistantView,
  type ExecutionProfile,
  type LanguageChoice,
  type LoadCheck,
  type LoadCheckRuntime,
  type LocalServer,
  type Metrics,
  type Notice,
  type SettingsView,
  type UpdateCommand,
  type UpdateSettings,
  type UpdateStatus,
  type Snapshot,
  type McpLevel,
  type GatewaySettings,
  type LlamaCppSettings,
  type UsageView,
  type StorageView,
} from "@reator-llm-local/shared";
import { createDaemonClient, DaemonError, type DaemonClient } from "../api/daemon-client.ts";
import { limitSteps } from "../logic/context.ts";
import { useModelTest, type ModelTest } from "./useModelTest.ts";
import { followSettings } from "../logic/language.ts";

const MAX_NOTICES = 20;
/** ~6 minutes of samples at the daemon's ~2.5 s pace. */
const MAX_METRICS = 150;

export interface Dashboard {
  snapshot: Snapshot | null;
  connected: boolean;
  /** Newest first. */
  notices: Notice[];
  /** What changed in the Runtimes, kept by the Daemon across restarts; newest first. */
  events: ActivityEvent[];
  /** Real-time samples of the machine and runtime processes, oldest first. */
  metrics: Metrics[];
  perform: (action: Action) => Promise<void>;
  dismissNotice: (id: string) => void;
  /** Asks the Daemon to forget the activity history (the list updates via the stream). */
  clearActivity: () => Promise<void>;
  /** Armazenamento (ADR-0016); null until the Daemon answers. */
  storage: StorageView | null;
  /** Reads Armazenamento again now. */
  refreshStorage: () => Promise<void>;
  /** Takes one entry out of Removidos. */
  forgetRemoved: (id: number) => Promise<void>;
  /** Asks the Daemon to forget the token counts (the usage updates via the stream). */
  clearUsage: () => Promise<void>;
  /** Local AI servers, as the Daemon last checked them. */
  servers: LocalServer[];
  refreshServers: () => Promise<void>;
  /** Resolves to an error message to show next to the field, or null when added. */
  addServer: (url: string) => Promise<string | null>;
  removeServer: (url: string) => Promise<void>;
  /** The open Teste de modelo card. */
  modelTest: ModelTest;
  /** Integrations (ADR-0011); null until the Daemon sends them. */
  settings: SettingsView | null;
  /** Switches the MCP endpoint; resolves to an error message, or null when saved. */
  setMcpLevel: (level: McpLevel) => Promise<string | null>;
  /** Gateway requests and token totals (ADR-0013); null until the Daemon sends them. */
  usage: UsageView | null;
  /** Changes the Gateway's switches; resolves to an error message, or null when saved. */
  /** Saves the in-app update's choice (ADR-0018); resolves with the problem, or null. */
  setUpdates: (patch: { updates: Partial<UpdateSettings> }) => Promise<string | null>;
  /** The update as the Daemon tells it (ADR-0024); null when this Reator can't update itself. */
  updateStatus: UpdateStatus | null;
  /** An update button; a refusal shows as a notice. */
  runUpdate: (command: UpdateCommand) => Promise<void>;
  setLanguageChoice: (choice: LanguageChoice) => Promise<string | null>;
  setGateway: (patch: Partial<GatewaySettings>) => Promise<string | null>;
  setLlamaCpp: (next: LlamaCppSettings) => Promise<string | null>;
  /** A Runtime's context limit (ADR-0017); resolves with the problem, or null when saved. */
  setContextLimit: (
    runtimeId: "ollama" | "lmstudio",
    limit: number | null,
  ) => Promise<string | null>;
  /** The Assistente de memória for a llama.cpp model; throws with the reason in pt-BR. */
  assistant: (q: AssistantQuery) => Promise<AssistantView>;
  /** Before an Ollama or LM Studio load (ADR-0017): whether it fits; null when unknown. */
  loadCheck: (runtimeId: LoadCheckRuntime, modelId: string) => Promise<LoadCheck | null>;
  /**
   * Saves the Runtime's context limit and loads the model (restarting Ollama first: it reads the
   * variable when it starts); resolves with the problem in pt-BR, or null.
   */
  limitAndReload: (
    runtimeId: LoadCheckRuntime,
    limit: number,
    modelId: string,
  ) => Promise<string | null>;
  /** Loads a llama.cpp model with a profile; resolves with the problem, or null. */
  loadWithProfile: (
    runtimeId: string,
    modelId: string,
    profile: ExecutionProfile,
  ) => Promise<string | null>;
}

let localSeq = 0;

/** All UI state and behaviour. Components only render what this returns. */
export function useDashboard(client?: DaemonClient): Dashboard {
  const clientRef = useRef<DaemonClient>(client ?? createDaemonClient());
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [metrics, setMetrics] = useState<Metrics[]>([]);
  const [servers, setServers] = useState<LocalServer[]>([]);
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [usage, setUsage] = useState<UsageView | null>(null);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
  const [storage, setStorage] = useState<StorageView | null>(null);
  const modelTest = useModelTest(clientRef);

  const onMetrics = useCallback((m: Metrics) => {
    setMetrics((prev) => [...prev, m].slice(-MAX_METRICS));
  }, []);

  const pushNotice = useCallback((n: Notice) => {
    setNotices((prev) => [n, ...prev.filter((p) => p.id !== n.id)].slice(0, MAX_NOTICES));
  }, []);

  useEffect(
    () =>
      clientRef.current.connect({
        onSnapshot: setSnapshot,
        onActivity: setEvents,
        onServers: setServers,
        onSettings: (next) => {
          followSettings(next);
          setSettings(next);
        },
        onUsage: setUsage,
        onUpdates: setUpdateStatus,
        onNotice: pushNotice,
        onConnectionChange: setConnected,
        onMetrics,
      }),
    [pushNotice, onMetrics],
  );

  const perform = useCallback(
    async (action: Action) => {
      try {
        await clientRef.current.perform(action);
      } catch (err) {
        // Failed Actions already arrive as notices from the Daemon; show the rest locally.
        // Failed and cancelled Actions already arrive as notices from the Daemon.
        if (
          err instanceof DaemonError &&
          (err.code === "action_failed" || err.code === "cancelled")
        ) {
          return;
        }
        pushNotice({
          id: `local-${++localSeq}`,
          level: "warning",
          runtimeId: action.runtimeId,
          message: err instanceof Error ? err.message : String(err),
          at: new Date().toISOString(),
        });
      }
    },
    [pushNotice],
  );

  // Reads can overlap (a snapshot change while one is on its way): only the newest one counts.
  const storageSeq = useRef(0);
  const refreshStorage = useCallback(async () => {
    const mine = ++storageSeq.current;
    try {
      const view = await clientRef.current.storage();
      if (mine === storageSeq.current) setStorage(view);
    } catch {
      // Not offered or the Daemon is away: the tab says so with null.
    }
  }, []);

  // Armazenamento follows what changes on the disk: models listed, Runtimes on/off, an Ação
  // ending (a delete, a download). The drives' free space is read again every 30 s.
  const diskSignature = JSON.stringify(
    snapshot?.runtimes.map((r) => [
      r.id,
      r.state,
      r.pendingAction?.kind ?? null,
      r.models.map((m) => [m.id, m.sizeBytes, m.loaded !== null]),
    ]) ?? null,
  );
  useEffect(() => {
    if (diskSignature === "null") return;
    void refreshStorage();
  }, [diskSignature, refreshStorage]);
  useEffect(() => {
    const t = setInterval(() => void refreshStorage(), 30_000);
    return () => clearInterval(t);
  }, [refreshStorage]);

  const forgetRemoved = useCallback(
    async (id: number) => {
      try {
        await clientRef.current.forgetRemoved(id);
      } catch {
        // Already gone: the refresh below shows the list as it is.
      }
      await refreshStorage();
    },
    [refreshStorage],
  );

  const dismissNotice = useCallback(
    (id: string) => setNotices((prev) => prev.filter((n) => n.id !== id)),
    [],
  );

  const clearActivity = useCallback(async () => {
    try {
      await clientRef.current.clearActivity();
    } catch (err) {
      pushNotice({
        id: `local-${++localSeq}`,
        level: "warning",
        runtimeId: null,
        message: tr(
          `Não foi possível limpar o histórico: ${err instanceof Error ? err.message : String(err)}`,
          `Couldn't clear the history: ${err instanceof Error ? err.message : String(err)}`,
        ),
        at: new Date().toISOString(),
      });
    }
  }, [pushNotice]);

  const clearUsage = useCallback(async () => {
    try {
      await clientRef.current.clearUsage();
    } catch (err) {
      pushNotice({
        id: `local-${++localSeq}`,
        level: "warning",
        runtimeId: null,
        message: tr(
          `Não foi possível limpar o uso de tokens: ${err instanceof Error ? err.message : String(err)}`,
          `Couldn't clear the token usage: ${err instanceof Error ? err.message : String(err)}`,
        ),
        at: new Date().toISOString(),
      });
    }
  }, [pushNotice]);

  const refreshServers = useCallback(async () => {
    await clientRef.current.refreshServers().catch(() => {});
  }, []);
  const addServer = useCallback(async (url: string) => {
    try {
      await clientRef.current.addServer(url);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }, []);
  const removeServer = useCallback(async (url: string) => {
    await clientRef.current.removeServer(url).catch(() => {});
  }, []);

  const setMcpLevel = useCallback(async (level: McpLevel) => {
    try {
      // The new state arrives through the stream, for every open tab.
      await clientRef.current.saveSettings({ mcp: { level } });
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }, []);

  /** The app's language (ADR-0023), null for the system's; resolves with the problem, or null. */
  const setLanguageChoice = useCallback(async (language: LanguageChoice) => {
    try {
      await clientRef.current.saveSettings({ language });
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }, []);

  /** The in-app update's choice (ADR-0018); resolves with the problem, or null. */
  const setUpdates = useCallback(async (patch: { updates: Partial<UpdateSettings> }) => {
    try {
      await clientRef.current.saveSettings(patch);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }, []);

  const runUpdate = useCallback(
    async (command: UpdateCommand) => {
      try {
        await clientRef.current.update?.(command);
      } catch (err) {
        pushNotice({
          id: `local-${++localSeq}`,
          level: "warning",
          runtimeId: null,
          message: err instanceof Error ? err.message : String(err),
          at: new Date().toISOString(),
        });
      }
    },
    [pushNotice],
  );

  const setGateway = useCallback(async (patch: Partial<GatewaySettings>) => {
    try {
      await clientRef.current.saveSettings({ gateway: patch });
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }, []);

  const setLlamaCpp = useCallback(async (next: LlamaCppSettings) => {
    try {
      await clientRef.current.saveSettings({ llamacpp: next });
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }, []);

  const loadCheck = useCallback(
    (runtimeId: LoadCheckRuntime, modelId: string) =>
      clientRef.current.loadCheck?.(runtimeId, modelId) ?? Promise.resolve(null),
    [],
  );

  const limitAndReload = useCallback(
    async (runtimeId: LoadCheckRuntime, limit: number, modelId: string) => {
      const c = clientRef.current;
      const steps = limitSteps(runtimeId, limit, modelId);
      try {
        await c.saveSettings(steps.settings);
        for (const a of steps.actions) await c.perform(a);
        return null;
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    },
    [],
  );

  const setContextLimit = useCallback(
    async (runtimeId: "ollama" | "lmstudio", limit: number | null) => {
      try {
        await clientRef.current.saveSettings({ context: { [runtimeId]: limit } });
        return null;
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    },
    [],
  );

  const assistant = useCallback((q: AssistantQuery) => {
    const c = clientRef.current;
    if (!c.assistant)
      return Promise.reject(new Error(tr("Assistente indisponível.", "Assistant unavailable.")));
    return c.assistant(q);
  }, []);

  const loadWithProfile = useCallback(
    async (runtimeId: string, modelId: string, profile: ExecutionProfile) => {
      try {
        await clientRef.current.perform({ kind: "load", runtimeId, modelId, profile });
        return null;
      } catch (err) {
        if (err instanceof DaemonError && err.code === "cancelled") return null;
        return err instanceof Error ? err.message : String(err);
      }
    },
    [],
  );

  return {
    settings,
    setLlamaCpp,
    setContextLimit,
    loadCheck,
    limitAndReload,
    assistant,
    loadWithProfile,
    setMcpLevel,
    usage,
    setUpdates,
    updateStatus,
    runUpdate,
    setLanguageChoice,
    setGateway,
    modelTest,
    servers,
    refreshServers,
    addServer,
    removeServer,
    snapshot,
    connected,
    notices,
    events,
    metrics,
    perform,
    dismissNotice,
    clearActivity,
    storage,
    refreshStorage,
    forgetRemoved,
    clearUsage,
  };
}

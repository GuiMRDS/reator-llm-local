import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  ActivityEvent,
  type ActivityKind,
  type Model,
  type ModelTestResult,
  type ModelTestSummary,
  type RuntimeState,
  type RuntimeUsage,
  type RuntimeView,
  formatNumber,
  tr,
} from "@reator-llm-local/shared";
import { LIXEIRA, ofTrash, type TrashWords } from "./trash/index.ts";

/** A file saved by Notepad or PowerShell 5.1 starts with a BOM, which JSON.parse rejects. */
const stripBom = (text: string) => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);

export interface ActivityChange {
  kind: ActivityKind;
  runtimeId: string;
  text: string;
  modelId?: string;
  model?: ActivityEvent["model"];
  bytes?: number | null;
}

const stateVerbs = (): Partial<Record<RuntimeState, string>> => ({
  starting: tr("ligando", "starting"),
  running: tr("ligado", "on"),
  stopping: tr("desligando", "stopping"),
  stopped: tr("desligado", "off"),
  error: tr("em erro", "in error"),
});

function gb(bytes: number | null): string {
  if (bytes === null) return tr("tamanho não informado", "size not reported");
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const digits = v >= 10 || i === 0 ? 0 : 1;
  return `${num(v, digits)} ${units[i]}`;
}

const modelInfo = (
  m: Pick<Model, "family" | "parameterSize" | "quantization" | "kind">,
): ActivityEvent["model"] => ({
  family: m.family,
  parameterSize: m.parameterSize,
  quantization: m.quantization,
  kind: m.kind,
});

/** "42,5" or "42.5", as the current language writes it (ADR-0023). */
const num = formatNumber;

/** A finished Teste de modelo, as the Histórico keeps it: numbers only, never text. */
export interface TestRecord {
  runtimeId: string | null;
  /** Tests on a server that isn't a Runtime. */
  server?: { url: string; name: string };
  modelId: string;
  model?: Pick<Model, "family" | "parameterSize" | "quantization" | "kind"> | null;
  result: ModelTestResult;
}

/** The history line for a finished test; null for a cancelled one (not recorded). */
export function testChange(r: TestRecord): Omit<ActivityEvent, "id" | "at"> | null {
  const { result } = r;
  if (result.outcome === "cancelled") return null;
  const summary: ModelTestSummary = {
    testKind: result.testKind,
    outcome: result.outcome,
    reason: result.reason,
    firstTokenMs: result.firstTokenMs,
    tokensPerSecond: result.tokensPerSecond,
    tokens: result.tokens,
    totalMs: result.totalMs,
    estimated: result.estimated,
    dimensions: result.dimensions,
  };
  const what =
    result.outcome === "failed"
      ? tr("teste falhou", "test failed")
      : result.testKind === "embedding" && result.dimensions !== null
        ? tr(`${num(result.dimensions)} dimensões`, `${num(result.dimensions)} dimensions`)
        : result.tokensPerSecond !== null
          ? `${result.estimated ? "≈ " : ""}${num(result.tokensPerSecond, 1)} tokens/s`
          : tr("respondeu", "answered");
  return {
    kind: "tested",
    runtimeId: r.runtimeId,
    ...(r.server ? { server: r.server } : {}),
    modelId: r.modelId,
    ...(r.model ? { model: modelInfo(r.model) } : {}),
    text: tr(`${r.modelId} testado · ${what}`, `${r.modelId} tested · ${what}`),
    durationMs: result.totalMs,
    test: summary,
  };
}

/** Calls of one client this close together become one "queried" event (ADR-0011). */
export const QUERY_GROUP_MS = 10 * 60_000;
export const CLIENT_NAME_MAX = 64;
export const unknownClient = () => tr("Cliente desconhecido", "Unknown client");

/** The name an MCP client gave itself, safe to show: no control characters, 64 at most. */
export function sanitizeClientName(raw: unknown): string {
  if (typeof raw !== "string") return unknownClient();
  // eslint-disable-next-line no-control-regex
  const clean = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim();
  return clean ? clean.slice(0, CLIENT_NAME_MAX) : unknownClient();
}

/** "Claude Code consultou via MCP · get_status, list_models · 7 chamadas". */
export function queryText(mcp: NonNullable<ActivityEvent["mcp"]>): string {
  const s = mcp.calls === 1 ? "" : "s";
  const calls = tr(`${num(mcp.calls)} chamada${s}`, `${num(mcp.calls)} call${s}`);
  const verb = tr("consultou via MCP", "queried via MCP");
  return `${mcp.client} ${verb} · ${mcp.tools.join(", ")} · ${calls}`;
}

/** One MCP call: who (the name from its `initialize`) and which tool or resource. */
export interface QueryRecord {
  client: string;
  tool: string;
}

/** An Ação or test an agent asked for through MCP (ADR-0012). */
export interface AgentActionRecord {
  client: string;
  tool: string;
  /** In the user's words: "carregar qwen3:8b". */
  action: string;
  runtimeId: string;
  modelId?: string;
}

/** A model deleted from the disk or downloaded again by the user (ADR-0016). */
export interface DiskRecord {
  kind: "deleted" | "pulled" | "recovered";
  /** "recovered": from the Recycle Bin, or downloaded (from Hugging Face or by the Runtime). */
  how?: "recycle" | "download" | "pull";
  runtimeId: string;
  modelId: string;
  model?: Pick<Model, "family" | "parameterSize" | "quantization" | "kind"> | null;
  sizeBytes: number | null;
}

/**
 * "qwen3:8b apagado do disco · 5,2 GB", "qwen3:8b baixado de novo · 5,2 GB",
 * "x.gguf recuperado da Lixeira · 18,6 GB", "x.gguf baixado de novo do Hugging Face · 4,7 GB".
 */
export function diskChange(
  r: DiskRecord,
  trash: TrashWords = LIXEIRA,
): Omit<ActivityEvent, "id" | "at"> {
  const what =
    r.kind === "deleted"
      ? tr("apagado do disco", "deleted from the disk")
      : r.kind === "recovered" && r.how === "recycle"
        ? tr(`recuperado ${ofTrash(trash)}`, `recovered ${ofTrash(trash)}`)
        : r.kind === "recovered" && r.how === "download"
          ? tr("baixado de novo do Hugging Face", "downloaded again from Hugging Face")
          : tr("baixado de novo", "downloaded again");
  return {
    kind: r.kind,
    runtimeId: r.runtimeId,
    modelId: r.modelId,
    ...(r.model ? { model: modelInfo(r.model) } : {}),
    text: `${r.modelId} ${what}${r.sizeBytes === null ? "" : ` · ${gb(r.sizeBytes)}`}`,
    sizeBytes: r.sizeBytes,
  };
}

/** "Claude Code pediu: carregar qwen3:8b". */
export const agentActionText = (client: string, action: string) =>
  tr(`${client} pediu: ${action}`, `${client} asked: ${action}`);

/** What changed between two snapshots, in the user's words. */
export function diffRuntimes(prev: RuntimeView[] | null, next: RuntimeView[]): ActivityChange[] {
  if (!prev) return [];
  const out: ActivityChange[] = [];
  for (const r of next) {
    const p = prev.find((x) => x.id === r.id);
    if (!p) continue;
    const verb = stateVerbs()[r.state];
    if (p.state !== r.state && verb) {
      out.push({
        kind: r.state as ActivityKind,
        runtimeId: r.id,
        // starting → stopped only happens when the user cancels (a failed start ends in error).
        text:
          p.state === "starting" && r.state === "stopped"
            ? tr(`${r.displayName}: inicialização cancelada`, `${r.displayName}: start cancelled`)
            : `${r.displayName} ${verb}`,
      });
    }
    for (const m of r.models) {
      const pm = p.models.find((x) => x.id === m.id);
      if (!pm) continue;
      const base = { runtimeId: r.id, modelId: m.id, model: modelInfo(m) };
      const loadingNow = r.pendingAction?.kind === "load" && r.pendingAction.modelId === m.id;
      const loadingBefore = p.pendingAction?.kind === "load" && p.pendingAction.modelId === m.id;
      if (loadingNow && !loadingBefore) {
        out.push({ ...base, kind: "loading", text: tr(`carregando ${m.id}`, `loading ${m.id}`) });
      }
      if (!pm.loaded && m.loaded) {
        out.push({
          ...base,
          kind: "loaded",
          text: tr(
            `${m.id} carregado · ${gb(m.loaded.totalBytes)}`,
            `${m.id} loaded · ${gb(m.loaded.totalBytes)}`,
          ),
          bytes: m.loaded.totalBytes,
        });
      }
      if (pm.loaded && !m.loaded) {
        out.push({
          ...base,
          kind: "unloaded",
          text: tr(`${m.id} saiu da memória`, `${m.id} left memory`),
        });
      }
      // The load ended without the model in memory: cancelled by the user, or it failed.
      if (loadingBefore && !loadingNow && !pm.loaded && !m.loaded) {
        out.push({
          ...base,
          kind: "unloaded",
          text: tr(`carregamento de ${m.id} interrompido`, `loading of ${m.id} interrupted`),
        });
      }
    }
  }
  return out;
}

/** Where the history survives restarts. */
export interface ActivityState {
  events: ActivityEvent[];
  /**
   * Highest id ever handed out. Kept apart from the events so ids never go back after
   * "Limpar histórico" + restart (the UI's "seen up to" marker relies on that).
   */
  lastId: number;
}

export interface ActivityStore {
  load(): Promise<ActivityState>;
  save(state: ActivityState): Promise<void>;
}

/** JSON file, e.g. %LOCALAPPDATA%\reator-llm-local\activity.json. Written atomically (tmp + rename). */
export function createFileActivityStore(file: string): ActivityStore {
  return {
    async load() {
      try {
        const data = JSON.parse(stripBom(await readFile(file, "utf8"))) as {
          events?: unknown;
          lastId?: unknown;
        } | null;
        const list = Array.isArray(data?.events) ? data.events : [];
        const events = list.flatMap((e) => {
          const parsed = ActivityEvent.safeParse(e);
          return parsed.success ? [parsed.data] : [];
        });
        // Older files have no lastId: the newest event's id is the best we know.
        const saved = typeof data?.lastId === "number" ? data.lastId : 0;
        return { events, lastId: Math.max(saved, ...events.map((e) => e.id), 0) };
      } catch {
        return { events: [], lastId: 0 };
      }
    },
    async save(state) {
      await mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      await writeFile(tmp, JSON.stringify(state, null, 1));
      await rename(tmp, file);
    },
  };
}

export interface ActivityLog {
  /** Loads the saved history. Call once before observing. */
  start(): Promise<void>;
  /** Feed every snapshot's runtimes; changes since the previous one become events. */
  observe(runtimes: RuntimeView[]): void;
  /** Feed every metrics sample: time a loaded model's Runtime is busy counts as "em uso". */
  observeUsage(usage: RuntimeUsage[]): void;
  /** Newest first. */
  list(): ActivityEvent[];
  /** A finished Teste de modelo becomes a "tested" event (cancelled ones are skipped). */
  recordTest(record: TestRecord): void;
  /**
   * An MCP call (ADR-0011). Calls of one client up to 10 min after its last one update that
   * event (same id, moved to the top) instead of adding one per call. Never the arguments.
   */
  recordQuery(record: QueryRecord): void;
  /** An agent asked for an Ação or a test (ADR-0012): one event each, shown in Atividade. */
  recordAgentAction(record: AgentActionRecord): void;
  /** The user deleted a model from the disk or downloaded it again (ADR-0016). */
  recordDisk(record: DiskRecord): void;
  /** Forgets every event (open sessions keep their timers). */
  clear(): void;
  /** Called with the whole list (newest first) after every change. */
  subscribe(listener: (events: ActivityEvent[]) => void): () => void;
  /** Resolves when pending writes are on disk. */
  flush(): Promise<void>;
}

export interface ActivityLogOptions {
  store?: ActivityStore;
  /** Oldest events beyond this are dropped. */
  max?: number;
  now?: () => Date;
  /** What the system calls its trash; default "Lixeira". */
  trash?: TrashWords;
}

/** A Runtime counts as busy above these (GPU for inference, CPU for CPU-only setups). */
const BUSY_GPU = 10;
const BUSY_CPU = 20;
/** Gaps longer than this between samples aren't counted (sleep, daemon paused). */
const MAX_SAMPLE_GAP_MS = 10_000;

export function createActivityLog(opts: ActivityLogOptions = {}): ActivityLog {
  const max = opts.max ?? 200;
  const now = opts.now ?? (() => new Date());
  const listeners = new Set<(events: ActivityEvent[]) => void>();
  let events: ActivityEvent[] = [];
  let prev: RuntimeView[] | null = null;
  let seq = 0;
  let writing: Promise<void> = Promise.resolve();
  let lastUsageAt: number | null = null;

  // Open timers. Keys: runtime id, or "runtime/model".
  const starting = new Map<string, number>();
  const running = new Map<string, number>();
  const loading = new Map<string, number>();
  const inMemory = new Map<string, { since: number; activeMs: number }>();
  const key = (r: string, m: string) => `${r}/${m}`;

  /** Newest past event matching, unless a later one "closes" it. */
  const openSince = (
    match: (e: ActivityEvent) => boolean,
    closes: (e: ActivityEvent) => boolean,
  ) => {
    for (const e of events) {
      if (closes(e)) return null;
      if (match(e)) return Date.parse(e.at);
    }
    return null;
  };

  /** After a restart, timers resume from the saved history when it still matches reality. */
  function seed(runtimes: RuntimeView[], t: number) {
    for (const r of runtimes) {
      if (r.state === "running") {
        const since = openSince(
          (e) => e.runtimeId === r.id && e.kind === "running",
          (e) => e.runtimeId === r.id && (e.kind === "stopped" || e.kind === "error"),
        );
        running.set(r.id, since ?? t);
      }
      for (const m of r.models) {
        if (!m.loaded) continue;
        const since = openSince(
          (e) => e.runtimeId === r.id && e.modelId === m.id && e.kind === "loaded",
          (e) => e.runtimeId === r.id && e.modelId === m.id && e.kind === "unloaded",
        );
        inMemory.set(key(r.id, m.id), { since: since ?? t, activeMs: 0 });
      }
    }
  }

  function enrich(c: ActivityChange, t: number): Omit<ActivityEvent, "id" | "at"> {
    const k = c.modelId ? key(c.runtimeId, c.modelId) : c.runtimeId;
    const take = <V>(map: Map<string, V>) => {
      const v = map.get(k);
      map.delete(k);
      return v;
    };
    switch (c.kind) {
      case "starting":
        starting.set(k, t);
        return c;
      case "running": {
        const s = take(starting);
        running.set(k, t);
        return { ...c, durationMs: s === undefined ? null : t - s };
      }
      case "stopped":
      case "error": {
        starting.delete(k);
        const s = take(running);
        return { ...c, durationMs: s === undefined ? null : t - s };
      }
      case "loading":
        loading.set(k, t);
        return c;
      case "loaded": {
        const s = take(loading);
        inMemory.set(k, { since: t, activeMs: 0 });
        return { ...c, durationMs: s === undefined ? null : t - s };
      }
      case "unloaded": {
        loading.delete(k);
        const s = take(inMemory);
        return {
          ...c,
          durationMs: s === undefined ? null : t - s.since,
          activeMs: s === undefined ? null : Math.min(s.activeMs, t - s.since),
        };
      }
      default:
        return c;
    }
  }

  function publish() {
    const snapshot = events;
    if (opts.store) {
      const store = opts.store;
      // Writes run one after another; a failed write doesn't block the next ones.
      const lastId = seq;
      writing = writing.then(() => store.save({ events: snapshot, lastId })).catch(() => {});
    }
    for (const l of listeners) {
      try {
        l(snapshot);
      } catch {
        /* a broken listener must not stop the log */
      }
    }
  }

  return {
    async start() {
      const saved = (await opts.store?.load()) ?? { events: [], lastId: 0 };
      events = saved.events.slice(0, max);
      seq = Math.max(saved.lastId, ...events.map((e) => e.id), 0);
    },
    observe(runtimes) {
      const t = now().getTime();
      if (prev === null) seed(runtimes, t);
      const changes = diffRuntimes(prev, runtimes);
      prev = runtimes;
      if (!changes.length) return;
      const at = new Date(t).toISOString();
      const fresh = changes.map((c) => ({ ...enrich(c, t), id: ++seq, at })).reverse();
      events = [...fresh, ...events].slice(0, max);
      publish();
    },
    observeUsage(usage) {
      const t = now().getTime();
      const gap = lastUsageAt === null ? 0 : t - lastUsageAt;
      lastUsageAt = t;
      if (gap <= 0 || gap > MAX_SAMPLE_GAP_MS) return;
      for (const u of usage) {
        const busy = (u.gpuPercent ?? 0) >= BUSY_GPU || u.cpuPercent >= BUSY_CPU;
        if (!busy) continue;
        // Busy time can't be split between models of one Runtime: each loaded one gets it.
        for (const [k, s] of inMemory) if (k.startsWith(`${u.runtimeId}/`)) s.activeMs += gap;
      }
    },
    recordTest(record) {
      const change = testChange(record);
      if (!change) return;
      const at = now().toISOString();
      events = [{ ...change, id: ++seq, at }, ...events].slice(0, max);
      publish();
    },
    recordQuery(record) {
      const t = now().getTime();
      const at = new Date(t).toISOString();
      const client = sanitizeClientName(record.client);
      const open = events.find((e) => e.kind === "queried" && e.mcp?.client === client);
      if (open?.mcp && t - Date.parse(open.at) <= QUERY_GROUP_MS) {
        const mcp = {
          ...open.mcp,
          tools: open.mcp.tools.includes(record.tool)
            ? open.mcp.tools
            : [...open.mcp.tools, record.tool],
          calls: open.mcp.calls + 1,
        };
        const updated: ActivityEvent = { ...open, at, mcp, text: queryText(mcp) };
        events = [updated, ...events.filter((e) => e !== open)];
      } else {
        const mcp = { client, tools: [record.tool], calls: 1, since: at };
        const fresh: ActivityEvent = {
          id: ++seq,
          at,
          kind: "queried",
          runtimeId: null,
          text: queryText(mcp),
          mcp,
        };
        events = [fresh, ...events].slice(0, max);
      }
      publish();
    },
    recordDisk(record) {
      const at = now().toISOString();
      events = [{ ...diskChange(record, opts.trash), id: ++seq, at }, ...events].slice(0, max);
      publish();
    },
    recordAgentAction(record) {
      const client = sanitizeClientName(record.client);
      const event: ActivityEvent = {
        id: ++seq,
        at: now().toISOString(),
        kind: "agent_action",
        runtimeId: record.runtimeId,
        ...(record.modelId ? { modelId: record.modelId } : {}),
        text: agentActionText(client, record.action),
        agent: { client, tool: record.tool, action: record.action },
      };
      events = [event, ...events].slice(0, max);
      publish();
    },
    list: () => events,
    clear() {
      events = [];
      publish();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    flush: () => writing,
  };
}

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  UsageDay,
  UsageRecord,
  type GatewayApi,
  type LiveRequest,
  type UsageOutcome,
  type UsageView,
} from "@reator-llm-local/shared";

/**
 * What agents spent through the Gateway (ADR-0013): one record per request, totals per day.
 * Numbers only: nothing here ever holds the text of a request or an answer.
 */

export interface UsageState {
  records: UsageRecord[];
  days: UsageDay[];
  lastId: number;
}

export interface UsageStore {
  load(): Promise<UsageState>;
  save(state: UsageState): Promise<void>;
}

const EMPTY: UsageState = { records: [], days: [], lastId: 0 };

/** usage.json, written atomically. Broken entries are skipped; a broken file starts empty. */
export function createFileUsageStore(file: string): UsageStore {
  return {
    async load() {
      try {
        const text = await readFile(file, "utf8");
        const data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as {
          records?: unknown;
          days?: unknown;
          lastId?: unknown;
        } | null;
        const pick = <T>(
          list: unknown,
          schema: { safeParse(v: unknown): { success: boolean; data?: T } },
        ) =>
          (Array.isArray(list) ? list : []).flatMap((x) => {
            const r = schema.safeParse(x);
            return r.success ? [r.data as T] : [];
          });
        const records = pick<UsageRecord>(data?.records, UsageRecord);
        const days = pick<UsageDay>(data?.days, UsageDay);
        const saved = typeof data?.lastId === "number" ? data.lastId : 0;
        return { records, days, lastId: Math.max(saved, ...records.map((r) => r.id), 0) };
      } catch {
        return { ...EMPTY };
      }
    },
    async save(state) {
      await mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      await writeFile(tmp, JSON.stringify(state));
      await rename(tmp, file);
    },
  };
}

export function createMemoryUsageStore(initial: UsageState = EMPTY): UsageStore & {
  saved: UsageState;
} {
  const store = {
    saved: initial,
    load: () => Promise.resolve(store.saved),
    save: (s: UsageState) => {
      store.saved = s;
      return Promise.resolve();
    },
  };
  return store;
}

/** A request on its way: the Gateway reports what it sees, then how it ended. */
export interface LiveHandle {
  readonly id: number;
  /** The first generated token (or chunk) arrived. */
  firstToken(): void;
  /** Output tokens so far (counted chunks while streaming). */
  progress(outputTokens: number): void;
  finish(end: UsageEnd): UsageRecord;
}

export interface UsageStart {
  agent: string;
  runtimeId: string;
  modelId: string;
  api: GatewayApi;
  kind: "chat" | "embedding";
}

export interface UsageEnd {
  outcome: UsageOutcome;
  status: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  /** True when outputTokens was counted from chunks, not told by the Runtime. */
  estimated: boolean;
  /** Generation time the Runtime reported (Ollama's eval_duration), for tokens/s. */
  generationMs?: number | null;
}

export interface UsageLog {
  start(): Promise<void>;
  begin(start: UsageStart): LiveHandle;
  view(): UsageView;
  /** Every kept record, newest first (7 days, at most 5,000). */
  records(): UsageRecord[];
  /** Daily totals, oldest first (90 days). */
  days(): UsageDay[];
  subscribe(listener: (view: UsageView) => void): () => void;
  /** Forgets every record and daily total (requests running now still finish and count). */
  clear(): Promise<void>;
  /** Writes what is pending; call before exiting. */
  flush(): Promise<void>;
}

export interface UsageLogOptions {
  store?: UsageStore;
  now?: () => number;
  maxRecords?: number;
  recordDays?: number;
  totalDays?: number;
  /** Live progress is published at most this often. */
  throttleMs?: number;
  /** Records are saved this long after the last change. */
  saveDelayMs?: number;
}

const DAY_MS = 24 * 60 * 60_000;

/** The local calendar day, YYYY-MM-DD. */
export function localDay(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export function createUsageLog(opts: UsageLogOptions = {}): UsageLog {
  const now = opts.now ?? Date.now;
  const maxRecords = opts.maxRecords ?? 5_000;
  const recordDays = opts.recordDays ?? 7;
  const totalDays = opts.totalDays ?? 90;
  const throttleMs = opts.throttleMs ?? 500;
  const saveDelayMs = opts.saveDelayMs ?? 1_000;
  const listeners = new Set<(view: UsageView) => void>();

  let records: UsageRecord[] = [];
  let days: UsageDay[] = [];
  let seq = 0;
  interface Live extends LiveRequest {
    startedMs: number;
    firstMs: number | null;
  }
  const live = new Map<number, Live>();

  let publishTimer: ReturnType<typeof setTimeout> | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let writing: Promise<void> = Promise.resolve();

  const prune = () => {
    const t = now();
    const oldestRecord = t - recordDays * DAY_MS;
    records = records.filter((r) => Date.parse(r.at) >= oldestRecord).slice(0, maxRecords);
    const oldestDay = localDay(t - (totalDays - 1) * DAY_MS);
    days = days.filter((d) => d.day >= oldestDay);
  };

  const view = (): UsageView => ({
    live: [...live.values()].map(({ startedMs: _s, firstMs: _f, ...l }) => l),
    recent: records.slice(0, 50),
    days: [...days],
  });

  const publishNow = () => {
    if (publishTimer) clearTimeout(publishTimer);
    publishTimer = null;
    const v = view();
    for (const l of listeners) {
      try {
        l(v);
      } catch {
        /* a broken listener must not stop the log */
      }
    }
  };
  const publishSoon = () => {
    if (publishTimer) return;
    publishTimer = setTimeout(publishNow, throttleMs);
    publishTimer.unref?.();
  };

  const save = () => {
    const store = opts.store;
    if (!store) return Promise.resolve();
    const state: UsageState = { records, days, lastId: seq };
    writing = writing.then(() => store.save(state)).catch(() => {});
    return writing;
  };
  const saveSoon = () => {
    if (!opts.store) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void save();
    }, saveDelayMs);
    saveTimer.unref?.();
  };

  const addToDay = (r: UsageRecord) => {
    const day = localDay(Date.parse(r.at));
    let d = days.find(
      (x) =>
        x.day === day &&
        x.agent === r.agent &&
        x.runtimeId === r.runtimeId &&
        x.modelId === r.modelId,
    );
    if (!d) {
      d = {
        day,
        agent: r.agent,
        runtimeId: r.runtimeId,
        modelId: r.modelId,
        requests: 0,
        inputTokens: 0,
        outputTokens: 0,
        durationMs: 0,
      };
      days.push(d);
    }
    d.requests += 1;
    d.inputTokens += r.inputTokens ?? 0;
    d.outputTokens += r.outputTokens ?? 0;
    d.durationMs += r.durationMs;
  };

  return {
    async start() {
      const saved = (await opts.store?.load()) ?? EMPTY;
      records = [...saved.records].sort((a, b) => b.id - a.id);
      days = [...saved.days];
      seq = Math.max(saved.lastId, ...records.map((r) => r.id), 0);
      prune();
    },

    begin(start) {
      const id = ++seq;
      const startedMs = now();
      const entry: Live = {
        id,
        at: new Date(startedMs).toISOString(),
        agent: start.agent,
        runtimeId: start.runtimeId,
        modelId: start.modelId,
        api: start.api,
        outputTokens: 0,
        firstTokenMs: null,
        tokensPerSecond: null,
        startedMs,
        firstMs: null,
      };
      live.set(id, entry);
      publishNow();
      let done: UsageRecord | null = null;
      return {
        id,
        firstToken() {
          if (entry.firstMs !== null) return;
          entry.firstMs = now();
          entry.firstTokenMs = entry.firstMs - startedMs;
          publishSoon();
        },
        progress(outputTokens) {
          entry.outputTokens = outputTokens;
          if (entry.firstMs !== null) {
            const s = (now() - entry.firstMs) / 1000;
            entry.tokensPerSecond = s > 0.2 ? round1(outputTokens / s) : null;
          }
          publishSoon();
        },
        finish(end) {
          if (done) return done;
          live.delete(id);
          const endMs = now();
          const genMs = end.generationMs ?? (entry.firstMs !== null ? endMs - entry.firstMs : null);
          const out = end.outputTokens;
          const record: UsageRecord = {
            id,
            at: entry.at,
            agent: start.agent,
            runtimeId: start.runtimeId,
            modelId: start.modelId,
            api: start.api,
            kind: start.kind,
            inputTokens: end.inputTokens,
            outputTokens: out,
            firstTokenMs: entry.firstTokenMs,
            tokensPerSecond:
              start.kind === "chat" && out !== null && out > 0 && genMs !== null && genMs > 0
                ? round1(out / (genMs / 1000))
                : null,
            durationMs: endMs - startedMs,
            estimated: end.estimated,
            outcome: end.outcome,
            status: end.status,
          };
          records = [record, ...records];
          addToDay(record);
          prune();
          done = record;
          publishNow();
          saveSoon();
          return record;
        },
      };
    },

    view,
    records: () => records,
    days: () => days,

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async clear() {
      records = [];
      days = [];
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = null;
      publishNow();
      await save();
    },

    async flush() {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
        await save();
      }
      await writing;
    },
  };
}

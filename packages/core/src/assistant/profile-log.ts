import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { ExecutionProfile, type MeasuredProfile } from "@reator-llm-local/shared";

/**
 * What each profile did on this machine (profiles.json, ADR-0015): loaded or failed, and the
 * tokens/s of its latest Teste de modelo. Keyed by the model file (name + size + mtime: a new
 * download is a new model) and by the machine (GPU + VRAM + RAM: a new card is a new machine).
 */

const Entry = z.object({
  file: z.string(),
  machine: z.string(),
  profile: ExecutionProfile,
  outcome: z.enum(["ok", "failed"]),
  error: z.string().nullable(),
  /** What the Assistente estimated, to correct later estimates by what was measured. */
  estimatedTps: z.number().nullable(),
  tokensPerSecond: z.number().nullable(),
  /**
   * Picked by the user in the Assistente (ADR-0017). Entries before it lack the flag: their
   * 8k context came from the old default, not from the user, so they don't count as a choice.
   */
  chosen: z.boolean().default(false),
  at: z.string(),
});
type Entry = z.infer<typeof Entry>;

const MAX_ENTRIES = 300;

export interface FileIdentity {
  name: string;
  sizeBytes: number;
  mtimeMs: number;
}

export interface MachineIdentity {
  gpuName: string | null;
  vramTotalBytes: number | null;
  ramTotalBytes: number;
}

export const fileKey = (f: FileIdentity) => `${f.name}|${f.sizeBytes}|${Math.round(f.mtimeMs)}`;
/** Kept in profiles.json: "sem GPU" is part of the key, not a text to translate. */
export const machineKey = (m: MachineIdentity) =>
  `${m.gpuName ?? "sem GPU"}|${m.vramTotalBytes ?? 0}|${Math.round(m.ramTotalBytes / 2 ** 30)}`;

const sameProfile = (a: ExecutionProfile, b: ExecutionProfile) =>
  a.gpuLayers === b.gpuLayers &&
  a.cpuMoeLayers === b.cpuMoeLayers &&
  a.contextSize === b.contextSize &&
  a.kvCache === b.kvCache;

export interface ProfileLog {
  start(): Promise<void>;
  /** A load with this profile ended: it served the model, or it failed with this error. */
  recordLoad(
    file: string,
    machine: string,
    profile: ExecutionProfile,
    outcome: { ok: true; estimatedTps: number | null } | { ok: false; error: string },
    /** The user picked this profile in the Assistente. */
    chosen?: boolean,
  ): Promise<void>;
  /** A Teste de modelo measured this profile. */
  recordSpeed(file: string, machine: string, profile: ExecutionProfile, tps: number): Promise<void>;
  measured(file: string, machine: string, profile: ExecutionProfile): MeasuredProfile | null;
  /** The newest profile that loaded this model on this machine. */
  lastWorking(file: string, machine: string): ExecutionProfile | null;
  /** The newest profile the user picked in the Assistente that loaded (ADR-0017). */
  lastChosen(file: string, machine: string): ExecutionProfile | null;
  /**
   * Measured / estimated tokens/s on this machine (median of its tests), so the speed model
   * learns the machine; null without measurements.
   */
  speedFactor(machine: string): number | null;
}

export function createProfileLog(store: {
  load(): Promise<unknown>;
  save(data: unknown): Promise<void>;
}): ProfileLog {
  let entries: Entry[] = [];
  const find = (file: string, machine: string, p: ExecutionProfile) =>
    entries.find((e) => e.file === file && e.machine === machine && sameProfile(e.profile, p));
  const persist = () => store.save(entries);
  const upsert = (e: Entry) => {
    entries = [e, ...entries.filter((x) => x !== find(e.file, e.machine, e.profile))].slice(
      0,
      MAX_ENTRIES,
    );
  };

  return {
    async start() {
      const parsed = z.array(Entry).safeParse(await store.load().catch(() => []));
      entries = parsed.success ? parsed.data : [];
    },
    recordLoad(file, machine, profile, outcome, chosen = false) {
      const old = find(file, machine, profile);
      upsert({
        file,
        machine,
        profile,
        outcome: outcome.ok ? "ok" : "failed",
        error: outcome.ok ? null : outcome.error,
        estimatedTps: outcome.ok ? outcome.estimatedTps : (old?.estimatedTps ?? null),
        tokensPerSecond: outcome.ok ? (old?.tokensPerSecond ?? null) : null,
        chosen: chosen || (old?.chosen ?? false),
        at: new Date().toISOString(),
      });
      return persist();
    },
    recordSpeed(file, machine, profile, tps) {
      const old = find(file, machine, profile);
      upsert({
        file,
        machine,
        profile,
        outcome: "ok",
        error: null,
        estimatedTps: old?.estimatedTps ?? null,
        tokensPerSecond: tps,
        chosen: old?.chosen ?? false,
        at: new Date().toISOString(),
      });
      return persist();
    },
    measured(file, machine, profile) {
      const e = find(file, machine, profile);
      return e
        ? { outcome: e.outcome, tokensPerSecond: e.tokensPerSecond, error: e.error, at: e.at }
        : null;
    },
    lastWorking(file, machine) {
      return (
        entries.find((e) => e.file === file && e.machine === machine && e.outcome === "ok")
          ?.profile ?? null
      );
    },
    lastChosen(file, machine) {
      return (
        entries.find(
          (e) => e.file === file && e.machine === machine && e.outcome === "ok" && e.chosen,
        )?.profile ?? null
      );
    },
    speedFactor(machine) {
      const ratios = entries
        .filter((e) => e.machine === machine && e.tokensPerSecond && e.estimatedTps)
        .map((e) => e.tokensPerSecond! / e.estimatedTps!)
        .sort((a, b) => a - b);
      if (ratios.length === 0) return null;
      // Clamped: one odd test must not make every estimate absurd.
      return Math.min(4, Math.max(0.25, ratios[Math.floor(ratios.length / 2)]!));
    },
  };
}

/** profiles.json in the data folder, written atomically. */
export function createFileProfileStore(file: string) {
  return {
    async load(): Promise<unknown> {
      try {
        const text = await readFile(file, "utf8");
        return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as unknown;
      } catch {
        return [];
      }
    },
    async save(data: unknown) {
      await mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      await writeFile(tmp, JSON.stringify(data, null, 1));
      await rename(tmp, file);
    },
  };
}

export function createMemoryProfileStore(initial: unknown = []) {
  let data = initial;
  return {
    load: () => Promise.resolve(data),
    save: (d: unknown) => {
      data = d;
      return Promise.resolve();
    },
  };
}

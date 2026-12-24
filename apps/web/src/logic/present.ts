import {
  formatNumber,
  tr,
  type Model,
  type ModelKind,
  type RuntimeState,
  type RuntimeView,
} from "@reator-llm-local/shared";

/** Pure presentation rules, shared by any visual design. */

export const stateLabel: Record<RuntimeState, string> = {
  get not_installed() {
    return tr("Não instalado", "Not installed");
  },
  get stopped() {
    return tr("Desligado", "Off");
  },
  get starting() {
    return tr("Ligando…", "Starting…");
  },
  get running() {
    return tr("Ligado", "On");
  },
  get stopping() {
    return tr("Desligando…", "Stopping…");
  },
  get error() {
    return tr("Erro", "Error");
  },
};

export const kindLabel: Record<ModelKind, string> = {
  chat: "Chat",
  embedding: "Embedding",
  unknown: "—",
};

export interface RuntimeControls {
  canStart: boolean;
  canStop: boolean;
  busy: boolean;
  canCancel: boolean;
}

export function runtimeControls(r: RuntimeView): RuntimeControls {
  const busy = r.pendingAction !== null;
  return {
    busy,
    // A process-per-model Runtime (llama.cpp) switches on by loading a model.
    canStart: !r.processPerModel && !busy && (r.state === "stopped" || r.state === "error"),
    // A system service is the system's to switch off (ADR-0019).
    canStop: !busy && r.state === "running" && !r.service,
    // "Cancelar" exists only while the Runtime is being switched on.
    canCancel: r.pendingAction?.kind === "start",
  };
}

export interface ModelControls {
  loaded: boolean;
  canLoad: boolean;
  canUnload: boolean;
  /** Teste de modelo: only on a loaded model, with the Runtime free (ADR-0010). */
  canTest: boolean;
  /** Why "Testar" is off, when it is. */
  testHint: string | null;
  /** "loading" / "unloading" / "testing" while something runs on this Model. */
  pending: "loading" | "unloading" | "testing" | null;
}

export function modelControls(r: RuntimeView, m: Model): ModelControls {
  const free = r.pendingAction === null;
  const running = r.state === "running" && free;
  const p = r.pendingAction?.modelId === m.id ? r.pendingAction.kind : null;
  const canTest = running && m.loaded !== null;
  // llama.cpp: loading starts the model's own process, so it works while "Desligado" too.
  const canLoadHere = r.processPerModel
    ? free && r.state !== "not_installed" && r.state !== "stopping"
    : running;
  return {
    loaded: m.loaded !== null,
    canLoad: canLoadHere && m.loaded === null,
    canUnload: canTest,
    canTest,
    testHint: canTest
      ? null
      : m.loaded === null
        ? tr("Carregue o modelo para testar.", "Load the model to test it.")
        : tr("Aguarde a operação em andamento.", "Wait for the operation in progress."),
    pending:
      p === "load" ? "loading" : p === "unload" ? "unloading" : p === "test" ? "testing" : null,
  };
}

/** What a row of the Biblioteca local offers now: only the buttons that work. */
export type RowAction = "load" | "test" | "unload" | "cancel";

export interface RowView {
  /** Buttons in order; a busy Runtime keeps them, disabled, so the row doesn't jump. */
  actions: RowAction[];
  /** Shown instead of buttons when none can work (the Runtime is off). */
  hint: string | null;
  /** The memory column: null shows a quiet "—" (not in memory, nothing happening). */
  memory: { text: string; busy: boolean; share: number } | null;
}

export function rowView(r: RuntimeView, m: Model, c = modelControls(r, m)): RowView {
  const memory =
    c.pending === "loading"
      ? { text: tr("carregando…", "loading…"), busy: true, share: 0 }
      : c.pending === "unloading"
        ? { text: tr("descarregando…", "unloading…"), busy: true, share: 0 }
        : c.loaded
          ? {
              text: c.pending === "testing" ? tr("testando…", "testing…") : (memoryLabel(m) ?? ""),
              busy: false,
              // Share of the GPU budget (8 GB card on the reference machine), never invisible.
              share: m.loaded?.totalBytes
                ? Math.min(1, Math.max(0.06, m.loaded.totalBytes / 8.6e9))
                : 0.06,
            }
          : null;
  if (c.pending === "loading") return { actions: ["cancel"], hint: null, memory };
  if (c.pending === "unloading") return { actions: [], hint: null, memory };
  if (c.loaded) return { actions: ["test", "unload"], hint: null, memory };
  if (r.state === "not_installed") {
    return {
      actions: [],
      hint: tr(`${r.displayName} não encontrado.`, `${r.displayName} not found.`),
      memory,
    };
  }
  // llama.cpp loads while "Desligado": each model starts its own process.
  const reachable = r.processPerModel || r.state === "running" || r.state === "starting";
  if (!reachable)
    return {
      actions: [],
      hint: tr(`Ligue o ${r.displayName}.`, `Start ${r.displayName}.`),
      memory,
    };
  return { actions: ["load"], hint: null, memory };
}

/** "8.2B" → "8,2B" in Portuguese: the decimal comma the rest of the screen uses. */
const localSize = (v: string) => tr(v.replace(/^(\d+)\.(\d+)/, "$1,$2"), v);

/** The line under a model's name: "Ollama · qwen3 · 8,2B · Q4_K_M". */
export function modelDetails(r: RuntimeView, m: Model): string {
  return [r.displayName, m.family, m.parameterSize && localSize(m.parameterSize), m.quantization]
    .filter((x): x is string => Boolean(x))
    .join(" · ");
}

/** A number as the app's language writes it: "5,2" and "164.716", or "5.2" and "164,716". */
export const fmtNum = formatNumber;

export function formatBytes(bytes: number | null): string {
  if (bytes === null) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${fmtNum(v, v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export function memoryLabel(m: Model): string | null {
  const l = m.loaded;
  if (!l) return null;
  // The context it runs with, when the Runtime says (ADR-0017).
  const ctx = l.contextLength
    ? tr(` · contexto ${fmtNum(l.contextLength)}`, ` · context ${fmtNum(l.contextLength)}`)
    : "";
  if (l.vramBytes !== null && l.ramBytes !== null) {
    return `${formatBytes(l.vramBytes)} VRAM · ${formatBytes(l.ramBytes)} RAM${ctx}`;
  }
  return (
    (l.totalBytes !== null
      ? formatBytes(l.totalBytes)
      : tr("memória não informada", "memory not reported")) + ctx
  );
}

/** Bytes held by a Runtime's loaded instances. */
export function loadedBytes(r: RuntimeView): number {
  return r.models.reduce((sum, m) => sum + (m.loaded?.totalBytes ?? 0), 0);
}

/** 0..1 share of the machine's RAM held by a Runtime's models (the Reator gauge). */
export function gaugeFraction(r: RuntimeView, totalRamBytes: number): number {
  return totalRamBytes > 0 ? Math.min(1, loadedBytes(r) / totalRamBytes) : 0;
}

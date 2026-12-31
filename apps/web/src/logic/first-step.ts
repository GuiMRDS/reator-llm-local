// What to do next while the Reator has no model to show: one step at a time, decided by the
// situation and never by "first time", so whoever deletes every model sees the way back too.
import { OllamaModelName, type RuntimeView, type Snapshot } from "@reator-llm-local/shared";
import { pullsNow, type PullNow } from "./storage.ts";

/**
 * The first model offered: small enough for most machines, to see everything working. The size
 * is written here (sum of the layers in Ollama's registry) because the Reator never asks the
 * registry: for any other name it is only known once the download starts (ADR-0016).
 */
export const SUGGESTED_MODEL = { id: "qwen3:1.7b", sizeBytes: 1_359_293_455 };

export const OLLAMA_LIBRARY = "https://ollama.com/library";

/** Where each Runtime is installed from: the Reator shows the way and never installs. */
export const OFFICIAL_SITES: Record<string, string> = {
  ollama: "https://ollama.com/download",
  lmstudio: "https://lmstudio.ai/download",
  llamacpp: "https://github.com/ggml-org/llama.cpp",
};

export type FirstStep =
  | { kind: "install"; runtimes: RuntimeView[] }
  | { kind: "start"; runtime: RuntimeView }
  | { kind: "download"; runtime: RuntimeView }
  | { kind: "downloading"; pull: PullNow }
  /** Only LM Studio or llama.cpp: their models come from outside the Reator. */
  | { kind: "elsewhere"; runtimes: RuntimeView[] };

/** The next step, or null when there is any model: then the list speaks for itself. */
export function firstStep(snapshot: Snapshot): FirstStep | null {
  const { runtimes } = snapshot;
  if (!runtimes.length || runtimes.some((r) => r.models.length)) return null;
  const pull = pullsNow(snapshot)[0];
  if (pull) return { kind: "downloading", pull };
  const installed = runtimes.filter((r) => r.state !== "not_installed");
  if (!installed.length) return { kind: "install", runtimes };
  const ollama = installed.find((r) => r.id === "ollama");
  if (!ollama) return { kind: "elsewhere", runtimes: installed };
  return { kind: ollama.state === "running" ? "download" : "start", runtime: ollama };
}

/** The name to download, trimmed, or null when Ollama wouldn't accept it. */
export function modelToDownload(typed: string): string | null {
  const name = OllamaModelName.safeParse(typed.trim());
  return name.success ? name.data : null;
}

/**
 * Pure rules for the "Agentes" tab (ADR-0013): token totals of the Gateway, and what each
 * agent needs to use a local model through it.
 */
import type { LiveRequest, Snapshot, UsageDay, UsageRecord } from "@reator-llm-local/shared";
import type { ClientConfig } from "./integrations.ts";
import { fmtNum } from "./present.ts";

export interface TokenTotals {
  requests: number;
  inputTokens: number;
  outputTokens: number;
}
export interface AgentTotals extends TokenTotals {
  agent: string;
}
export interface ModelTotals extends TokenTotals {
  runtimeId: string;
  modelId: string;
}

const zero = (): TokenTotals => ({ requests: 0, inputTokens: 0, outputTokens: 0 });
const add = (t: TokenTotals, d: UsageDay) => {
  t.requests += d.requests;
  t.inputTokens += d.inputTokens;
  t.outputTokens += d.outputTokens;
};
const most = (a: TokenTotals, b: TokenTotals) =>
  b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens);

/** The local day, YYYY-MM-DD, as the Daemon writes it. */
export function localDay(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Today and the last 7 days, and the 7 days by agent and by model (most tokens first). */
export function tokenTotals(days: UsageDay[], now = Date.now()) {
  const today = localDay(now);
  const weekStart = localDay(now - 6 * 24 * 3600_000);
  const totals = { today: zero(), week: zero() };
  const agents = new Map<string, AgentTotals>();
  const models = new Map<string, ModelTotals>();
  for (const d of days) {
    if (d.day < weekStart) continue;
    add(totals.week, d);
    if (d.day === today) add(totals.today, d);
    const a = agents.get(d.agent) ?? { agent: d.agent, ...zero() };
    add(a, d);
    agents.set(d.agent, a);
    const key = `${d.runtimeId}/${d.modelId}`;
    const m = models.get(key) ?? { runtimeId: d.runtimeId, modelId: d.modelId, ...zero() };
    add(m, d);
    models.set(key, m);
  }
  return {
    ...totals,
    byAgent: [...agents.values()].sort(most),
    byModel: [...models.values()].sort(most),
  };
}

/** "164.716" or "≈ 32" when the Runtime didn't count; "—" when unknown. */
export function fmtTokens(n: number | null, estimated = false): string {
  if (n === null) return "—";
  return `${estimated ? "≈ " : ""}${fmtNum(n)}`;
}

/** "1,2 mil" / "3,4 mi" for the big totals. */
export function fmtCompact(n: number): string {
  if (n < 10_000) return fmtNum(n);
  if (n < 1_000_000) return `${fmtNum(n / 1000, 1)} mil`;
  return `${fmtNum(n / 1_000_000, 1)} mi`;
}

export const OUTCOME_TEXT: Record<UsageRecord["outcome"], string> = {
  ok: "ok",
  error: "erro",
  cancelled: "cancelado",
};

export const API_TEXT: Record<UsageRecord["api"], string> = {
  ollama: "Ollama",
  openai: "OpenAI",
  anthropic: "Anthropic",
};

/** "1 pedido em andamento" / "Nenhum pedido em andamento". */
export function liveLabel(count: number): string {
  return count === 0
    ? "Nenhum pedido em andamento"
    : `${count} pedido${count === 1 ? "" : "s"} em andamento`;
}

/**
 * The ready-to-paste Gateway config of each agent (ADR-0013). The "API key" is the agent's
 * name in the Reator: a label, not a secret. `model` is a model of that Runtime.
 */
export function gatewayConfigs(
  gatewayUrl: string,
  runtimeId: string,
  model: string,
): ClientConfig[] {
  const base = `${gatewayUrl}/${runtimeId}`;
  const v1 = `${base}/v1`;
  return [
    {
      id: "gw-claude-code",
      name: "Claude Code",
      where: "No PowerShell, antes de abrir o claude",
      snippets: [
        {
          label: "Terminal",
          text: [
            `$env:ANTHROPIC_BASE_URL = "${base}"`,
            `$env:ANTHROPIC_AUTH_TOKEN = "claude-code"`,
            `claude --model ${model}`,
          ].join("\n"),
        },
      ],
      note: "Usa a API da Anthropic do Runtime (Ollama 0.14 ou mais novo). Escolha um modelo com suporte a ferramentas e contexto grande.",
    },
    {
      id: "gw-opencode",
      name: "OpenCode",
      where: "opencode.json, na pasta do projeto ou em ~/.config/opencode",
      snippets: [
        {
          label: "Arquivo",
          text: JSON.stringify(
            {
              $schema: "https://opencode.ai/config.json",
              provider: {
                reator: {
                  npm: "@ai-sdk/openai-compatible",
                  name: "Reator",
                  options: { baseURL: v1, apiKey: "opencode" },
                  models: { [model]: { name: model } },
                },
              },
              model: `reator/${model}`,
            },
            null,
            2,
          ),
        },
      ],
      note: null,
    },
    {
      id: "gw-aider",
      name: "Aider",
      where: "No terminal, na pasta do projeto",
      snippets: [
        {
          label: "Terminal",
          text: `aider --openai-api-base ${v1} --openai-api-key aider --model openai/${model}`,
        },
      ],
      note: null,
    },
    {
      id: "gw-continue",
      name: "Continue",
      where: "~/.continue/config.yaml, em models",
      snippets: [
        {
          label: "Arquivo",
          text: [
            "models:",
            `  - name: ${model} (Reator)`,
            "    provider: openai",
            `    model: ${model}`,
            `    apiBase: ${v1}`,
            "    apiKey: continue",
          ].join("\n"),
        },
      ],
      note: null,
    },
    {
      id: "gw-cline",
      name: "Cline",
      where: "Configurações do Cline › API Provider: OpenAI Compatible",
      snippets: [
        { label: "Base URL", text: v1 },
        { label: "API Key", text: "cline" },
        { label: "Model ID", text: model },
      ],
      note: null,
    },
    {
      id: "gw-other",
      name: "Outro",
      where: "Qualquer agente que aceite um endereço base",
      snippets: [
        { label: "OpenAI", text: v1 },
        { label: "Ollama", text: base },
        { label: "Anthropic", text: base },
        { label: "API key", text: "o nome do agente" },
      ],
      note: "A API key vira o nome do agente no Reator: não é senha e não é conferida. O Cursor não usa o Gateway: ele só alcança modelos por um endereço público.",
    },
  ];
}

/** Agents using a model through the Gateway now ("llama3" and "llama3:latest" are one). */
export function agentsOn(live: LiveRequest[], runtimeId: string, modelId: string): string[] {
  const full = (m: string) => (runtimeId === "ollama" && !m.includes(":") ? `${m}:latest` : m);
  const names = live
    .filter((l) => l.runtimeId === runtimeId && full(l.modelId) === full(modelId))
    .map((l) => l.agent);
  return [...new Set(names)];
}

/** "Atendendo opencode (qwen3:8b no Ollama)" while agents use the Gateway; null otherwise. */
export function servingText(live: LiveRequest[], snapshot: Snapshot | null): string | null {
  if (live.length === 0) return null;
  const seen = new Map<string, string>();
  for (const l of live) {
    const where = snapshot?.runtimes.find((r) => r.id === l.runtimeId)?.displayName ?? l.runtimeId;
    seen.set(`${l.agent}|${l.modelId}|${where}`, `${l.agent} (${l.modelId} no ${where})`);
  }
  return `Atendendo ${[...seen.values()].join(", ")}`;
}

/** "opencode está usando este modelo pelo Gateway agora: …" (ADR-0013). */
export const agentTrafficText = (agents: string[]) =>
  `${agents.join(", ")} ${agents.length === 1 ? "está" : "estão"} usando este modelo pelo Gateway agora: o teste divide a máquina e mede menos que o normal.`;

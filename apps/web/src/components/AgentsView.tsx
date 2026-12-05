import { useState } from "react";
import type { McpLevel, SettingsView, Snapshot, UsageView } from "@reator-llm-local/shared";
import { AgentsConfig } from "./AgentsConfig.tsx";
import { AgentUsage } from "./AgentUsage.tsx";

export interface AgentsViewProps {
  settings: SettingsView | null;
  usage: UsageView | null;
  snapshot: Snapshot | null;
  onMcpLevel: (level: McpLevel) => Promise<string | null>;
  onGateway: (patch: { enabled?: boolean; allowLoad?: boolean }) => Promise<string | null>;
}

/**
 * "Agentes": what agents spend on the local models (Uso) and how they connect (Configuração:
 * MCP level, Gateway, configs to paste). Opens on Uso once the Gateway is on.
 */
export function AgentsView({ settings, usage, snapshot, onMcpLevel, onGateway }: AgentsViewProps) {
  const gatewayOn = settings?.gateway.enabled ?? false;
  const [part, setPart] = useState<"usage" | "config" | null>(null);
  const shown = part ?? (gatewayOn ? "usage" : "config");

  return (
    <section className="intg">
      <header className="view-head">
        <div>
          <span className="label">Agentes de IA usando e controlando esta máquina</span>
          <h2>Agentes</h2>
        </div>
        <div className="chips" role="group" aria-label="Parte">
          {(
            [
              ["usage", "Uso"],
              ["config", "Configuração"],
            ] as const
          ).map(([id, name]) => (
            <button
              key={id}
              className={`chip ${shown === id ? "on" : ""}`}
              aria-pressed={shown === id}
              onClick={() => setPart(id)}
            >
              {name}
            </button>
          ))}
        </div>
      </header>
      {shown === "usage" ? (
        <AgentUsage
          usage={usage}
          snapshot={snapshot}
          gatewayOn={gatewayOn}
          onConfigure={() => setPart("config")}
        />
      ) : (
        <AgentsConfig
          settings={settings}
          snapshot={snapshot}
          onMcpLevel={onMcpLevel}
          onGateway={onGateway}
        />
      )}
    </section>
  );
}

import { useState } from "react";
import {
  tr,
  type McpLevel,
  type SettingsView,
  type Snapshot,
  type UsageView,
} from "@reator-llm-local/shared";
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
          <span className="label">
            {tr(
              "Agentes de IA usando e controlando esta máquina",
              "AI agents using and controlling this machine",
            )}
          </span>
          <h2>{tr("Agentes", "Agents")}</h2>
        </div>
        <div className="chips" role="group" aria-label={tr("Parte", "Section")}>
          {(
            [
              ["usage", tr("Uso", "Usage")],
              ["config", tr("Configuração", "Configuration")],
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

import { useEffect, useState } from "react";
import type { SettingsView } from "@reator-llm-local/shared";
import { clientConfigs, sessionsLabel, type ClientConfig } from "../logic/integrations.ts";
import { CopyField } from "./CopyField.tsx";
import { Icon } from "./Icon.tsx";

export interface IntegrationsViewProps {
  settings: SettingsView | null;
  /** Resolves to an error message, or null when saved. */
  onToggleMcp: (on: boolean) => Promise<string | null>;
}

const since = (iso: string) =>
  new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

/** "Copiar configuração", then "Copiado" for a moment. */
function CopyConfig({ client }: { client: ClientConfig }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <button
      className="btn sm primary"
      aria-label={`Copiar configuração do ${client.name}`}
      onClick={() => {
        void navigator.clipboard?.writeText(client.snippets[0]!.text).then(() => setCopied(true));
      }}
    >
      <Icon name={copied ? "check" : "terminal"} size={14} />
      {copied ? "Copiado" : "Copiar configuração"}
    </button>
  );
}

/**
 * "Integrações": the MCP switch (off by default) and the ready-to-paste config of each agent.
 * The MCP only reads (ADR-0011).
 */
export function IntegrationsView({ settings, onToggleMcp }: IntegrationsViewProps) {
  const mcp = settings?.mcp ?? null;
  const url = mcp?.url ?? "http://127.0.0.1:4317/mcp";
  const configs = clientConfigs(url);
  const [pick, setPick] = useState<ClientConfig["id"]>("claude-code");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const client = configs.find((c) => c.id === pick) ?? configs[0]!;
  const on = mcp?.enabled ?? false;

  return (
    <section className="intg">
      <header className="view-head">
        <div>
          <span className="label">Agentes de IA consultando esta máquina · só leitura</span>
          <h2>Integrações</h2>
        </div>
      </header>

      <div className="intg-cols">
        <section className="table intg-mcp" aria-labelledby="intg-mcp-title">
          <div className="intg-mcp-head">
            <div>
              <span className="label">Model Context Protocol</span>
              <h3 id="intg-mcp-title">Servidor MCP</h3>
            </div>
            <button
              className="switch"
              role="switch"
              aria-checked={on}
              aria-labelledby="intg-mcp-title"
              disabled={!mcp || busy}
              onClick={() => {
                setBusy(true);
                void onToggleMcp(!on).then((err) => {
                  setBusy(false);
                  setError(err);
                });
              }}
            >
              <span className="switch-track" aria-hidden="true">
                <i />
              </span>
              <span className="switch-text">{on ? "Ligado" : "Desligado"}</span>
            </button>
          </div>

          <div className="intg-body">
            <p>
              Claude, Cursor, OpenCode e VS Code perguntam ao Reator o que está instalado, ligado e
              na memória, quanto da máquina está livre, a velocidade medida de cada modelo e qual
              modelo já carregado serve para a tarefa.
            </p>
            <p className="intg-ro">
              <Icon name="check" size={14} />
              <span>
                <b>Só leitura.</b> Pelo MCP nada liga, desliga, carrega, descarrega ou testa
                modelos.
              </span>
            </p>

            <CopyField label="Endereço" value={url} />
            <p className="intg-state" data-on={on || undefined}>
              <i aria-hidden="true" />
              {on ? "Respondendo nesse endereço" : "Desligado: o endereço responde 404"}
            </p>
            {error && (
              <p className="srv-error" role="alert">
                {error}
              </p>
            )}

            <div className="intg-sessions">
              <span className="label">{sessionsLabel(mcp?.sessions.length ?? 0)}</span>
              {mcp && mcp.sessions.length > 0 && (
                <ul aria-label="Agentes conectados">
                  {mcp.sessions.map((s, i) => (
                    <li key={`${s.client}-${s.startedAt}-${i}`}>
                      <b>{s.client}</b>
                      <span className="m-rt">desde {since(s.startedAt)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <p className="foot-note intg-foot">
            Desligado por padrão. Só programas desta máquina alcançam o endereço. Cada consulta
            aparece no Histórico como "consultou via MCP", com o nome do agente e as ferramentas
            usadas, nunca os parâmetros.
          </p>
        </section>

        <section className="table intg-clients" aria-labelledby="intg-clients-title">
          <div className="hist-bar">
            <span className="label" id="intg-clients-title">
              Configuração dos agentes
            </span>
            <p>Cole no arquivo indicado e reinicie o agente. O MCP precisa estar ligado.</p>
          </div>
          <div className="intg-picker chips" role="group" aria-label="Agente">
            {configs.map((c) => (
              <button
                key={c.id}
                className={`chip ${c.id === client.id ? "on" : ""}`}
                aria-pressed={c.id === client.id}
                onClick={() => setPick(c.id)}
              >
                {c.name}
              </button>
            ))}
          </div>
          <div className="tbody intg-config">
            <article aria-label={client.name}>
              <div className="intg-config-head">
                <div>
                  <b>{client.name}</b>
                  <div className="m-rt">{client.where}</div>
                </div>
                <CopyConfig client={client} />
              </div>
              {client.snippets.map((s, i) =>
                i === 0 ? (
                  <div key={s.label} className="intg-snippet">
                    <span className="label">{s.label}</span>
                    <pre tabIndex={0} aria-label={`${s.label} do ${client.name}`}>
                      <code>{s.text}</code>
                    </pre>
                  </div>
                ) : (
                  <CopyField key={s.label} label={s.label} value={s.text} />
                ),
              )}
              {client.note && <p className="intg-note">{client.note}</p>}
            </article>
          </div>
        </section>
      </div>
    </section>
  );
}

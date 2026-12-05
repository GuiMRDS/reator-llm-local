import { useEffect, useRef, useState } from "react";
import type { McpLevel, SettingsView } from "@reator-llm-local/shared";
import { clientConfigs, sessionsLabel, type ClientConfig } from "../logic/integrations.ts";
import { CopyField } from "./CopyField.tsx";
import { Icon } from "./Icon.tsx";

export interface IntegrationsViewProps {
  settings: SettingsView | null;
  /** Resolves to an error message, or null when saved. */
  onMcpLevel: (level: McpLevel) => Promise<string | null>;
}

const LEVELS: { id: McpLevel; name: string }[] = [
  { id: "off", name: "Desligado" },
  { id: "read", name: "Só leitura" },
  { id: "control", name: "Controle" },
];

/** Three-way choice (ADR-0012), WAI-ARIA radio group: arrows move and choose. */
function LevelPicker({
  level,
  disabled,
  onPick,
}: {
  level: McpLevel;
  disabled: boolean;
  onPick: (level: McpLevel) => void;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  return (
    <div
      className="chips mcp-level"
      role="radiogroup"
      aria-labelledby="intg-mcp-title"
      onKeyDown={(e) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!step || disabled) return;
        e.preventDefault();
        const i = LEVELS.findIndex((l) => l.id === level);
        const next = (i + step + LEVELS.length) % LEVELS.length;
        refs.current[next]?.focus();
        onPick(LEVELS[next]!.id);
      }}
    >
      {LEVELS.map((l, i) => (
        <button
          key={l.id}
          ref={(el) => {
            refs.current[i] = el;
          }}
          className={`chip ${l.id === level ? "on" : ""}`}
          role="radio"
          aria-checked={l.id === level}
          tabIndex={l.id === level ? 0 : -1}
          data-level={l.id}
          disabled={disabled}
          onClick={() => l.id !== level && onPick(l.id)}
        >
          {l.name}
        </button>
      ))}
    </div>
  );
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
 * "Integrações": what agents may do through the MCP (off by default, ADR-0012) and the
 * ready-to-paste config of each agent.
 */
export function IntegrationsView({ settings, onMcpLevel }: IntegrationsViewProps) {
  const mcp = settings?.mcp ?? null;
  const url = mcp?.url ?? "http://127.0.0.1:4317/mcp";
  const configs = clientConfigs(url);
  const [pick, setPick] = useState<ClientConfig["id"]>("claude-code");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const client = configs.find((c) => c.id === pick) ?? configs[0]!;
  const level = mcp?.level ?? "off";
  const on = level !== "off";

  return (
    <section className="intg">
      <header className="view-head">
        <div>
          <span className="label">Agentes de IA consultando e controlando esta máquina</span>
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
            <LevelPicker
              level={level}
              disabled={!mcp || busy}
              onPick={(next) => {
                setBusy(true);
                void onMcpLevel(next).then((err) => {
                  setBusy(false);
                  setError(err);
                });
              }}
            />
          </div>

          <div className="intg-body">
            <p>
              Claude, Cursor, OpenCode e VS Code perguntam ao Reator o que está instalado, ligado e
              na memória, quanto da máquina está livre, a velocidade medida de cada modelo e qual
              modelo já carregado serve para a tarefa.
            </p>
            {level === "control" ? (
              <p className="intg-ro" data-level="control">
                <Icon name="alert" size={14} />
                <span>
                  <b>Controle.</b> Os agentes também ligam, desligam, carregam, descarregam e testam
                  modelos, com as mesmas travas dos botões. Cada pedido aparece como aviso e no
                  Histórico.
                </span>
              </p>
            ) : (
              <p className="intg-ro">
                <Icon name="check" size={14} />
                <span>
                  <b>Só leitura.</b> Pelo MCP nada liga, desliga, carrega, descarrega ou testa
                  modelos.
                  {level === "off" && " Escolha Controle para deixar os agentes administrarem."}
                </span>
              </p>
            )}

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
            Desligado por padrão. Só programas desta máquina alcançam o endereço. Trocar o nível
            desconecta os agentes, que se reconectam com as ferramentas novas. Consultas aparecem no
            Histórico como "consultou via MCP", sem os parâmetros.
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

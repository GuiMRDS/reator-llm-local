import { useEffect, useState } from "react";
import { tr, type McpLevel, type SettingsView, type Snapshot } from "@reator-llm-local/shared";
import { gatewayConfigs } from "../logic/agents.ts";
import { hostOf } from "../logic/host.ts";
import { clientConfigs, sessionsLabel, type ClientConfig } from "../logic/integrations.ts";
import { Choice, type Option } from "./Choice.tsx";
import { CopyField } from "./CopyField.tsx";
import { Icon } from "./Icon.tsx";
import { clockText } from "../logic/dates.ts";

export interface AgentsConfigProps {
  settings: SettingsView | null;
  /** Loaded models, to fill the Gateway configs with a real name. */
  snapshot: Snapshot | null;
  /** Each resolves to an error message, or null when saved. */
  onMcpLevel: (level: McpLevel) => Promise<string | null>;
  onGateway: (patch: { enabled?: boolean; allowLoad?: boolean }) => Promise<string | null>;
}

const LEVELS: Option<McpLevel>[] = [
  {
    id: "off",
    get name() {
      return tr("Desligado", "Off");
    },
  },
  {
    id: "read",
    get name() {
      return tr("Só leitura", "Read only");
    },
  },
  {
    id: "control",
    get name() {
      return tr("Controle", "Control");
    },
  },
];
const ON_OFF: Option<"off" | "on">[] = [
  {
    id: "off",
    get name() {
      return tr("Desligado", "Off");
    },
  },
  {
    id: "on",
    get name() {
      return tr("Ligado", "On");
    },
  },
];
const LOADING: Option<"refuse" | "load">[] = [
  {
    id: "refuse",
    get name() {
      return tr("Recusar", "Refuse");
    },
  },
  {
    id: "load",
    get name() {
      return tr("Carregar", "Load");
    },
  },
];
const RUNTIMES = [
  { id: "ollama", name: "Ollama" },
  { id: "lmstudio", name: "LM Studio" },
];

const since = (iso: string) => clockText(iso);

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
      aria-label={tr(
        `Copiar configuração do ${client.name}`,
        `Copy ${client.name}'s configuration`,
      )}
      onClick={() => {
        void navigator.clipboard?.writeText(client.snippets[0]!.text).then(() => setCopied(true));
      }}
    >
      <Icon name={copied ? "check" : "terminal"} size={14} />
      {copied ? tr("Copiado", "Copied") : tr("Copiar configuração", "Copy configuration")}
    </button>
  );
}

/** Saves a choice, keeps the buttons disabled meanwhile and shows what went wrong. */
function useSave() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = (run: () => Promise<string | null>) => {
    setBusy(true);
    void run().then((err) => {
      setBusy(false);
      setError(err);
    });
  };
  return { busy, error, save };
}

/**
 * Configuração in the Agentes tab: what agents may do through the MCP (ADR-0012), the
 * Gateway that lets them use local models (ADR-0013), and each agent's config to paste.
 */
export function AgentsConfig({ settings, snapshot, onMcpLevel, onGateway }: AgentsConfigProps) {
  const mcp = settings?.mcp ?? null;
  const gw = settings?.gateway ?? null;
  const mcpUrl = mcp?.url ?? "http://127.0.0.1:4317/mcp";
  const gwUrl = gw?.url ?? "http://127.0.0.1:4317/gateway";
  const level = mcp?.level ?? "off";
  const mcpSave = useSave();
  const gwSave = useSave();

  const [via, setVia] = useState<"mcp" | "gateway">("mcp");
  const [runtimeId, setRuntimeId] = useState("ollama");
  const loaded =
    snapshot?.runtimes
      .find((r) => r.id === runtimeId)
      ?.models.find((m) => m.loaded && m.kind !== "embedding")?.id ?? tr("<modelo>", "<model>");
  const configs =
    via === "mcp"
      ? clientConfigs(mcpUrl, hostOf(settings))
      : gatewayConfigs(gwUrl, runtimeId, loaded);
  const [picks, setPicks] = useState<Record<string, string>>({});
  const client = configs.find((c) => c.id === picks[via]) ?? configs[0]!;

  return (
    <div className="intg-cols">
      <section className="table intg-mcp" aria-label={tr("Conexões", "Connections")}>
        <div className="intg-body">
          <section className="intg-part" aria-labelledby="intg-mcp-title">
            <div className="intg-mcp-head">
              <div>
                <span className="label">Model Context Protocol</span>
                <h3 id="intg-mcp-title">{tr("Servidor MCP", "MCP server")}</h3>
              </div>
              <Choice
                options={LEVELS}
                value={level}
                labelledBy="intg-mcp-title"
                disabled={!mcp || mcpSave.busy}
                onPick={(next) => mcpSave.save(() => onMcpLevel(next))}
              />
            </div>
            {level === "control" ? (
              <p className="intg-ro" data-level="control">
                <Icon name="alert" size={14} />
                <span>
                  <b>{tr("Controle.", "Control.")}</b>{" "}
                  {tr(
                    "Os agentes também ligam, desligam, carregam, descarregam e testam modelos, com as mesmas travas dos botões. Cada pedido aparece como aviso e no Histórico.",
                    "Agents also start, stop, load, unload and test models, with the same locks as the buttons. Each request shows up as a notice and in the History.",
                  )}
                </span>
              </p>
            ) : (
              <p className="intg-ro">
                <Icon name="check" size={14} />
                <span>
                  <b>{tr("Só leitura.", "Read only.")}</b>{" "}
                  {tr(
                    "Pelo MCP nada liga, desliga, carrega, descarrega ou testa modelos.",
                    "Nothing starts, stops, loads, unloads or tests models through the MCP.",
                  )}
                  {level === "off" &&
                    tr(
                      " Escolha Controle para deixar os agentes administrarem.",
                      " Choose Control to let the agents manage them.",
                    )}
                </span>
              </p>
            )}
            <CopyField label={tr("Endereço", "Address")} value={mcpUrl} />
            <p className="intg-state" data-on={level !== "off" || undefined}>
              <i aria-hidden="true" />
              {level !== "off"
                ? tr("Respondendo nesse endereço", "Answering at this address")
                : tr("Desligado: o endereço responde 404", "Off: the address answers 404")}
            </p>
            {mcpSave.error && (
              <p className="srv-error" role="alert">
                {mcpSave.error}
              </p>
            )}
            <div className="intg-sessions">
              <span className="label">{sessionsLabel(mcp?.sessions.length ?? 0)}</span>
              {mcp && mcp.sessions.length > 0 && (
                <ul aria-label={tr("Agentes conectados", "Connected agents")}>
                  {mcp.sessions.map((s, i) => (
                    <li key={`${s.client}-${s.startedAt}-${i}`}>
                      <b>{s.client}</b>
                      <span className="m-rt">
                        {tr("desde", "since")} {since(s.startedAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>

          <section className="intg-part" aria-labelledby="intg-gw-title">
            <div className="intg-mcp-head">
              <div>
                <span className="label">
                  {tr("Modelos locais nos agentes", "Local models in the agents")}
                </span>
                <h3 id="intg-gw-title">Gateway</h3>
              </div>
              <Choice
                options={ON_OFF}
                value={gw?.enabled ? "on" : "off"}
                labelledBy="intg-gw-title"
                disabled={!gw || gwSave.busy}
                onPick={(v) => gwSave.save(() => onGateway({ enabled: v === "on" }))}
              />
            </div>
            <p>
              {tr(
                "O agente usa um modelo local pelo Reator, que mede os tokens e a velocidade de cada pedido. Só os números ficam guardados, nunca o texto.",
                "The agent uses a local model through the Reator, which measures each request's tokens and speed. Only the numbers are kept, never the text.",
              )}
            </p>
            <div className="intg-row">
              <span className="label" id="intg-gw-load">
                {tr("Modelo fora da memória", "Model not in memory")}
              </span>
              <Choice
                options={LOADING}
                value={gw?.allowLoad ? "load" : "refuse"}
                labelledBy="intg-gw-load"
                disabled={!gw || gwSave.busy}
                onPick={(v) => gwSave.save(() => onGateway({ allowLoad: v === "load" }))}
              />
            </div>
            <CopyField label={tr("Endereço", "Address")} value={gwUrl} />
            <p className="intg-state" data-on={gw?.enabled || undefined}>
              <i aria-hidden="true" />
              {gw?.enabled
                ? tr(
                    "Repassando para os Runtimes ligados",
                    "Forwarding to the Runtimes that are on",
                  )
                : tr("Desligado: o endereço responde 404", "Off: the address answers 404")}
            </p>
            {gwSave.error && (
              <p className="srv-error" role="alert">
                {gwSave.error}
              </p>
            )}
          </section>
        </div>
        <p className="foot-note intg-foot">
          {tr(
            "Desligados por padrão. Só programas desta máquina alcançam os endereços. O Gateway nunca liga um Runtime e só carrega modelos se você escolher Carregar.",
            "Off by default. Only programs on this machine reach the addresses. The Gateway never starts a Runtime and only loads models if you choose Load.",
          )}
        </p>
      </section>

      <section className="table intg-clients" aria-labelledby="intg-clients-title">
        <div className="hist-bar">
          <span className="label" id="intg-clients-title">
            {tr("Configuração dos agentes", "Agent configuration")}
          </span>
          <p>
            {via === "mcp"
              ? tr(
                  "Cole no arquivo indicado e reinicie o agente. O MCP precisa estar ligado.",
                  "Paste it into the file shown and restart the agent. The MCP has to be on.",
                )
              : tr(
                  "O agente passa a usar o modelo local pelo Reator. O Gateway precisa estar ligado.",
                  "The agent starts using the local model through the Reator. The Gateway has to be on.",
                )}
          </p>
        </div>
        <div className="intg-pickers">
          <div className="chips" role="group" aria-label={tr("Conexão", "Connection")}>
            {(
              [
                ["mcp", "MCP"],
                ["gateway", "Gateway"],
              ] as const
            ).map(([id, name]) => (
              <button
                key={id}
                className={`chip ${via === id ? "on" : ""}`}
                aria-pressed={via === id}
                onClick={() => setVia(id)}
              >
                {name}
              </button>
            ))}
          </div>
          {via === "gateway" && (
            <div className="chips" role="group" aria-label="Runtime">
              {RUNTIMES.map((r) => (
                <button
                  key={r.id}
                  className={`chip ${runtimeId === r.id ? "on" : ""}`}
                  aria-pressed={runtimeId === r.id}
                  onClick={() => setRuntimeId(r.id)}
                >
                  {r.name}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="intg-picker chips" role="group" aria-label={tr("Agente", "Agent")}>
          {configs.map((c) => (
            <button
              key={c.id}
              className={`chip ${c.id === client.id ? "on" : ""}`}
              aria-pressed={c.id === client.id}
              onClick={() => setPicks((p) => ({ ...p, [via]: c.id }))}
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
              i === 0 && s.text.includes("\n") ? (
                <div key={s.label} className="intg-snippet">
                  <span className="label">{s.label}</span>
                  <pre
                    tabIndex={0}
                    aria-label={tr(`${s.label} do ${client.name}`, `${s.label} of ${client.name}`)}
                  >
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
  );
}

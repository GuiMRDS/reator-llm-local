import { useState } from "react";
import {
  tr,
  type Action,
  type AssistantQuery,
  type AssistantView,
  type ExecutionProfile,
  type LlamaCppSettings as LlamaCppSettingsValue,
  type LoadCheck,
  type LoadCheckRuntime,
  type SettingsView,
  type Snapshot,
  type UsageView,
} from "@reator-llm-local/shared";
import type { ModelTest } from "../hooks/useModelTest.ts";
import { agentsOn } from "../logic/agents.ts";
import { assistantStatus, loadsWithoutAssistant } from "../logic/assistant.ts";
import { firstStep } from "../logic/first-step.ts";
import { hostOf } from "../logic/host.ts";
import { isLoadChecked } from "../logic/context.ts";
import { testTargetKey } from "../logic/model-test.ts";
import { ContextSettings } from "./ContextSettings.tsx";
import { FirstSteps } from "./FirstSteps.tsx";
import { LlamaCppSettings } from "./LlamaCppSettings.tsx";
import { LoadRiskDialog } from "./LoadRiskDialog.tsx";
import { MemoryAssistant } from "./MemoryAssistant.tsx";
import { ModelRow } from "./ModelRow.tsx";
import { RuntimeCard } from "./RuntimeCard.tsx";

export interface ControlViewProps {
  snapshot: Snapshot;
  /** Runtimes doing something now (logic/working.ts). */
  working: Set<string>;
  onAction: (action: Action) => void;
  modelTest?: ModelTest | undefined;
  settings: SettingsView | null;
  usage: UsageView | null;
  onLlamaCpp: (next: LlamaCppSettingsValue) => Promise<string | null>;
  onContextLimit: (
    runtimeId: "ollama" | "lmstudio",
    limit: number | null,
  ) => Promise<string | null>;
  loadCheck?:
    ((runtimeId: LoadCheckRuntime, modelId: string) => Promise<LoadCheck | null>) | undefined;
  onLimitAndReload: (
    runtimeId: LoadCheckRuntime,
    limit: number,
    modelId: string,
  ) => Promise<string | null>;
  assistant?: ((q: AssistantQuery) => Promise<AssistantView>) | undefined;
  onLoadProfile: (
    runtimeId: string,
    modelId: string,
    profile: ExecutionProfile,
  ) => Promise<string | null>;
}

type Filter = "all" | "chat" | "embedding" | "loaded";
const filters = (): [Filter, string][] => [
  ["all", tr("Todos", "All")],
  ["chat", "Chat"],
  ["embedding", "Embedding"],
  ["loaded", tr("Na memória", "In memory")],
];

/** Title revealed letter by letter (Reator). */
function RevealTitle({ lines }: { lines: string[] }) {
  let i = 0;
  return (
    <h1>
      {lines.map((line, li) => (
        <span key={li} className={li ? "dim" : undefined} style={{ display: "block" }}>
          {[...line].map((ch, ci) => (
            <span key={ci} className="char" style={{ animationDelay: `${i++ * 28}ms` }}>
              {ch === " " ? " " : ch}
            </span>
          ))}
        </span>
      ))}
    </h1>
  );
}

/** The Controle tab: Runtimes, the models table, and the dialogs they open. */
export function ControlView({
  snapshot,
  working,
  onAction,
  modelTest,
  settings,
  usage,
  onLlamaCpp,
  onContextLimit,
  loadCheck,
  onLimitAndReload,
  assistant,
  onLoadProfile,
}: ControlViewProps) {
  const [filter, setFilter] = useState<Filter>("all");
  /** The Runtime whose "Configurar" is open. */
  const [configuring, setConfiguring] = useState<string | null>(null);
  /** An Ollama or LM Studio load that won't fit, waiting for the user (ADR-0017). */
  const [risk, setRisk] = useState<{
    runtimeId: LoadCheckRuntime;
    modelId: string;
    check: LoadCheck;
  } | null>(null);
  /** The model whose Assistente de memória is open (llama.cpp). */
  const [assisting, setAssisting] = useState<{ runtimeId: string; modelId: string } | null>(null);
  const openKey = modelTest?.target ? testTargetKey(modelTest.target) : null;
  /** Load, asking first when it won't fit at the context the Runtime will use (ADR-0017). */
  const checkedLoad =
    (
      check: (runtimeId: LoadCheckRuntime, modelId: string) => Promise<LoadCheck | null>,
      runtimeId: LoadCheckRuntime,
      modelId: string,
    ) =>
    () => {
      void check(runtimeId, modelId)
        .catch(() => null)
        .then((c) =>
          c && !c.fits
            ? setRisk({ runtimeId, modelId, check: c })
            : onAction({ kind: "load", runtimeId, modelId }),
        );
    };
  const total = snapshot.system.totalRamBytes;
  const models = snapshot.runtimes.flatMap((r) => r.models.map((m) => ({ r, m })));
  const visible = models.filter(
    ({ m }) => filter === "all" || (filter === "loaded" ? m.loaded !== null : m.kind === filter),
  );
  const step = firstStep(snapshot);
  const running = snapshot.runtimes.filter((r) => r.state === "running").length;
  const trafficOn = (runtimeId: string, modelId: string) =>
    agentsOn(usage?.live ?? [], runtimeId, modelId);

  return (
    <>
      <section className="hero">
        <div>
          <span className="label">{tr("Painel de runtimes", "Runtime panel")}</span>
          <RevealTitle
            lines={[tr("Seus modelos,", "Your models,"), tr("sob controle.", "under control.")]}
          />
        </div>
        <div className="stats">
          <div className="stat">
            <b>{running}</b>
            <span>{tr("ligados", "on")}</span>
          </div>
          <div className="stat">
            <b>{models.length}</b>
            <span>{tr("modelos", "models")}</span>
          </div>
          <div className="stat">
            <b>{models.filter(({ m }) => m.loaded).length}</b>
            <span>{tr("na memória", "in memory")}</span>
          </div>
        </div>
      </section>

      <section className="cores">
        {snapshot.runtimes.map((r, i) => (
          <RuntimeCard
            key={r.id}
            runtime={r}
            totalRamBytes={total}
            index={i}
            working={working.has(r.id)}
            onAction={onAction}
            {...(settings && { onConfigure: () => setConfiguring(r.id) })}
          />
        ))}
      </section>

      {step ? (
        <FirstSteps
          step={step}
          onAction={onAction}
          onConfigure={settings ? () => setConfiguring("llamacpp") : undefined}
        />
      ) : (
        <section className="models">
          <div className="section-head">
            <div>
              <span className="label">{tr("Biblioteca local", "Local library")}</span>
              <h2>{tr("Modelos", "Models")}</h2>
            </div>
            <div className="chips">
              {filters().map(([f, label]) => (
                <button
                  key={f}
                  className={`chip ${filter === f ? "on" : ""}`}
                  aria-pressed={filter === f}
                  onClick={() => setFilter(f)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="table">
            <div className="thead label">
              <span>{tr("Modelo", "Model")}</span>
              <span>{tr("Tamanho", "Size")}</span>
              <span>{tr("Memória", "Memory")}</span>
              <span />
            </div>
            <div className="tbody">
              {visible.length === 0 ? (
                <div className="empty">
                  {tr("Nenhum modelo neste filtro.", "No models in this filter.")}
                </div>
              ) : (
                visible.map(({ r, m }, i) => (
                  <ModelRow
                    key={`${r.id}/${m.id}`}
                    runtime={r}
                    model={m}
                    index={i}
                    onAction={onAction}
                    agentTraffic={trafficOn(r.id, m.id)}
                    {...(isLoadChecked(r.id) &&
                      loadCheck && { onLoad: checkedLoad(loadCheck, r.id, m.id) })}
                    {...(r.processPerModel &&
                      assistant && {
                        onAssistant: () => setAssisting({ runtimeId: r.id, modelId: m.id }),
                        // The user's last choice, or the model's maximum context when it
                        // fits on the GPU; otherwise the Assistente explains (ADR-0017).
                        onLoad: () => {
                          void assistant({ modelId: m.id, kvCache: "f16" })
                            .then(loadsWithoutAssistant)
                            .catch(() => false)
                            .then((known) =>
                              known
                                ? onAction({ kind: "load", runtimeId: r.id, modelId: m.id })
                                : setAssisting({ runtimeId: r.id, modelId: m.id }),
                            );
                        },
                      })}
                    {...(modelTest && {
                      test:
                        openKey ===
                        testTargetKey({
                          kind: "runtime",
                          runtimeId: r.id,
                          modelId: m.id,
                          embedding: false,
                        })
                          ? modelTest.state
                          : null,
                      onToggleTest: () =>
                        modelTest.toggle({
                          kind: "runtime",
                          runtimeId: r.id,
                          modelId: m.id,
                          embedding: m.kind === "embedding",
                        }),
                      onRunTest: modelTest.run,
                      onCancelTest: modelTest.cancel,
                      onCloseTest: modelTest.close,
                    })}
                  />
                ))
              )}
            </div>
          </div>
        </section>
      )}
      {configuring === "llamacpp" && settings && (
        <LlamaCppSettings
          settings={settings.llamacpp}
          host={hostOf(settings)}
          onSave={onLlamaCpp}
          onClose={() => setConfiguring(null)}
        />
      )}
      {(configuring === "ollama" || configuring === "lmstudio") &&
        settings &&
        snapshot.runtimes.some((r) => r.id === configuring) && (
          <ContextSettings
            runtime={snapshot.runtimes.find((r) => r.id === configuring)!}
            limit={settings.context[configuring]}
            onSave={(limit) => onContextLimit(configuring, limit)}
            onClose={() => setConfiguring(null)}
          />
        )}
      {risk && (
        <LoadRiskDialog
          runtimeId={risk.runtimeId}
          modelId={risk.modelId}
          check={risk.check}
          onLoadAnyway={() =>
            onAction({ kind: "load", runtimeId: risk.runtimeId, modelId: risk.modelId })
          }
          onLimit={(limit) => onLimitAndReload(risk.runtimeId, limit, risk.modelId)}
          onClose={() => setRisk(null)}
        />
      )}
      {assisting && assistant && (
        <MemoryAssistant
          modelId={assisting.modelId}
          {...assistantStatus(snapshot, assisting)}
          fetchView={assistant}
          onLoad={(p) => onLoadProfile(assisting.runtimeId, assisting.modelId, p)}
          onCancelLoad={() => onAction({ kind: "cancel", runtimeId: assisting.runtimeId })}
          onTest={() => {
            const target = assisting;
            setAssisting(null);
            modelTest?.toggle({ kind: "runtime", ...target, embedding: false });
          }}
          onClose={() => setAssisting(null)}
        />
      )}
    </>
  );
}

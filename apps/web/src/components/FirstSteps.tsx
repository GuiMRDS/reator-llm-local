import { useState } from "react";
import { tr, type Action, type RuntimeView } from "@reator-llm-local/shared";
import {
  modelToDownload,
  OFFICIAL_SITES,
  OLLAMA_LIBRARY,
  SUGGESTED_MODEL,
  type FirstStep,
} from "../logic/first-step.ts";
import { formatBytes, runtimeControls } from "../logic/present.ts";
import { Icon } from "./Icon.tsx";

export interface FirstStepsProps {
  step: FirstStep;
  onAction: (action: Action) => void;
  /** Opens llama.cpp's settings (executable, model folders). */
  onConfigure?: (() => void) | undefined;
}

const title = (step: FirstStep): string => {
  switch (step.kind) {
    case "install":
      return tr("Instale um runtime para começar", "Install a runtime to begin");
    case "start":
      return tr(
        `Ligue o ${step.runtime.displayName} para baixar um modelo`,
        `Start ${step.runtime.displayName} to download a model`,
      );
    case "download":
      return tr("Baixe seu primeiro modelo", "Download your first model");
    case "downloading":
      return tr(`Baixando ${step.pull.modelId}`, `Downloading ${step.pull.modelId}`);
    case "elsewhere":
      return tr("Falta um modelo", "A model is missing");
  }
};

/** In place of the empty list of models: what to do next, one step at a time. */
export function FirstSteps({ step, onAction, onConfigure }: FirstStepsProps) {
  // Kept here so the name survives a cancelled download.
  const [name, setName] = useState(SUGGESTED_MODEL.id);
  return (
    <section className="models first" aria-labelledby="first-title">
      <div className="section-head">
        <div>
          <span className="label">{tr("Próximo passo", "Next step")}</span>
          <h2 id="first-title">{title(step)}</h2>
        </div>
      </div>
      <div className="first-box">
        {step.kind === "install" && <Install runtimes={step.runtimes} />}
        {step.kind === "start" && <Start runtime={step.runtime} onAction={onAction} />}
        {step.kind === "download" && (
          <Download runtime={step.runtime} name={name} setName={setName} onAction={onAction} />
        )}
        {step.kind === "downloading" && (
          <div className="sto-pull" role="status">
            <div>
              <b>{step.pull.modelId}</b>
              <span>{step.pull.text}</span>
            </div>
            <div className="sto-bar">
              <span className="m" style={{ width: `${(step.pull.fraction ?? 0) * 100}%` }} />
            </div>
            <button
              className="btn sm"
              onClick={() => onAction({ kind: "cancel", runtimeId: step.pull.runtimeId })}
            >
              {tr("Cancelar", "Cancel")}
            </button>
          </div>
        )}
        {step.kind === "elsewhere" && (
          <Elsewhere runtimes={step.runtimes} onConfigure={onConfigure} />
        )}
      </div>
    </section>
  );
}

function Install({ runtimes }: { runtimes: RuntimeView[] }) {
  return (
    <>
      <p>
        {tr(
          "O Reator controla os programas que rodam a IA, mas não os instala. Se não souber qual escolher, comece pelo Ollama. Ele aparece aqui sozinho depois de instalado.",
          "The Reator controls the programs that run the AI, but doesn't install them. If you don't know which to pick, begin with Ollama. It shows up here by itself once installed.",
        )}
      </p>
      <div className="first-actions">
        {runtimes
          .filter((r) => OFFICIAL_SITES[r.id])
          .map((r) => (
            <a
              key={r.id}
              className={`btn ${r.id === "ollama" ? "primary" : ""}`}
              href={OFFICIAL_SITES[r.id]}
              target="_blank"
              rel="noreferrer"
            >
              {tr(`Site do ${r.displayName}`, `${r.displayName} website`)}
            </a>
          ))}
      </div>
    </>
  );
}

function Start({
  runtime,
  onAction,
}: {
  runtime: RuntimeView;
  onAction: (action: Action) => void;
}) {
  return (
    <>
      <p>
        {tr(
          `O ${runtime.displayName} está instalado, mas ainda não tem nenhum modelo. É ele quem baixa, por isso precisa estar ligado.`,
          `${runtime.displayName} is installed but has no model yet. It does the downloading, so it has to be on.`,
        )}
      </p>
      <div className="first-actions">
        <button
          className="btn primary"
          disabled={!runtimeControls(runtime).canStart}
          onClick={() => onAction({ kind: "start", runtimeId: runtime.id })}
        >
          <Icon name="power" size={15} />
          {runtime.state === "starting"
            ? tr("Ligando…", "Starting…")
            : tr(`Ligar o ${runtime.displayName}`, `Start ${runtime.displayName}`)}
        </button>
        {runtime.state === "starting" && (
          <span className="first-size" role="status">
            {tr(
              "A primeira vez pode levar cerca de um minuto.",
              "The first time can take about a minute.",
            )}
          </span>
        )}
      </div>
    </>
  );
}

function Download({
  runtime,
  name,
  setName,
  onAction,
}: {
  runtime: RuntimeView;
  name: string;
  setName: (name: string) => void;
  onAction: (action: Action) => void;
}) {
  const modelId = modelToDownload(name);
  const invalid = modelId === null && name.trim() !== "";
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (modelId && !runtime.pendingAction)
          onAction({ kind: "pull", runtimeId: runtime.id, modelId });
      }}
    >
      <p>
        {tr(
          `Sugerimos o ${SUGGESTED_MODEL.id}: é pequeno e serve para ver tudo funcionando. Você pode trocar por outro da `,
          `We suggest ${SUGGESTED_MODEL.id}: it is small and good for seeing everything work. You can pick another from `,
        )}
        <a href={OLLAMA_LIBRARY} target="_blank" rel="noreferrer">
          {tr("biblioteca do Ollama", "Ollama's library")}
        </a>
        .
      </p>
      <div className="first-actions">
        <input
          aria-label={tr("Nome do modelo", "Model name")}
          aria-describedby="first-size"
          aria-invalid={invalid || undefined}
          value={name}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setName(e.target.value)}
        />
        <button className="btn primary" disabled={!modelId || runtime.pendingAction !== null}>
          {tr("Baixar", "Download")}
        </button>
        <span className="first-size" id="first-size" role="status">
          {invalid
            ? tr(
                "Use um nome como na biblioteca, por exemplo qwen3:4b.",
                "Use a name as in the library, for example qwen3:4b.",
              )
            : modelId === SUGGESTED_MODEL.id
              ? tr(
                  `Cerca de ${formatBytes(SUGGESTED_MODEL.sizeBytes)} para baixar.`,
                  `About ${formatBytes(SUGGESTED_MODEL.sizeBytes)} to download.`,
                )
              : tr(
                  "O tamanho aparece quando o download começa, e você pode cancelar.",
                  "The size shows once the download begins, and you can cancel it.",
                )}
        </span>
      </div>
    </form>
  );
}

function Elsewhere({
  runtimes,
  onConfigure,
}: {
  runtimes: RuntimeView[];
  onConfigure?: (() => void) | undefined;
}) {
  const has = (id: string) => runtimes.some((r) => r.id === id);
  return (
    <>
      {has("lmstudio") && (
        <p>
          {tr(
            "LM Studio: baixe um modelo pelo próprio programa. Ele aparece aqui sozinho.",
            "LM Studio: download a model in the program itself. It shows up here by itself.",
          )}
        </p>
      )}
      {has("llamacpp") && (
        <p>
          {tr(
            "llama.cpp: baixe um arquivo .gguf e aponte a pasta onde ele está.",
            "llama.cpp: download a .gguf file and point to the folder it is in.",
          )}
        </p>
      )}
      {has("llamacpp") && onConfigure && (
        <div className="first-actions">
          <button className="btn primary" onClick={onConfigure}>
            {tr("Escolher a pasta", "Choose the folder")}
          </button>
        </div>
      )}
    </>
  );
}

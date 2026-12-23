import { useState } from "react";
import { tr, type HostInfo, type LlamaCppSettings as Settings } from "@reator-llm-local/shared";
import { addFolder, cleanPath } from "../logic/llamacpp.ts";
import { Dialog } from "./Dialog.tsx";

export interface LlamaCppSettingsProps {
  settings: Settings;
  /** The system's words: how to install llama.cpp here, where an empty path looks. */
  host: HostInfo;
  /** Resolves with the problem in the user's words, or null when saved. */
  onSave: (next: Settings) => Promise<string | null>;
  onClose: () => void;
}

/** Which llama-server the Reator runs and where the .gguf models are (ADR-0014). */
export function LlamaCppSettings({ settings, host, onSave, onClose }: LlamaCppSettingsProps) {
  const [serverPath, setServerPath] = useState(settings.serverPath ?? "");
  const [dirs, setDirs] = useState(settings.modelDirs);
  const [folder, setFolder] = useState("");
  const [folderError, setFolderError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const add = () => {
    const r = addFolder(dirs, folder, host.pathsIgnoreCase);
    setFolderError(r.error);
    if (!r.error) {
      setDirs(r.dirs);
      setFolder("");
    }
  };

  return (
    <Dialog
      title={tr("Configurar llama.cpp", "Configure llama.cpp")}
      label={tr("Runtime gerenciado", "Managed runtime")}
      onClose={onClose}
    >
      <form
        className="cfg"
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          const path = cleanPath(serverPath);
          void onSave({ serverPath: path || null, modelDirs: dirs }).then((err) => {
            setBusy(false);
            setError(err);
            if (!err) onClose();
          });
        }}
      >
        <label className="cfg-field">
          <span className="label">{tr("Caminho do llama-server", "Path of llama-server")}</span>
          <input
            value={serverPath}
            onChange={(e) => {
              setServerPath(e.target.value);
              setError(null);
            }}
            placeholder={host.llamacpp.searchHint}
            spellCheck={false}
          />
        </label>
        <p className="cfg-hint">
          {host.llamacpp.install ? (
            <>
              {tr("Sem llama.cpp? Instale com", "No llama.cpp? Install it with")}{" "}
              <code>{host.llamacpp.install}</code>.{" "}
            </>
          ) : null}
          {tr(
            "O Reator não baixa programas sozinho.",
            "The Reator doesn't download programs by itself.",
          )}
          {host.llamacpp.signedBuild ? (
            <>
              {" "}
              {host.llamacpp.signedBuild.note} <code>{host.llamacpp.signedBuild.example}</code>
            </>
          ) : null}
        </p>

        <fieldset className="cfg-field">
          <legend className="label">
            {tr("Pastas de modelos (.gguf)", "Model folders (.gguf)")}
          </legend>
          {dirs.length === 0 ? (
            <p className="cfg-hint">{tr("Nenhuma pasta ainda.", "No folders yet.")}</p>
          ) : (
            <ul className="cfg-dirs">
              {dirs.map((d) => (
                <li key={d}>
                  <code>{d}</code>
                  <button
                    type="button"
                    className="btn sm"
                    aria-label={tr(`Remover ${d}`, `Remove ${d}`)}
                    onClick={() => setDirs(dirs.filter((x) => x !== d))}
                  >
                    {tr("Remover", "Remove")}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="cfg-add">
            <input
              value={folder}
              onChange={(e) => {
                setFolder(e.target.value);
                setFolderError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  add();
                }
              }}
              placeholder={tr("D:\\Modelos\\gguf", "D:\\Models\\gguf")}
              aria-label={tr("Nova pasta de modelos", "New model folder")}
              aria-invalid={folderError ? true : undefined}
              aria-describedby={folderError ? "cfg-folder-error" : undefined}
              spellCheck={false}
            />
            <button type="button" className="btn sm" onClick={add}>
              {tr("Adicionar pasta", "Add folder")}
            </button>
          </div>
          {folderError && (
            <span className="cfg-error" id="cfg-folder-error" role="alert">
              {folderError}
            </span>
          )}
        </fieldset>

        {error && (
          <p className="cfg-error" role="alert">
            {error}
          </p>
        )}
        <div className="cfg-foot">
          <button type="button" className="btn sm" onClick={onClose}>
            {tr("Cancelar", "Cancel")}
          </button>
          <button className="btn sm primary" disabled={busy}>
            {tr("Salvar", "Save")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

import { useState } from "react";
import type { LlamaCppSettings as Settings } from "@reator-llm-local/shared";
import { addFolder, cleanPath, LLAMACPP_INSTALL, SIGNED_BUILD_EXAMPLE } from "../logic/llamacpp.ts";
import { Dialog } from "./Dialog.tsx";

export interface LlamaCppSettingsProps {
  settings: Settings;
  /** Resolves with the problem in the user's words, or null when saved. */
  onSave: (next: Settings) => Promise<string | null>;
  onClose: () => void;
}

/** Which llama-server the Reator runs and where the .gguf models are (ADR-0014). */
export function LlamaCppSettings({ settings, onSave, onClose }: LlamaCppSettingsProps) {
  const [serverPath, setServerPath] = useState(settings.serverPath ?? "");
  const [dirs, setDirs] = useState(settings.modelDirs);
  const [folder, setFolder] = useState("");
  const [folderError, setFolderError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const add = () => {
    const r = addFolder(dirs, folder);
    setFolderError(r.error);
    if (!r.error) {
      setDirs(r.dirs);
      setFolder("");
    }
  };

  return (
    <Dialog title="Configurar llama.cpp" label="Runtime gerenciado" onClose={onClose}>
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
          <span className="label">Caminho do llama-server</span>
          <input
            value={serverPath}
            onChange={(e) => {
              setServerPath(e.target.value);
              setError(null);
            }}
            placeholder="vazio = procurar no PATH e na pasta do winget"
            spellCheck={false}
          />
        </label>
        <p className="cfg-hint">
          Sem llama.cpp? Instale com <code>{LLAMACPP_INSTALL}</code>. O Reator não baixa programas
          sozinho. Se o Windows bloquear o build (Controle Inteligente de Aplicativos), aponte um
          build assinado, como o do LM Studio: <code>{SIGNED_BUILD_EXAMPLE}</code>
        </p>

        <fieldset className="cfg-field">
          <legend className="label">Pastas de modelos (.gguf)</legend>
          {dirs.length === 0 ? (
            <p className="cfg-hint">Nenhuma pasta ainda.</p>
          ) : (
            <ul className="cfg-dirs">
              {dirs.map((d) => (
                <li key={d}>
                  <code>{d}</code>
                  <button
                    type="button"
                    className="btn sm"
                    aria-label={`Remover ${d}`}
                    onClick={() => setDirs(dirs.filter((x) => x !== d))}
                  >
                    Remover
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
              placeholder="D:\Modelos\gguf"
              aria-label="Nova pasta de modelos"
              aria-invalid={folderError ? true : undefined}
              aria-describedby={folderError ? "cfg-folder-error" : undefined}
              spellCheck={false}
            />
            <button type="button" className="btn sm" onClick={add}>
              Adicionar pasta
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
            Cancelar
          </button>
          <button className="btn sm primary" disabled={busy}>
            Salvar
          </button>
        </div>
      </form>
    </Dialog>
  );
}

import { useState } from "react";
import { createPortal } from "react-dom";
import { tr, type Language, type LanguageChoice } from "@reator-llm-local/shared";
import { Choice, type Option } from "./Choice.tsx";
import { Dialog } from "./Dialog.tsx";
import { Icon } from "./Icon.tsx";

type Pick = "system" | Language;

/** Each language by its own name, so whoever can't read the current one finds theirs. */
const picks = (): Option<Pick>[] => [
  { id: "system", name: tr("Seguir o sistema", "Follow the system") },
  { id: "pt-BR", name: "Português" },
  { id: "en", name: "English" },
];

/** The app's language (ADR-0023), in the top bar. */
export function LanguageMenu({
  choice,
  onChoose,
}: {
  /** null: the system's. */
  choice: LanguageChoice;
  onChoose: (choice: LanguageChoice) => Promise<string | null>;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      {/* Named in both languages on purpose: it is the way out of the wrong one. */}
      <button
        type="button"
        className="update-chip"
        aria-label="Idioma / Language"
        title="Idioma / Language"
        onClick={() => setOpen(true)}
      >
        <Icon name="globe" size={16} />
      </button>
      {/* Into <body>, like the updates dialog: the top bar would hold it inside itself. */}
      {open &&
        createPortal(
          <Dialog title={tr("Idioma", "Language")} onClose={() => setOpen(false)}>
            <div className="cfg">
              <Choice
                options={picks()}
                value={choice ?? "system"}
                label={tr("Idioma", "Language")}
                disabled={false}
                onPick={(p) => void onChoose(p === "system" ? null : p).then(setError)}
              />
              <p className="cfg-hint">
                {tr(
                  "Vale para o app inteiro nesta máquina. Eventos já gravados no Histórico continuam no idioma em que foram escritos.",
                  "Applies to the whole app on this machine. Events already in the History keep the language they were written in.",
                )}
              </p>
              {error && (
                <p className="cfg-error" role="alert">
                  {error}
                </p>
              )}
            </div>
          </Dialog>,
          document.body,
        )}
    </>
  );
}

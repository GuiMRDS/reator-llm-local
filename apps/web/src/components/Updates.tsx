import { useState } from "react";
import { createPortal } from "react-dom";
import type { UpdateSettings } from "@reator-llm-local/shared";
import type { Updates } from "../hooks/useUpdates.ts";
import { CONSENT_TEXT, updateCard } from "../logic/update.ts";
import { Choice, type Option } from "./Choice.tsx";
import { Dialog } from "./Dialog.tsx";
import { Icon } from "./Icon.tsx";

type Check = NonNullable<UpdateSettings["check"]>;

const CHOICES: Option<Check>[] = [
  { id: "auto", name: "Automaticamente (ao abrir e a cada 6 h)" },
  { id: "manual", name: "Só quando eu pedir" },
];

/** The first question (ADR-0018): until it is answered, nothing is checked. */
export function UpdateConsent({
  onChoose,
  onClose,
}: {
  onChoose: (check: Check) => Promise<string | null>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const choose = (check: Check) => {
    setBusy(true);
    void onChoose(check).then((problem) => {
      setBusy(false);
      setError(problem);
      if (!problem) onClose();
    });
  };
  return (
    <Dialog title="Verificar se há versão nova do Reator?" label="Atualizações" onClose={onClose}>
      <div className="cfg">
        <p>{CONSENT_TEXT}</p>
        <p className="cfg-hint">Você pode mudar isso depois em Atualizações, no topo da tela.</p>
        {error && (
          <p className="cfg-error" role="alert">
            {error}
          </p>
        )}
        <div className="cfg-foot">
          <button type="button" className="btn sm" disabled={busy} onClick={() => choose("manual")}>
            Só quando eu pedir
          </button>
          <button
            type="button"
            className="btn sm primary"
            disabled={busy}
            onClick={() => choose("auto")}
          >
            Verificar automaticamente
          </button>
        </div>
      </div>
    </Dialog>
  );
}

/** The current step and its buttons, in the corner under the top bar. */
export function UpdateCard({ updates }: { updates: Updates }) {
  const card = updates.status && !updates.dismissed ? updateCard(updates.status) : null;
  if (!card) return null;
  return (
    <section className="update-card" data-tone={card.tone} aria-label="Atualização" role="status">
      <h2>{card.title}</h2>
      {card.body && <p>{card.body}</p>}
      {card.notes.length > 0 && (
        <ul className="update-notes" aria-label="O que mudou">
          {card.notes.map((n, i) => (
            <li key={i}>{n.replace(/^•\s*/, "")}</li>
          ))}
        </ul>
      )}
      {card.progress !== undefined && (
        <div
          className="update-progress"
          role="progressbar"
          aria-label="Download"
          aria-valuemin={0}
          aria-valuemax={100}
          {...(card.progress !== null && { "aria-valuenow": card.progress })}
        >
          <span style={{ width: `${card.progress ?? 0}%` }} />
        </div>
      )}
      {card.actions.length > 0 && (
        <div className="cfg-foot">
          {card.actions.map((a) => (
            <button
              key={a.id}
              type="button"
              className={`btn sm ${a.primary ? "primary" : ""}`}
              onClick={() => updates.act(a.id)}
            >
              {a.label}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

/** "Atualizações" in the top bar: the choice and "Procurar atualização agora". */
export function UpdatesMenu({ updates, check }: { updates: Updates; check: Check | null }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const s = updates.status;
  const news = s?.state.step === "available" || s?.state.step === "ready";
  const choose = (c: Check) => void updates.choose(c).then(setError);
  return (
    <>
      <button
        type="button"
        className={`update-chip ${news ? "on" : ""}`}
        aria-label={news ? "Atualizações: versão nova disponível" : "Atualizações"}
        title={s ? `Reator ${s.current} · Atualizações` : "Atualizações"}
        onClick={() => setOpen(true)}
      >
        <Icon name="update" size={16} />
        {news && <i className="update-dot" aria-hidden="true" />}
      </button>
      {/* Into <body>: the desktop top bar's backdrop-filter would hold a fixed dialog inside the
          bar and under the update card. */}
      {open &&
        createPortal(
          <Dialog
            title="Atualizações"
            label={s ? `Você usa a versão ${s.current}` : undefined}
            onClose={() => setOpen(false)}
          >
            <div className="cfg">
              <p className="label" id="update-check-label">
                Verificar se há versão nova
              </p>
              <Choice
                options={CHOICES}
                value={check}
                labelledBy="update-check-label"
                disabled={false}
                onPick={choose}
              />
              <p className="cfg-hint">{CONSENT_TEXT}</p>
              {error && (
                <p className="cfg-error" role="alert">
                  {error}
                </p>
              )}
              <div className="cfg-foot">
                <button
                  type="button"
                  className="btn sm primary"
                  disabled={s?.state.step === "checking" || s?.state.step === "downloading"}
                  onClick={() => {
                    updates.act("check");
                    setOpen(false);
                  }}
                >
                  Procurar atualização agora
                </button>
              </div>
            </div>
          </Dialog>,
          document.body,
        )}
    </>
  );
}

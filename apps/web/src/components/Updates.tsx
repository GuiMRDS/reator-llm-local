import { useState } from "react";
import { createPortal } from "react-dom";
import { tr, type UpdateSettings } from "@reator-llm-local/shared";
import type { Updates } from "../hooks/useUpdates.ts";
import { consentText, updateCard } from "../logic/update.ts";
import { Choice, type Option } from "./Choice.tsx";
import { Dialog } from "./Dialog.tsx";
import { Icon } from "./Icon.tsx";

type Check = NonNullable<UpdateSettings["check"]>;

const CHOICES: Option<Check>[] = [
  {
    id: "auto",
    get name() {
      return tr(
        "Automaticamente (ao abrir e a cada 6 h)",
        "Automatically (on opening and every 6 h)",
      );
    },
  },
  {
    id: "manual",
    get name() {
      return tr("Só quando eu pedir", "Only when I ask");
    },
  },
];

/**
 * The first question (ADR-0018): until it is answered, nothing is checked. A card in the corner,
 * never over the screen, and it doesn't take the focus: the first thing to see is the app.
 */
export function UpdateQuestion({ updates, onClose }: { updates: Updates; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // An update's own card (asked by hand) takes the same corner; the question waits for it.
  if (cardNow(updates)) return null;
  const choose = (check: Check) => {
    setBusy(true);
    void updates.choose(check).then((problem) => {
      setBusy(false);
      setError(problem);
      if (!problem) onClose();
    });
  };
  return (
    <section className="update-card question" aria-labelledby="update-question">
      <div className="update-head">
        <h2 id="update-question">
          {tr("Verificar se há versão nova do Reator?", "Check for new versions of the Reator?")}
        </h2>
        <button
          type="button"
          className="update-close"
          aria-label={tr("Perguntar depois", "Ask later")}
          title={tr("Perguntar depois", "Ask later")}
          onClick={onClose}
        >
          <Icon name="x" size={14} />
        </button>
      </div>
      <p>{consentText()}</p>
      <p className="cfg-hint">
        {tr(
          "Você pode mudar isso depois em Atualizações, no topo da tela.",
          "You can change this later in Updates, at the top of the screen.",
        )}
      </p>
      {error && (
        <p className="cfg-error" role="alert">
          {error}
        </p>
      )}
      <div className="cfg-foot">
        <button type="button" className="btn sm" disabled={busy} onClick={() => choose("manual")}>
          {tr("Só quando eu pedir", "Only when I ask")}
        </button>
        <button
          type="button"
          className="btn sm primary"
          disabled={busy}
          onClick={() => choose("auto")}
        >
          {tr("Verificar automaticamente", "Check automatically")}
        </button>
      </div>
    </section>
  );
}

const cardNow = (updates: Updates) =>
  updates.status && !updates.dismissed ? updateCard(updates.status) : null;

/** The current step and its buttons, in the corner under the top bar. */
export function UpdateCard({ updates }: { updates: Updates }) {
  const card = cardNow(updates);
  if (!card) return null;
  return (
    <section
      className="update-card"
      data-tone={card.tone}
      aria-label={tr("Atualização", "Update")}
      role="status"
    >
      <h2>{card.title}</h2>
      {card.body && <p>{card.body}</p>}
      {card.notes.length > 0 && (
        <ul className="update-notes" aria-label={tr("O que mudou", "What changed")}>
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
  const news = ["available", "ready", "installed"].includes(s?.state.step ?? "");
  const choose = (c: Check) => void updates.choose(c).then(setError);
  return (
    <>
      <button
        type="button"
        className={`update-chip ${news ? "on" : ""}`}
        aria-label={
          news
            ? tr("Atualizações: versão nova disponível", "Updates: new version available")
            : tr("Atualizações", "Updates")
        }
        title={
          s
            ? tr(`Reator ${s.current} · Atualizações`, `Reator ${s.current} · Updates`)
            : tr("Atualizações", "Updates")
        }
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
            title={tr("Atualizações", "Updates")}
            label={
              s
                ? tr(`Você usa a versão ${s.current}`, `You are using version ${s.current}`)
                : undefined
            }
            onClose={() => setOpen(false)}
          >
            <div className="cfg">
              <p className="label" id="update-check-label">
                {tr("Verificar se há versão nova", "Check for new versions")}
              </p>
              <Choice
                options={CHOICES}
                value={check}
                labelledBy="update-check-label"
                disabled={false}
                onPick={choose}
              />
              <p className="cfg-hint">{consentText()}</p>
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
                  {tr("Procurar atualização agora", "Check for an update now")}
                </button>
              </div>
            </div>
          </Dialog>,
          document.body,
        )}
    </>
  );
}

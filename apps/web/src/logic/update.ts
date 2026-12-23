/**
 * The in-app update in the user's words (ADR-0018). Pure: unit-tested. Only the desktop app
 * has an updater; a browser tab on the same address shows none of this.
 */
import type { SettingsView, UpdateStatus } from "@reator-llm-local/shared";
import { fmtNum } from "./present.ts";

/** What the first question says is sent. It must stay exact: it is the app's only promise. */
export const CONSENT_TEXT =
  "O Reator pergunta ao GitHub Releases se há versão nova. O GitHub vê o seu endereço IP, como em qualquer site; nada sobre seus modelos, seu histórico ou sua máquina é enviado. Nada é baixado ou instalado sem um clique seu.";

/** The first question shows until it is answered, and only in the desktop app. */
export const needsConsent = (settings: SettingsView | null, inDesktop: boolean) =>
  inDesktop && settings !== null && settings.updates.check === null;

export type UpdateActionId =
  "check" | "download" | "cancel" | "skip" | "install" | "later" | "openFolder" | "dismiss";

export interface UpdateCard {
  title: string;
  body: string | null;
  /** What changed, line by line. */
  notes: string[];
  /** 0–100 while downloading; null when the size isn't known yet. */
  progress: number | null | undefined;
  actions: { id: UpdateActionId; label: string; primary?: boolean }[];
  /** "alert" for something the user should read now. */
  tone: "info" | "alert";
}

const MAX_NOTES = 8;

/** The card for the current step; null when there is nothing to show. */
export function updateCard(s: UpdateStatus): UpdateCard | null {
  const st = s.state;
  const base = { body: null, notes: [], progress: undefined, tone: "info" as const };
  switch (st.step) {
    case "idle":
      return null;
    case "checking":
      return { ...base, title: "Procurando atualização…", actions: [] };
    case "latest":
      return {
        ...base,
        title: `Você está na versão mais recente (${s.current}).`,
        actions: [{ id: "dismiss", label: "Fechar" }],
      };
    case "available": {
      const lines = (st.notes ?? "").split("\n").filter(Boolean);
      return {
        ...base,
        title: `Versão ${st.version} disponível`,
        body: s.pageOnly
          ? `Você está na ${s.current}. Baixe a nova na página do release e instale por cima: seus dados continuam. O Reator não baixa nem instala nada sozinho aqui.`
          : s.portable
            ? `Você usa a versão portátil (${s.current}): ela não se substitui. O novo arquivo vai para a pasta Downloads, conferido pelo SHA-256 do release.`
            : `Você está na ${s.current}. O download é feito em segundo plano e conferido pelo SHA-512 do release; instalar é outro clique.`,
        notes:
          lines.length > MAX_NOTES
            ? [...lines.slice(0, MAX_NOTES), `… e mais ${fmtNum(lines.length - MAX_NOTES)}`]
            : lines,
        actions: [
          {
            id: "download",
            label: s.pageOnly ? "Abrir a página do release" : "Baixar",
            primary: true,
          },
          { id: "skip", label: "Agora não" },
        ],
      };
    }
    case "downloading":
      return {
        ...base,
        title: `Baixando a versão ${st.version}…`,
        body: st.percent === null ? null : `${fmtNum(st.percent)}%`,
        progress: st.percent,
        actions: [{ id: "cancel", label: "Cancelar" }],
      };
    case "ready":
      return {
        ...base,
        title: "Atualização pronta",
        body: `A versão ${st.version} foi baixada e conferida. Reiniciar fecha o Reator, instala e abre de novo; os Runtimes e os modelos carregados continuam como estão.`,
        actions: [
          { id: "install", label: "Reiniciar e atualizar", primary: true },
          { id: "dismiss", label: "Depois" },
        ],
      };
    case "waiting":
      return {
        ...base,
        title: "Esperando para reiniciar",
        body: `Esperando: ${st.reason}. A atualização começa sozinha quando terminar.`,
        actions: [{ id: "later", label: "Depois" }],
      };
    case "saved":
      return {
        ...base,
        title: `Versão ${st.version} salva`,
        body: `O arquivo foi conferido e está em ${st.file}. Feche este Reator e abra o novo quando quiser.`,
        actions: [
          { id: "openFolder", label: "Abrir pasta", primary: true },
          { id: "dismiss", label: "Fechar" },
        ],
      };
    case "blocked":
      return {
        ...base,
        tone: "alert",
        title: `A versão ${st.version} não foi instalada`,
        body: st.message,
        actions: [
          { id: "openFolder", label: "Abrir pasta", primary: true },
          { id: "install", label: "Tentar de novo" },
          { id: "dismiss", label: "Fechar" },
        ],
      };
    case "error":
      return {
        ...base,
        tone: "alert",
        title: st.retry === "check" ? "Não foi possível verificar" : "O download falhou",
        body: st.message,
        actions: [
          { id: st.retry, label: "Tentar de novo", primary: true },
          { id: "dismiss", label: "Fechar" },
        ],
      };
  }
}

/** A key that changes when the card means something new, so a dismissed card can come back. */
export const cardKey = (s: UpdateStatus) =>
  `${s.state.step}:${"version" in s.state ? (s.state.version ?? "") : ""}`;

/**
 * The in-app update in the user's words (ADR-0018). Pure: unit-tested. The
 * desktop window and the browser tabs of the Daemon it started show the same (ADR-0024).
 */
import {
  language,
  tr,
  type SettingsView,
  type UpdateCommand,
  type UpdatePackage,
  type UpdateStatus,
} from "@reator-llm-local/shared";
import { fmtNum } from "./present.ts";

/** What the first question says is sent. It must stay exact: it is the app's only promise. */
export const consentText = () =>
  tr(
    "O Reator pergunta ao GitHub Releases se há versão nova. O GitHub vê o seu endereço IP, como em qualquer site; nada sobre seus modelos, seu histórico ou sua máquina é enviado. Nada é baixado ou instalado sem um clique seu.",
    "The Reator asks GitHub Releases whether there is a new version. GitHub sees your IP address, as on any site; nothing about your models, your history or your machine is sent. Nothing is downloaded or installed without a click of yours.",
  );

/** The first question shows until it is answered, and only where the Reator can update itself. */
export const needsConsent = (settings: SettingsView | null, available: boolean) =>
  available && settings !== null && settings.updates.check === null;

export type UpdateActionId = Exclude<UpdateCommand, "policyChanged"> | "dismiss";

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

/**
 * The release's notes in the app's language. scripts/release-notes.mjs writes Portuguese, then
 * "English", then "SHA-256", each title on a line of its own; the hashes (whose
 * table repeats "SHA-256") aren't what changed.
 * Notes without those titles (older releases) come whole.
 */
export function notesLines(notes: string | null): string[] {
  const lines = (notes ?? "").split("\n").filter(Boolean);
  const hashes = lines.indexOf("SHA-256");
  const changes = hashes < 0 ? lines : lines.slice(0, hashes);
  const english = changes.indexOf("English");
  if (english < 0) return changes;
  const mine = language() === "en" ? changes.slice(english + 1) : changes.slice(0, english);
  return mine.length > 0 ? mine : changes;
}

/** Running from source (ADR-0024): what the click does, before it is given. */
const sourceOffer = (current: string, restarts: boolean) =>
  restarts
    ? tr(
        `Você está na ${current}, rodando pelo código-fonte. Atualizar agora baixa o código do GitHub e as dependências do npm, compila numa pasta separada e só troca quando estiver pronto; depois espera o que estiver em andamento e reinicia o Reator. Os Runtimes continuam como estão.`,
        `You are on ${current}, running from source. Update now downloads the code from GitHub and the dependencies from npm, builds in a separate folder and only swaps when it is ready; then it waits for anything in progress and restarts the Reator. The Runtimes stay as they are.`,
      )
    : tr(
        `Você está na ${current}, rodando pelo código-fonte. Atualizar agora baixa o código do GitHub e as dependências do npm, compila numa pasta separada e só troca quando estiver pronto. Este Daemon foi aberto sem o npm start, então reiniciar fica com você.`,
        `You are on ${current}, running from source. Update now downloads the code from GitHub and the dependencies from npm, builds in a separate folder and only swaps when it is ready. This Daemon was opened without npm start, so restarting it is up to you.`,
      );
const sourceReady = (version: string, restarts: boolean) =>
  restarts
    ? tr(
        `A versão ${version} foi baixada e compilada. Reiniciar troca os arquivos e abre o Reator de novo; se ela não abrir, a atual volta. Os Runtimes e os modelos carregados continuam como estão.`,
        `Version ${version} was downloaded and built. Restarting swaps the files and opens the Reator again; if it doesn't open, the current one comes back. The Runtimes and the loaded models stay as they are.`,
      )
    : tr(
        `A versão ${version} foi baixada e compilada. Atualizar troca os arquivos; depois você reinicia o Daemon.`,
        `Version ${version} was downloaded and built. Updating swaps the files; then you restart the Daemon.`,
      );

/**
 * The Linux and macOS packages (ADR-0024): what each click does, before it is given, because the
 * system's own installer or Finder takes part.
 */
const packageWords = (kind: UpdatePackage, current: string, version: string) =>
  ({
    appimage: {
      offer: tr(
        `Você está na ${current}. Atualizar agora baixa, confere pelo SHA-256 do release, espera o que estiver em andamento, troca este AppImage e reinicia o Reator. Os Runtimes continuam como estão.`,
        `You are on ${current}. Update now downloads, checks against the release's SHA-256, waits for anything in progress, replaces this AppImage and restarts the Reator. The Runtimes stay as they are.`,
      ),
      then: tr(
        "Quando terminar, o Reator reinicia sozinho.",
        "When it ends, the Reator restarts by itself.",
      ),
      ready: tr(
        `A versão ${version} foi baixada e conferida. Reiniciar troca este AppImage e abre o Reator de novo; os Runtimes e os modelos carregados continuam como estão.`,
        `Version ${version} was downloaded and checked. Restarting replaces this AppImage and opens the Reator again; the Runtimes and the loaded models stay as they are.`,
      ),
      install: tr("Reiniciar e atualizar", "Restart and update"),
      installing: tr(
        "O Reator fecha e abre de novo sozinho. Os Runtimes continuam ligados.",
        "The Reator closes and opens again by itself. The Runtimes stay on.",
      ),
    },
    deb: {
      offer: tr(
        `Você está na ${current}. Atualizar agora baixa o pacote para Downloads, confere pelo SHA-256 do release e abre o instalador do sistema, que pede a sua senha (o Reator nunca pede). Depois é só reiniciar por aqui.`,
        `You are on ${current}. Update now downloads the package to Downloads, checks it against the release's SHA-256 and opens the system's installer, which asks for your password (the Reator never does). Then you restart from here.`,
      ),
      then: tr(
        "Quando terminar, o instalador do sistema abre.",
        "When it ends, the system's installer opens.",
      ),
      ready: tr(
        `A versão ${version} foi baixada e conferida. O instalador do sistema pede a sua senha; o Reator continua aberto.`,
        `Version ${version} was downloaded and checked. The system's installer asks for your password; the Reator stays open.`,
      ),
      install: tr("Abrir o instalador", "Open the installer"),
      installing: tr("Abrindo o instalador do sistema.", "Opening the system's installer."),
    },
    dmg: {
      offer: tr(
        `Você está na ${current}. Atualizar agora baixa o .dmg para Downloads, confere pelo SHA-256 do release, abre o arquivo e fecha o Reator, porque o macOS não troca um app aberto. Arraste a versão nova para Aplicativos e abra o Reator de novo. Os Runtimes continuam ligados.`,
        `You are on ${current}. Update now downloads the .dmg to Downloads, checks it against the release's SHA-256, opens the file and closes the Reator, because macOS doesn't replace an open app. Drag the new version to Applications and open the Reator again. The Runtimes stay on.`,
      ),
      then: tr(
        "Quando terminar, o .dmg abre e o Reator fecha.",
        "When it ends, the .dmg opens and the Reator closes.",
      ),
      ready: tr(
        `A versão ${version} foi baixada e conferida. O .dmg abre e o Reator fecha: arraste a versão nova para Aplicativos e abra o Reator de novo.`,
        `Version ${version} was downloaded and checked. The .dmg opens and the Reator closes: drag the new version to Applications and open the Reator again.`,
      ),
      install: tr("Abrir o .dmg e fechar", "Open the .dmg and close"),
      installing: tr(
        "O .dmg abre e o Reator fecha. Arraste a versão nova para Aplicativos e abra o Reator de novo. Os Runtimes continuam ligados.",
        "The .dmg opens and the Reator closes. Drag the new version to Applications and open the Reator again. The Runtimes stay on.",
      ),
    },
  })[kind];

/** The card for the current step; null when there is nothing to show. */
export function updateCard(s: UpdateStatus): UpdateCard | null {
  const st = s.state;
  const base = { body: null, notes: [], progress: undefined, tone: "info" as const };
  const pack =
    s.package && "version" in st ? packageWords(s.package, s.current, st.version ?? "") : null;
  switch (st.step) {
    case "idle":
      return null;
    case "checking":
      return {
        ...base,
        title: tr("Procurando atualização…", "Checking for an update…"),
        actions: [],
      };
    case "latest":
      return {
        ...base,
        title: tr(
          `Você está na versão mais recente (${s.current}).`,
          `You are on the latest version (${s.current}).`,
        ),
        actions: [{ id: "dismiss", label: tr("Fechar", "Close") }],
      };
    case "available": {
      const { source } = s;
      const lines = notesLines(st.notes);
      return {
        ...base,
        title: tr(`Versão ${st.version} disponível`, `Version ${st.version} available`),
        body: source
          ? (source.problem ?? sourceOffer(s.current, source.restarts))
          : pack
            ? pack.offer
            : s.pageOnly
              ? tr(
                  `Você está na ${s.current}. Baixe a nova na página do release e instale por cima: seus dados continuam. O Reator não baixa nem instala nada sozinho aqui.`,
                  `You are on ${s.current}. Download the new one from the release page and install it over this one: your data stays. The Reator doesn't download or install anything by itself here.`,
                )
              : s.portable
                ? tr(
                    `Você usa a versão portátil (${s.current}): ela não se substitui. O novo arquivo vai para a pasta Downloads, conferido pelo SHA-256 do release.`,
                    `You are using the portable version (${s.current}): it doesn't replace itself. The new file goes to the Downloads folder, checked against the release's SHA-256.`,
                  )
                : tr(
                    `Você está na ${s.current}. Atualizar agora baixa, confere pelo SHA-512 do release, espera o que estiver em andamento e reinicia o Reator. Os Runtimes continuam como estão.`,
                    `You are on ${s.current}. Update now downloads, checks against the release's SHA-512, waits for anything in progress and restarts the Reator. The Runtimes stay as they are.`,
                  ),
        notes:
          lines.length > MAX_NOTES
            ? [
                ...lines.slice(0, MAX_NOTES),
                tr(
                  `… e mais ${fmtNum(lines.length - MAX_NOTES)}`,
                  `… and ${fmtNum(lines.length - MAX_NOTES)} more`,
                ),
              ]
            : lines,
        actions: [
          ...(source?.problem
            ? []
            : s.pageOnly || s.portable
              ? [
                  {
                    id: "download" as const,
                    label: s.pageOnly
                      ? tr("Abrir a página do release", "Open the release page")
                      : tr("Baixar", "Download"),
                    primary: true,
                  },
                ]
              : [
                  {
                    id: "updateNow" as const,
                    label: tr("Atualizar agora", "Update now"),
                    primary: true,
                  },
                  { id: "download" as const, label: tr("Só baixar", "Download only") },
                ]),
          { id: "skip", label: tr("Agora não", "Not now") },
        ],
      };
    }
    case "downloading":
      return {
        ...base,
        title: s.source
          ? tr(`Preparando a versão ${st.version}…`, `Preparing version ${st.version}…`)
          : tr(`Baixando a versão ${st.version}…`, `Downloading version ${st.version}…`),
        body:
          [
            st.percent === null ? null : `${fmtNum(st.percent)}%`,
            st.phase ? `${st.phase}…` : null,
            st.thenInstall && s.source?.restarts !== false
              ? (pack?.then ??
                tr(
                  "Quando terminar, o Reator reinicia sozinho.",
                  "When it ends, the Reator restarts by itself.",
                ))
              : null,
          ]
            .filter(Boolean)
            .join(" · ") || null,
        progress: st.percent,
        actions: [{ id: "cancel", label: tr("Cancelar", "Cancel") }],
      };
    case "ready":
      return {
        ...base,
        title: tr("Atualização pronta", "Update ready"),
        body: s.source
          ? sourceReady(st.version, s.source.restarts)
          : pack
            ? pack.ready
            : tr(
                `A versão ${st.version} foi baixada e conferida. Reiniciar fecha o Reator, instala e abre de novo; os Runtimes e os modelos carregados continuam como estão.`,
                `Version ${st.version} was downloaded and checked. Restarting closes the Reator, installs and opens it again; the Runtimes and the loaded models stay as they are.`,
              ),
        actions: [
          {
            id: "install",
            label:
              s.source?.restarts === false
                ? tr("Atualizar", "Update")
                : (pack?.install ?? tr("Reiniciar e atualizar", "Restart and update")),
            primary: true,
          },
          { id: "dismiss", label: tr("Depois", "Later") },
        ],
      };
    case "waiting":
      return {
        ...base,
        title: tr("Esperando para reiniciar", "Waiting to restart"),
        body: tr(
          `Esperando: ${st.reason}. A atualização começa sozinha quando terminar.`,
          `Waiting: ${st.reason}. The update starts by itself when it ends.`,
        ),
        actions: [{ id: "later", label: tr("Depois", "Later") }],
      };
    case "installing":
      return {
        ...base,
        title: tr(`Instalando a versão ${st.version}…`, `Installing version ${st.version}…`),
        body:
          s.source?.restarts === false
            ? null
            : pack && !st.restarting
              ? pack.installing
              : tr(
                  "O Reator fecha e abre de novo sozinho. Os Runtimes continuam ligados.",
                  "The Reator closes and opens again by itself. The Runtimes stay on.",
                ),
        actions: [],
      };
    case "opened":
      return {
        ...base,
        title: tr("Termine no instalador do sistema", "Finish in the system's installer"),
        body: tr(
          `A versão ${st.version} está aberta no instalador do sistema. Quando ele terminar, o botão para reiniciar aparece aqui.`,
          `Version ${st.version} is open in the system's installer. When it finishes, the button to restart shows up here.`,
        ),
        actions: [
          { id: "install", label: tr("Abrir de novo", "Open again") },
          { id: "openFolder", label: tr("Abrir pasta", "Open folder") },
          { id: "dismiss", label: tr("Fechar", "Close") },
        ],
      };
    case "installed":
      return {
        ...base,
        title: tr(`Versão ${st.version} instalada`, `Version ${st.version} installed`),
        body: tr(
          "Reinicie o Reator para usá-la. Os Runtimes e os modelos carregados continuam como estão.",
          "Restart the Reator to use it. The Runtimes and the loaded models stay as they are.",
        ),
        actions: [
          { id: "install", label: tr("Reiniciar", "Restart"), primary: true },
          { id: "dismiss", label: tr("Depois", "Later") },
        ],
      };
    case "restart":
      return {
        ...base,
        title: tr(`Versão ${st.version} no lugar`, `Version ${st.version} in place`),
        body: tr(
          "Falta reiniciar: feche o Daemon e abra de novo com npm start. Esta página recarrega sozinha. Os Runtimes continuam ligados.",
          "One step left: close the Daemon and open it again with npm start. This page reloads by itself. The Runtimes stay on.",
        ),
        actions: [{ id: "dismiss", label: tr("Fechar", "Close") }],
      };
    case "saved":
      return {
        ...base,
        title: tr(`Versão ${st.version} salva`, `Version ${st.version} saved`),
        body: tr(
          `O arquivo foi conferido e está em ${st.file}. Feche este Reator e abra o novo quando quiser.`,
          `The file was checked and is at ${st.file}. Close this Reator and open the new one whenever you like.`,
        ),
        actions: [
          { id: "openFolder", label: tr("Abrir pasta", "Open folder"), primary: true },
          { id: "dismiss", label: tr("Fechar", "Close") },
        ],
      };
    case "blocked":
      return {
        ...base,
        tone: "alert",
        title: tr(
          `A versão ${st.version} não foi instalada`,
          `Version ${st.version} wasn't installed`,
        ),
        body: st.message,
        actions: [
          ...(s.source
            ? []
            : [
                {
                  id: "openFolder" as const,
                  label: tr("Abrir pasta", "Open folder"),
                  primary: true,
                },
              ]),
          { id: "install", label: tr("Tentar de novo", "Try again") },
          { id: "dismiss", label: tr("Fechar", "Close") },
        ],
      };
    case "error":
      return {
        ...base,
        tone: "alert",
        title:
          st.retry === "check"
            ? tr("Não foi possível verificar", "Couldn't check")
            : s.source
              ? tr("Não foi possível preparar a versão nova", "Couldn't get the new version ready")
              : tr("O download falhou", "The download failed"),
        body: st.message,
        actions: [
          { id: st.retry, label: tr("Tentar de novo", "Try again"), primary: true },
          { id: "dismiss", label: tr("Fechar", "Close") },
        ],
      };
  }
}

/** A key that changes when the card means something new, so a dismissed card can come back. */
export const cardKey = (s: UpdateStatus) =>
  `${s.state.step}:${"version" in s.state ? (s.state.version ?? "") : ""}`;

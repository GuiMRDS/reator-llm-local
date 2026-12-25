/**
 * The in-app update (ADR-0018, ADR-0024), without Electron: the desktop app and the starter of
 * `npm start` hand it the real feed, the Daemon's settings and the install, tests hand it fakes.
 *
 * Nothing happens without the user: a check only with their consent (or their click), a download
 * only after "Atualizar agora" or "Só baixar", an install only after "Atualizar agora" or
 * "Reiniciar e atualizar". It never installs on quit, never restarts without one of those clicks,
 * and never switches a Runtime off: only the Reator is replaced, the Runtimes keep running
 * (ADR-0006) and the new Daemon adopts them.
 */
import {
  tr,
  type UpdatePackage,
  type UpdateSettings,
  type UpdateStatus,
  type UpdateStep,
} from "@reator-llm-local/shared";

/** 0–100 or null (unknown), and what is being done now, when there is more than a download. */
export type OnProgress = (percent: number | null, phase?: string) => void;

/** Where new versions come from (electron-updater, or the source checkout). */
export interface UpdateFeed {
  /** The newest version when it is newer than this one; null when this is the newest. */
  check(): Promise<{ version: string; notes: string | null } | null>;
  /** Gets the new version ready (the installer, its SHA-512 checked) and resolves with its path. */
  download(onProgress: OnProgress, version: string): Promise<string>;
  cancel(): void;
}

/** The portable exe's update: the new .exe saved to Downloads, its SHA-256 checked. */
export interface PortableSaver {
  save(version: string, onProgress: OnProgress): Promise<string>;
  cancel(): void;
}

export interface UpdateDeps {
  current: string;
  portable: boolean;
  feed: UpdateFeed;
  saver: PortableSaver;
  /** Set where the app can't replace itself: opens the release's page instead of downloading. */
  openPage?: (version: string) => Promise<void>;
  /** Which Linux or macOS package this is (ADR-0024). */
  package?: UpdatePackage;
  /**
   * Set where `launch` only opens the system's installer (`.deb`): whether the user finished it,
   * and how the app opens again in the new version.
   */
  system?: { installed(version: string): Promise<boolean>; restart(): void };
  /** Running from the source checkout (ADR-0024): why it can't update, and whether it restarts. */
  source?: () => NonNullable<UpdateStatus["source"]>;
  /** Why `launch` failed, in the user's words. Default: the Windows installer's reasons. */
  explainLaunch?: (err: unknown) => string;
  /** The user's choice, read from the Daemon's settings each time. */
  policy(): Promise<UpdateSettings>;
  /** "Agora não": this version is set aside until a newer one. */
  skip(version: string): Promise<void>;
  /** Why installing now would cut something short (a load, a test, a download); null if not. */
  busy(): Promise<string | null>;
  /** Opens the installer or swaps the version; resolves once done, rejects when it couldn't. */
  launch(file: string): Promise<void>;
  quit(): void;
  publish(status: UpdateStatus): void;
  wait(ms: number): Promise<void>;
  now(): Date;
}

/** How often "Reiniciar e atualizar" looks again while something is running. */
export const BUSY_POLL_MS = 2000;
/** Before the app closes: long enough for "Instalando…" to reach the browser tabs. */
export const TELL_MS = 300;
/** The first timer check waits for the page and the Daemon to settle. */
export const FIRST_CHECK_MS = 10_000;
/** "Verificar automaticamente": at start and every 6 h. */
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

/** What changed, as plain text: GitHub's release notes come as HTML. */
export function notesText(notes: unknown): string | null {
  const raw = Array.isArray(notes)
    ? notes
        .map((n: unknown) => (n && typeof n === "object" && "note" in n ? String(n.note) : ""))
        .join("\n")
    : typeof notes === "string"
      ? notes
      : "";
  const text = raw
    .replace(/<\/(p|li|h\d|tr)>|<br\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .join("\n");
  return text || null;
}

/** The error in the user's words, for the step that failed. */
export function explain(err: unknown, stage: "check" | "download"): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/sha512 checksum mismatch|sha-?256|não confere/i.test(msg)) {
    return tr(
      "O arquivo baixado não confere com o código publicado no release e foi descartado. Tente baixar de novo.",
      "The downloaded file doesn't match the code published in the release and was discarded. Try downloading it again.",
    );
  }
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ECONNRESET|net::|fetch failed|getaddrinfo/i.test(msg)) {
    return stage === "check"
      ? tr(
          "Não foi possível falar com o GitHub. Confira a internet e tente de novo.",
          "Couldn't reach GitHub. Check the internet connection and try again.",
        )
      : tr(
          "O download parou: a conexão com o GitHub caiu. Tente de novo.",
          "The download stopped: the connection to GitHub dropped. Try again.",
        );
  }
  return stage === "check"
    ? tr(
        `Não foi possível verificar se há versão nova: ${msg}`,
        `Couldn't check for a new version: ${msg}`,
      )
    : tr(`Não foi possível baixar a atualização: ${msg}`, `Couldn't download the update: ${msg}`);
}

/** Why the installer didn't open, and what the user can do. */
export function blockedMessage(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  // What Smart App Control's block looks like to `spawn` (measured: UNKNOWN, Code Integrity
  // event 3077). Its verdict is per file, so the same file is refused from Explorer too.
  if (code === "UNKNOWN" || code === "EACCES" || code === "EPERM") {
    return tr(
      "O Controle Inteligente de Aplicativos do Windows bloqueou o instalador, que ainda não é assinado. Ele decide pela reputação de cada arquivo, então abrir pela pasta também é recusado. Continue nesta versão: nada mudou nela, e uma próxima versão pode passar. Não desligue essa proteção por causa do Reator.",
      "Windows Smart App Control blocked the installer, which isn't signed yet. It decides by each file's reputation, so opening it from the folder is refused too. Stay on this version: nothing changed in it, and a next version may pass. Don't turn this protection off because of the Reator.",
    );
  }
  const why = typeof code === "string" ? ` (${code})` : "";
  return tr(
    `Não foi possível abrir o instalador${why}. O arquivo foi baixado e conferido e continua na pasta: abra-a e execute-o.`,
    `Couldn't open the installer${why}. The file was downloaded and checked and is still in the folder: open it and run the file.`,
  );
}

export class UpdateController {
  private step: UpdateStep = { step: "idle" };
  /** The file a download produced (installed: the installer; portable: the new .exe). */
  private file: string | null = null;
  /** The system already installed the new version: only the restart is left. */
  private inPlace = false;
  /** Bumped by "Depois" or "Cancelar", so a waiting install or a download stops. */
  private generation = 0;

  constructor(private readonly d: UpdateDeps) {}

  status(): UpdateStatus {
    return {
      current: this.d.current,
      portable: this.d.portable,
      ...(this.d.openPage && { pageOnly: true }),
      ...(this.d.package && { package: this.d.package }),
      ...(this.d.source && { source: this.d.source() }),
      state: this.step,
    };
  }

  private set(step: UpdateStep) {
    this.step = step;
    this.d.publish(this.status());
  }

  /** In the middle of something the user started: a timer doesn't interrupt it. */
  private get engaged() {
    return [
      "checking",
      "available",
      "downloading",
      "ready",
      "waiting",
      "installing",
      "restart",
      "opened",
      "installed",
      "saved",
      "blocked",
    ].includes(this.step.step);
  }

  /**
   * The timer's check (at start and every 6 h): only with "Verificar automaticamente", and a
   * version set aside with "Agora não" stays quiet.
   */
  async scheduledCheck(): Promise<void> {
    const policy = await this.d.policy().catch(() => null);
    if (policy?.check !== "auto" || this.engaged) return;
    await this.run(policy.skipped);
  }

  /** "Procurar atualização agora": the click is the consent for this one check. */
  async checkNow(): Promise<void> {
    if (["checking", "downloading", "installing", "restart", "installed"].includes(this.step.step))
      return;
    await this.run(null);
  }

  private async run(skipped: string | null) {
    this.set({ step: "checking" });
    try {
      const found = await this.d.feed.check();
      if (!found || found.version === skipped) {
        this.set(
          found ? { step: "idle" } : { step: "latest", checkedAt: this.d.now().toISOString() },
        );
        return;
      }
      this.set({ step: "available", version: found.version, notes: found.notes });
    } catch (err) {
      this.set({ step: "error", message: explain(err, "check"), retry: "check", version: null });
    }
  }

  /**
   * "Atualizar agora" (ADR-0024): one click for the download, its check and the install, which
   * still waits for what is running. Where the app can't replace itself it is only the download.
   */
  async updateNow(): Promise<void> {
    if (this.step.step === "ready") return this.install();
    if (await this.fetchUpdate(true)) await this.install();
  }

  /** "Só baixar": in the background, with progress; the SHA is checked before it is done. */
  async download(): Promise<void> {
    await this.fetchUpdate(false);
  }

  /** True when this download ended with an installer ready to open. */
  private async fetchUpdate(thenInstall: boolean): Promise<boolean> {
    const s = this.step;
    const version = s.step === "available" || s.step === "error" ? s.version : null;
    if (!version || this.d.source?.().problem) return false;
    if (this.d.openPage) {
      await this.d.openPage(version);
      this.set({ step: "idle" });
      return false;
    }
    const gen = ++this.generation;
    const installs = thenInstall && !this.d.portable;
    const flag = installs ? { thenInstall: true } : {};
    this.set({ step: "downloading", version, percent: null, ...flag });
    const progress: OnProgress = (percent, phase) => {
      if (gen === this.generation && this.step.step === "downloading") {
        this.set({ step: "downloading", version, percent, ...flag, ...(phase && { phase }) });
      }
    };
    try {
      const file = this.d.portable
        ? await this.d.saver.save(version, progress)
        : await this.d.feed.download(progress, version);
      if (gen !== this.generation) return false; // cancelled meanwhile
      this.file = file;
      this.set(this.d.portable ? { step: "saved", version, file } : { step: "ready", version });
      return !this.d.portable;
    } catch (err) {
      if (gen !== this.generation) return false;
      const retry = installs ? "updateNow" : "download";
      this.set({ step: "error", message: explain(err, "download"), retry, version });
      return false;
    }
  }

  /** "Cancelar" on the download: back to the offer, nothing kept. */
  cancel(): void {
    const s = this.step;
    if (s.step !== "downloading") return;
    this.generation++;
    if (this.d.portable) this.d.saver.cancel();
    else this.d.feed.cancel();
    this.set({ step: "available", version: s.version, notes: null });
  }

  /** "Agora não": this version is set aside until a newer one. */
  async skip(): Promise<void> {
    const s = this.step;
    if (s.step !== "available") return;
    await this.d.skip(s.version).catch(() => {});
    this.set({ step: "idle" });
  }

  /** "Depois": the update stays ready; a waiting install stops waiting. */
  later(): void {
    const s = this.step;
    if (s.step !== "waiting") return;
    this.generation++;
    this.set({ step: this.inPlace ? "installed" : "ready", version: s.version });
  }

  /**
   * "Reiniciar e atualizar": waits while a load, a Teste de modelo or a download runs (and says
   * which), then opens the installer and quits only once it runs. If Windows refuses to open
   * it, the app stays open and says so.
   */
  async install(): Promise<void> {
    const s = this.step;
    if (!["ready", "blocked", "opened", "installed"].includes(s.step) || !("version" in s)) return;
    if (!this.file || !s.version) return;
    const { version } = s;
    const gen = ++this.generation;
    for (;;) {
      const reason = await this.d.busy().catch(() => null);
      if (gen !== this.generation) return;
      if (!reason) break;
      this.set({ step: "waiting", version, reason });
      await this.d.wait(BUSY_POLL_MS);
      if (gen !== this.generation) return;
    }
    this.set({ step: "installing", version, ...(this.inPlace && { restarting: true }) });
    await this.d.wait(TELL_MS);
    if (this.inPlace) {
      this.d.system?.restart();
      this.d.quit();
      return;
    }
    try {
      await this.d.launch(this.file);
    } catch (err) {
      const message = (this.d.explainLaunch ?? blockedMessage)(err);
      this.set({ step: "blocked", version, file: this.file, message });
      return;
    }
    if (this.d.source?.().restarts === false) {
      this.set({ step: "restart", version });
      return;
    }
    if (this.d.system) {
      this.set({ step: "opened", version, file: this.file });
      void this.watch(version);
      return;
    }
    this.d.quit();
  }

  /** The system's installer has it: "Reiniciar" shows up when the user finishes there. */
  private async watch(version: string): Promise<void> {
    const gen = this.generation;
    while (gen === this.generation && this.step.step === "opened") {
      if (await this.d.system?.installed(version)) {
        if (gen !== this.generation) return;
        this.inPlace = true;
        this.set({ step: "installed", version });
        return;
      }
      await this.d.wait(BUSY_POLL_MS);
    }
  }

  /** The file to show with "Abrir pasta". */
  get downloadedFile(): string | null {
    return this.file;
  }
}

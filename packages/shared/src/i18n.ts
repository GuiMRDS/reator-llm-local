/**
 * The app's language (ADR-0023). Each process (Daemon, web page, desktop shell) has one current
 * language, and every text is written with both versions side by side: `tr("Ligado", "On")`. A
 * missing translation is a type error, not a hole on screen.
 *
 * `tr` answers for the language of the moment, so never call it while a module loads: a constant
 * would keep the language the process started with. Use a function or a getter.
 */

export const LANGUAGES = ["pt-BR", "en"] as const;
export type Language = (typeof LANGUAGES)[number];

let current: Language = "pt-BR";

export const language = (): Language => current;

export function setLanguage(next: Language): void {
  current = next;
}

/** The text in the current language. */
export const tr = (pt: string, en: string): string => (current === "en" ? en : pt);

/** The app's language for a system's: Portuguese of any country is pt-BR, the rest is English. */
export const languageFor = (locale: string | null | undefined): Language =>
  /^pt\b/i.test(locale ?? "") ? "pt-BR" : "en";

/** A number as the current language writes it: "5,2" and "164.716", or "5.2" and "164,716". */
export const formatNumber = (v: number, digits = 0): string =>
  v.toLocaleString(current === "en" ? "en-US" : "pt-BR", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });

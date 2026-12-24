/**
 * The page's language (ADR-0023). The Daemon says which one is in use, with the settings; the
 * page remembers it only so the first paint, before the Daemon answers, is already right.
 */
import { LANGUAGES, setLanguage, type Language, type SettingsView } from "@reator-llm-local/shared";

const KEY = "reator-llm-local.language";

function apply(next: Language): void {
  setLanguage(next);
  document.documentElement.lang = next;
}

/** Before the first render: the language of the last visit. */
export function startLanguage(): void {
  try {
    const last = LANGUAGES.find((l) => l === localStorage.getItem(KEY));
    if (last) apply(last);
  } catch {
    // No storage: the Daemon's answer decides.
  }
}

/** Call before keeping the settings in the state, so the render they cause speaks it. */
export function followSettings(settings: SettingsView): void {
  if (!settings.language) return;
  apply(settings.language.current);
  try {
    localStorage.setItem(KEY, settings.language.current);
  } catch {
    // Only the next first paint needs it.
  }
}

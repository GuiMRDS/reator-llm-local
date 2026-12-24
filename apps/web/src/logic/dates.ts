/** Dates and times as the app's language writes them (ADR-0023). The clock has 24 h in both. */
import { language } from "@reator-llm-local/shared";

const locale = () => (language() === "en" ? "en-US" : "pt-BR");

/** "18:43", or "18:43:07" with seconds. */
export const clockText = (at: string | number | Date, seconds = false): string =>
  new Date(at).toLocaleTimeString(locale(), {
    hour: "2-digit",
    minute: "2-digit",
    ...(seconds ? { second: "2-digit" } : {}),
    hourCycle: "h23",
  });

/** "07/12" (12/07 in English), with the day of the week if asked: "seg., 07/12". */
export const dayText = (at: string | number | Date, weekday = false): string =>
  new Date(at).toLocaleDateString(locale(), {
    ...(weekday ? { weekday: "short" } : {}),
    day: "2-digit",
    month: "2-digit",
  });

# The app in Portuguese and English

Status: **in effect** from 2.0.0. Amends the rule that everything the app shows is Brazilian Portuguese.

## Decided

The app speaks **Brazilian Portuguese and English**. It follows the system (Portuguese of any country opens in pt-BR, everything else in English) until the user picks a language on screen.

- **One choice for the machine**, `settings.json` → `language: "pt-BR" | "en" | null` (null = follow the system), changed through `POST /api/settings` like the rest and pushed to every open tab. The Daemon works out the system's language and sends the one in use, so the page, the notices, the tray and the Histórico never disagree.
- **Both versions side by side in the code**: `tr("Ligado", "On")` in `packages/shared/src/i18n.ts`. No keys, no catalogue files, no library.
- **One current language per process.** `tr` is called when the text is needed, never while a module loads.
- **Numbers, dates and the decimal separator follow the language** ("5,2 GB" / "5.2 GB").
- **What is already written stays as it is.** Events in the Histórico, notes in `profiles.json` and logs keep the language of the moment they were recorded.
- **The installer follows Windows** by itself, before there is a Daemon to ask; the first language of its list, English, serves any other.
- **Not translated:** what the MCP answers (always English, ADR-0011), names on disk (`…-portatil.exe`, the data folder), model and Runtime names, and errors that come from a Runtime.

## Why

- The repository and its guide are in English since the 2.0.0 documents; an app only in Portuguese turns away most of the people who find it. Replacing Portuguese would take the app away from the people who use it today.
- The Daemon writes texts of its own (notices, refusals, the Histórico), so a choice kept only in the page would leave half of the screen in the other language.
- With both texts in one call, whoever changes a sentence sees the other one, and TypeScript refuses a text without its translation.

## Considered Options

- **i18next or FormatJS**: made for many languages and outside translators. Here they add a dependency to three processes, and keys that can miss a translation without anything failing.
- **Catalogue files per language**: the sentence leaves the place where it is used, and the two files drift apart. Worth it from a third language on.
- **Codes from the Daemon, sentences only in the page**: the cleanest split, but every error of every Provider would need a code and its parameters, and the tray and the console need sentences too.
- **The browser's language**: two tabs could disagree with each other and with the tray.

## Order of the work

The Daemon first, then the web, then the desktop app and the installer. Until the last step the default stays Portuguese and nothing on screen offers English, so no version shows half of each. The last step turns on following the system and shows the choice.

## Consequences

- Every user-facing text is written twice. AGENTS.md says how, and a test reads the sources for what was missed.
- A test may set the language, and must put it back; the default without a choice is pt-BR, so the existing tests keep reading Portuguese.
- The Histórico of someone who switches shows both languages until the old events leave (200 kept).

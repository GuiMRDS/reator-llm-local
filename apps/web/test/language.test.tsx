import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguage, type SettingsView } from "@reator-llm-local/shared";
import { LanguageMenu } from "../src/components/LanguageMenu.tsx";
import { DashboardView } from "../src/components/DashboardView.tsx";
import { clockText, dayText } from "../src/logic/dates.ts";
import { followSettings, startLanguage } from "../src/logic/language.ts";
import { formatBytes, stateLabel } from "../src/logic/present.ts";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const SOURCES = [
  "apps/web/src",
  "apps/daemon/src",
  "apps/desktop/src",
  "packages/core/src",
  "packages/shared/src",
];
/**
 * Not translated: the MCP's answers name the screen, a fixed input, a key on
 * disk, addresses, and the name of the language itself. */
const LEFT_ALONE = [
  /^apps\/daemon\/src\/mcp\/(tools|endpoint|control)\.ts/,
  /gera embeddings\.$/,
  /^sem GPU$/,
  /^https?:/,
  /^Português$/,
];
const PORTUGUESE =
  /[ãõáéíóúâêôàç]|\b(de|do|da|para|com|sem|em|pelo|modelos?|ligad[oa]s?|ligar|desligar|carregar|baixar|apagar|testar|nenhum|uso|teste|tempo|erro)\b/i;
/** The Daemon's entry point runs its texts from top to bottom, after setting the language. */
const ENTRY = "apps/daemon/src/main.ts";

const settings = (current: "pt-BR" | "en") =>
  ({ language: { choice: null, current } }) as SettingsView;

/** Every text of a file that isn't one of the two sides of `tr` or `msg`, and `tr` at load. */
function problems(file: string): string[] {
  const name = path.relative(ROOT, file).replaceAll("\\", "/");
  const source = ts.createSourceFile(
    name,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const out: string[] = [];
  const visit = (n: ts.Node, inFunction: boolean) => {
    const at = () => `${name}:${source.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
    if (ts.isCallExpression(n) && /^(tr|msg)$/.test(n.expression.getText())) {
      if (n.expression.getText() === "tr" && !inFunction && name !== ENTRY)
        out.push(`${at()} tr() while loading`);
      return;
    }
    if (
      (ts.isStringLiteral(n) || ts.isJsxText(n) || ts.isTemplateLiteralToken(n)) &&
      PORTUGUESE.test(n.text) &&
      !LEFT_ALONE.some((x) => x.test(name) || x.test(n.text))
    ) {
      out.push(`${at()} ${n.text.trim()}`);
    }
    ts.forEachChild(n, (c) => visit(c, inFunction || ts.isFunctionLike(n)));
  };
  visit(source, false);
  return out;
}

describe("the page's language (ADR-0023)", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    cleanup();
    setLanguage("pt-BR");
    document.documentElement.lang = "pt-BR";
  });

  it("has both versions of every text, and none is picked while a module loads", () => {
    const files = SOURCES.flatMap((dir) =>
      readdirSync(path.join(ROOT, dir), { recursive: true, encoding: "utf8" })
        .filter((f) => /\.tsx?$/.test(f) && !/testing[\\/]/.test(f))
        .map((f) => path.join(ROOT, dir, f)),
    );
    expect(files.length).toBeGreaterThan(80);
    expect(files.flatMap(problems)).toEqual([]);
  });

  it("follows the Daemon and remembers it for the next first paint", () => {
    startLanguage();
    expect(stateLabel.running).toBe("Ligado");
    followSettings(settings("en"));
    expect([stateLabel.running, document.documentElement.lang]).toEqual(["On", "en"]);
    setLanguage("pt-BR");
    startLanguage();
    expect(stateLabel.running).toBe("On");
    // A Daemon older than 2.1 says nothing about it.
    followSettings({} as SettingsView);
    expect(stateLabel.running).toBe("On");
  });

  it("writes numbers, dates and times as each language does", () => {
    const at = new Date(2026, 11, 7, 18, 43, 7);
    const shown = () => [formatBytes(5.2 * 1024 ** 3), dayText(at), clockText(at, true)];
    expect(shown()).toEqual(["5,2 GB", "07/12", "18:43:07"]);
    setLanguage("en");
    expect(shown()).toEqual(["5.2 GB", "12/07", "18:43:07"]);
  });

  it("lets the user pick a language, or go back to the system's", () => {
    const onChoose = vi.fn(() => Promise.resolve(null));
    const { rerender } = render(<LanguageMenu choice={null} onChoose={onChoose} />);
    // The button says it in both, for whoever can't read the current language.
    fireEvent.click(screen.getByRole("button", { name: "Idioma / Language" }));
    expect(
      screen.getByRole("radio", { name: "Seguir o sistema" }).getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "English" }));
    expect(onChoose).toHaveBeenLastCalledWith("en");
    setLanguage("en");
    rerender(<LanguageMenu choice="en" onChoose={onChoose} />);
    fireEvent.click(screen.getByRole("radio", { name: "Follow the system" }));
    expect(onChoose).toHaveBeenLastCalledWith(null);
  });

  it("changes the screen at once, staying on the same tab", () => {
    const view = () => (
      <DashboardView
        snapshot={null}
        connected
        notices={[]}
        events={[]}
        metrics={[]}
        onAction={() => {}}
        onDismissNotice={() => {}}
        onClearHistory={() => {}}
        servers={[]}
        onRefreshServers={() => {}}
        onAddServer={() => Promise.resolve(null)}
        onRemoveServer={() => {}}
      />
    );
    const { rerender } = render(view());
    fireEvent.click(screen.getByRole("tab", { name: /Servidores/ }));
    followSettings(settings("en"));
    rerender(view());
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "Control",
      "Performance",
      "Storage",
      "Servers",
      "History",
      "Agents",
    ]);
    expect(screen.getByRole("tab", { name: "Servers" }).getAttribute("aria-selected")).toBe("true");
  });
});

// The in-app update (ADR-0018): asked once, every step a click, only in the desktop app.
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  setLanguage,
  type Language,
  type SettingsView,
  type UpdateStatus,
  type UpdateStep,
} from "@reator-llm-local/shared";
import type { UpdatesBridge } from "../src/api/desktop-updates.ts";
import { desktopUpdates } from "../src/api/desktop-updates.ts";
import { DashboardView } from "../src/components/DashboardView.tsx";
import { useUpdates } from "../src/hooks/useUpdates.ts";
import { consentText, needsConsent, notesLines, updateCard } from "../src/logic/update.ts";

afterEach(cleanup);

const settings = (check: "auto" | "manual" | null = null): SettingsView => ({
  mcp: { level: "off", url: "http://127.0.0.1:4317/mcp", sessions: [] },
  gateway: { enabled: false, allowLoad: false, url: "http://127.0.0.1:4317/gateway" },
  llamacpp: { serverPath: null, modelDirs: [] },
  context: { ollama: null, lmstudio: null },
  updates: { check, skipped: null },
});

const status = (state: UpdateStep, portable = false): UpdateStatus => ({
  current: "1.1.0",
  portable,
  state,
});

function fakeBridge(initial: UpdateStatus) {
  let listener: (s: UpdateStatus) => void = () => {};
  const run = vi.fn(async () => {});
  const bridge: UpdatesBridge = {
    status: async () => initial,
    subscribe: (l) => {
      listener = l;
      return () => {};
    },
    run,
  };
  return { bridge, run, push: (s: UpdateStatus) => act(() => listener(s)) };
}

function Screen({
  bridge,
  save,
  check,
}: {
  bridge: UpdatesBridge | null;
  save: (p: unknown) => Promise<string | null>;
  check: "auto" | "manual" | null;
}) {
  const updates = useUpdates(save, null, bridge);
  return (
    <DashboardView
      snapshot={null}
      connected
      notices={[]}
      events={[]}
      metrics={[]}
      onAction={vi.fn()}
      onDismissNotice={vi.fn()}
      onClearHistory={vi.fn()}
      servers={[]}
      onRefreshServers={vi.fn()}
      onAddServer={vi.fn(async () => null)}
      onRemoveServer={vi.fn()}
      settings={settings(check)}
      updates={updates}
    />
  );
}

describe("the app's menus (ADR-0023)", () => {
  it("are told when the page changes language", () => {
    const { bridge, run } = fakeBridge(null as never);
    const save = vi.fn(async () => null);
    const { rerender } = renderHook(({ l }) => useUpdates(save, l, bridge), {
      initialProps: { l: null as Language | null },
    });
    expect(run).not.toHaveBeenCalled();
    rerender({ l: "en" });
    expect(run).toHaveBeenCalledExactlyOnceWith("languageChanged");
  });
});

describe("where the app can't replace itself (ADR-0022)", () => {
  it("offers the release's page, never a download", () => {
    const card = updateCard({
      ...status({ step: "available", version: "2.1.0", notes: null }),
      pageOnly: true,
    });
    expect(card?.actions[0]?.label).toBe("Abrir a página do release");
    expect(card?.body).toContain("não baixa nem instala nada sozinho");
  });
});

const QUESTION = { name: "Verificar se há versão nova do Reator?" };

describe("the first question", () => {
  it("asks once in the desktop app, says what is sent, and saves the answer", async () => {
    const f = fakeBridge(status({ step: "idle" }));
    const save = vi.fn(async () => null);
    render(<Screen bridge={f.bridge} save={save} check={null} />);
    const card = await screen.findByRole("region", {
      name: "Verificar se há versão nova do Reator?",
    });
    // A card, never over the app: the screen and the focus stay the user's.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(card.contains(document.activeElement)).toBe(false);
    expect(card.textContent).toContain("O GitHub vê o seu endereço IP");
    expect(card.textContent).toContain("nada sobre seus modelos, seu histórico ou sua máquina");
    expect(f.run).not.toHaveBeenCalled(); // nothing checked before the answer
    fireEvent.click(within(card).getByRole("button", { name: "Verificar automaticamente" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ updates: { check: "auto" } }));
    await waitFor(() => expect(f.run).toHaveBeenCalledWith("policyChanged"));
    await waitFor(() => expect(screen.queryByRole("region", QUESTION)).toBeNull());
  });

  it("closed without an answer: nothing is saved or checked, and it comes back next time", async () => {
    const f = fakeBridge(status({ step: "idle" }));
    const save = vi.fn(async () => null);
    render(<Screen bridge={f.bridge} save={save} check={null} />);
    fireEvent.click(await screen.findByRole("button", { name: "Perguntar depois" }));
    expect(screen.queryByRole("region", QUESTION)).toBeNull();
    expect(save).not.toHaveBeenCalled();
    expect(f.run).not.toHaveBeenCalled();
    cleanup();
    render(<Screen bridge={f.bridge} save={save} check={null} />);
    expect(await screen.findByRole("region", QUESTION)).toBeTruthy();
  });

  it("gives its corner to an update asked for by hand", async () => {
    const f = fakeBridge(status({ step: "available", version: "1.2.0", notes: null }));
    render(<Screen bridge={f.bridge} save={vi.fn(async () => null)} check={null} />);
    expect(await screen.findByRole("status", { name: "Atualização" })).toBeTruthy();
    expect(screen.queryByRole("region", QUESTION)).toBeNull();
  });

  it("'Só quando eu pedir' saves manual; answered, it isn't asked again", async () => {
    const f = fakeBridge(status({ step: "idle" }));
    const save = vi.fn(async () => null);
    render(<Screen bridge={f.bridge} save={save} check={null} />);
    fireEvent.click(await screen.findByRole("button", { name: "Só quando eu pedir" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ updates: { check: "manual" } }));
    cleanup();
    render(<Screen bridge={f.bridge} save={save} check="manual" />);
    expect(screen.queryByRole("region", QUESTION)).toBeNull();
  });

  it("a tab of a Daemon nothing can update: no question, no button, no card", () => {
    render(<Screen bridge={null} save={vi.fn()} check={null} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: /Atualizações/ })).toBeNull();
    expect(desktopUpdates({})).toBeNull();
    expect(needsConsent(settings(null), false)).toBe(false);
  });
});

describe("each step waits for a click", () => {
  it("available: what changed, Baixar or Agora não", async () => {
    const f = fakeBridge(
      status({ step: "available", version: "1.2.0", notes: "• O Daemon fecha\n• LM Studio" }),
    );
    render(<Screen bridge={f.bridge} save={vi.fn()} check="auto" />);
    const card = await screen.findByRole("status", { name: "Atualização" });
    expect(within(card).getByText("Versão 1.2.0 disponível")).toBeTruthy();
    expect(within(card).getByRole("list", { name: "O que mudou" }).textContent).toContain(
      "O Daemon fecha",
    );
    fireEvent.click(within(card).getByRole("button", { name: "Atualizar agora" }));
    expect(f.run).toHaveBeenCalledWith("updateNow");
    fireEvent.click(within(card).getByRole("button", { name: "Só baixar" }));
    expect(f.run).toHaveBeenCalledWith("download");
    fireEvent.click(within(card).getByRole("button", { name: "Agora não" }));
    expect(f.run).toHaveBeenCalledWith("skip");
    expect(
      screen.getByRole("button", { name: "Atualizações: versão nova disponível" }),
    ).toBeTruthy();
  });

  it("downloading shows progress and Cancelar; ready asks before restarting", async () => {
    const f = fakeBridge(status({ step: "downloading", version: "1.2.0", percent: 42 }));
    render(<Screen bridge={f.bridge} save={vi.fn()} check="auto" />);
    const bar = await screen.findByRole("progressbar", { name: "Download" });
    expect(bar.getAttribute("aria-valuenow")).toBe("42");
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(f.run).toHaveBeenCalledWith("cancel");
    f.push(status({ step: "ready", version: "1.2.0" }));
    const card = screen.getByRole("status", { name: "Atualização" });
    expect(card.textContent).toContain("os Runtimes e os modelos carregados continuam");
    fireEvent.click(within(card).getByRole("button", { name: "Reiniciar e atualizar" }));
    expect(f.run).toHaveBeenCalledWith("install");
  });

  it("'Depois' closes the card until something new happens", async () => {
    const f = fakeBridge(status({ step: "ready", version: "1.2.0" }));
    render(<Screen bridge={f.bridge} save={vi.fn()} check="auto" />);
    fireEvent.click(await screen.findByRole("button", { name: "Depois" }));
    expect(screen.queryByRole("status", { name: "Atualização" })).toBeNull();
    expect(f.run).not.toHaveBeenCalled();
    f.push(status({ step: "waiting", version: "1.2.0", reason: "carregando qwen3:8b no Ollama" }));
    expect(screen.getByRole("status", { name: "Atualização" }).textContent).toContain(
      "Esperando: carregando qwen3:8b no Ollama",
    );
  });

  it("blocked by Windows: says why and opens the folder", async () => {
    const f = fakeBridge(
      status({
        step: "blocked",
        version: "1.2.0",
        file: "C:/x/Setup.exe",
        message: "O Windows não deixou abrir o instalador (UNKNOWN).",
      }),
    );
    render(<Screen bridge={f.bridge} save={vi.fn()} check="auto" />);
    const card = await screen.findByRole("status", { name: "Atualização" });
    expect(card.textContent).toContain("A versão 1.2.0 não foi instalada");
    fireEvent.click(within(card).getByRole("button", { name: "Abrir pasta" }));
    expect(f.run).toHaveBeenCalledWith("openFolder");
  });

  it("Atualizações: the choice and 'Procurar atualização agora'", async () => {
    const f = fakeBridge(status({ step: "idle" }));
    const save = vi.fn(async () => null);
    render(<Screen bridge={f.bridge} save={save} check="manual" />);
    fireEvent.click(await screen.findByRole("button", { name: "Atualizações" }));
    const dialog = screen.getByRole("dialog", { name: "Atualizações" });
    expect(
      within(dialog)
        .getByRole("radio", { name: "Só quando eu pedir" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(within(dialog).getByRole("radio", { name: /Automaticamente/ }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ updates: { check: "auto" } }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Procurar atualização agora" }));
    expect(f.run).toHaveBeenCalledWith("check");
  });
});

describe("a browser tab of the Daemon the app started (ADR-0024)", () => {
  const tab = (initial: UpdateStatus | null) => {
    const run = vi.fn(async () => {});
    const reload = vi.fn();
    const save = vi.fn(async () => null);
    const hook = renderHook(({ s }) => useUpdates(save, null, null, { status: s, run }, reload), {
      initialProps: { s: initial },
    });
    return { ...hook, run, reload, save };
  };

  it("shows the app's update and passes the buttons on", async () => {
    const t = tab(null);
    expect(t.result.current.available).toBe(false);
    t.rerender({ s: status({ step: "available", version: "1.2.0", notes: null }) });
    expect(t.result.current.available).toBe(true);
    act(() => t.result.current.act("updateNow"));
    expect(t.run).toHaveBeenCalledWith("updateNow");
    await act(async () => void (await t.result.current.choose("auto")));
    expect(t.save).toHaveBeenCalledWith({ updates: { check: "auto" } });
    expect(t.run).toHaveBeenCalledWith("policyChanged");
  });

  it("reloads once the new version answers, not before", () => {
    const t = tab(status({ step: "installing", version: "1.2.0" }));
    t.rerender({ s: null });
    expect(t.reload).not.toHaveBeenCalled();
    t.rerender({ s: { ...status({ step: "idle" }), current: "1.2.0" } });
    expect(t.reload).toHaveBeenCalledTimes(1);
  });
});

describe("the Linux and macOS packages (ADR-0024)", () => {
  const pack = (p: "appimage" | "deb" | "dmg", state: UpdateStep) => ({
    ...status(state),
    package: p,
  });
  const offer: UpdateStep = { step: "available", version: "1.2.0", notes: null };
  const labels = (s: UpdateStatus) => updateCard(s)?.actions.map((a) => a.label);

  it("says before the click what the system will ask", () => {
    for (const p of ["appimage", "deb", "dmg"] as const)
      expect(labels(pack(p, offer))).toEqual(["Atualizar agora", "Só baixar", "Agora não"]);
    expect(updateCard(pack("appimage", offer))?.body).toMatch(/troca este AppImage e reinicia/);
    expect(updateCard(pack("deb", offer))?.body).toMatch(
      /pede a sua senha \(o Reator nunca pede\)/,
    );
    expect(updateCard(pack("dmg", offer))?.body).toMatch(/fecha o Reator, porque o macOS/);
  });

  it("names the last step after what it does", () => {
    const ready: UpdateStep = { step: "ready", version: "1.2.0" };
    expect(labels(pack("appimage", ready))).toEqual(["Reiniciar e atualizar", "Depois"]);
    expect(labels(pack("deb", ready))).toEqual(["Abrir o instalador", "Depois"]);
    expect(labels(pack("dmg", ready))).toEqual(["Abrir o .dmg e fechar", "Depois"]);
  });

  it(".deb: waits for the system's installer, then offers the restart", () => {
    const opened: UpdateStep = { step: "opened", version: "1.2.0", file: "/d/x.deb" };
    expect(labels(pack("deb", opened))).toEqual(["Abrir de novo", "Abrir pasta", "Fechar"]);
    const installed: UpdateStep = { step: "installed", version: "1.2.0" };
    expect(labels(pack("deb", installed))).toEqual(["Reiniciar", "Depois"]);
    const again: UpdateStep = { step: "installing", version: "1.2.0", restarting: true };
    expect(updateCard(pack("deb", again))?.body).toMatch(/abre de novo sozinho/);
  });
});

describe("running from source (ADR-0024)", () => {
  const src = (state: UpdateStep, problem: string | null = null, restarts = true) => ({
    ...status(state),
    source: { problem, restarts },
  });
  const offer: UpdateStep = { step: "available", version: "1.2.0", notes: null };
  const labels = (s: UpdateStatus) => updateCard(s)?.actions.map((a) => a.label);

  it("offers the update and says where things come from; with a problem, only says it", () => {
    expect(labels(src(offer))).toEqual(["Atualizar agora", "Só baixar", "Agora não"]);
    expect(updateCard(src(offer))?.body).toMatch(/código do GitHub e as dependências do npm/);
    const stuck = src(offer, "Há alterações suas nos arquivos desta pasta.");
    expect(labels(stuck)).toEqual(["Agora não"]);
    expect(updateCard(stuck)?.body).toBe("Há alterações suas nos arquivos desta pasta.");
  });

  it("says what is being prepared, and that a failed version left no folder to open", () => {
    const going: UpdateStep = {
      step: "downloading",
      version: "1.2.0",
      percent: null,
      thenInstall: true,
      phase: "Compilando",
    };
    expect(updateCard(src(going))).toMatchObject({
      title: "Preparando a versão 1.2.0…",
      body: "Compilando… · Quando terminar, o Reator reinicia sozinho.",
    });
    expect(updateCard(src(going, null, false))?.body).toBe("Compilando…");
    const failed: UpdateStep = { step: "blocked", version: "1.2.0", file: "x", message: "m" };
    expect(labels(src(failed))).toEqual(["Tentar de novo", "Fechar"]);
  });

  it("a Daemon started by hand: asks the user to restart it", () => {
    const card = updateCard(src({ step: "restart", version: "1.2.0" }, null, false));
    expect(card?.body).toMatch(/feche o Daemon e abra de novo com npm start/);
  });
});

describe("words (logic)", () => {
  it("the portable exe never replaces itself, and the consent text stays exact", () => {
    const card = updateCard(status({ step: "available", version: "1.2.0", notes: null }, true));
    expect(card?.body).toMatch(/versão portátil .* não se substitui/);
    expect(card?.actions.map((a) => a.label)).toEqual(["Baixar", "Agora não"]);
    const going = status({ step: "downloading", version: "1.2.0", percent: 42, thenInstall: true });
    expect(updateCard(going)?.body).toBe("42% · Quando terminar, o Reator reinicia sozinho.");
    expect(consentText()).toMatch(/^O Reator pergunta ao GitHub Releases se há versão nova\./);
    expect(updateCard(status({ step: "idle" }))).toBeNull();
    expect(updateCard(status({ step: "latest", checkedAt: "x" }))?.title).toBe(
      "Você está na versão mais recente (1.1.0).",
    );
  });
});

describe("the notes in the app's language", () => {
  afterEach(() => setLanguage("pt-BR"));
  const notes = [
    "O Reator em dois idiomas.",
    "• Tela nova",
    "English",
    "The Reator in two languages.",
    "• New screen",
    "SHA-256",
    "Arquivo / File",
    "SHA-256", // the table's column
    "Reator.exe",
  ].join("\n");

  it("shows only that language's part, without the hashes, and follows a switch", () => {
    const available = status({ step: "available", version: "2.1.0", notes });
    expect(updateCard(available)?.notes).toEqual(["O Reator em dois idiomas.", "• Tela nova"]);
    setLanguage("en");
    expect(updateCard(available)?.notes).toEqual(["The Reator in two languages.", "• New screen"]);
  });

  it("shows notes in a single language whole", () => {
    setLanguage("en");
    expect(notesLines("Corrigido\n• O Daemon fecha")).toEqual(["Corrigido", "• O Daemon fecha"]);
    expect(notesLines(null)).toEqual([]);
  });
});

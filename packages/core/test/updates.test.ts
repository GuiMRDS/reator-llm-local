// The in-app update (ADR-0018): every step waits for the user, nothing installs by itself.
import { describe, expect, it, vi } from "vitest";
import { setLanguage, type UpdateSettings, type UpdateStatus } from "@reator-llm-local/shared";
import {
  UpdateController,
  blockedMessage,
  explain,
  notesText,
  type UpdateDeps,
} from "../src/updates/index.ts";

function setup(
  over: Partial<UpdateDeps> = {},
  policy: UpdateSettings = { check: "auto", skipped: null },
) {
  const published: UpdateStatus[] = [];
  const calls: string[] = [];
  let busy: (string | null)[] = [];
  const m = {
    check: vi.fn(async () => ({ version: "1.2.0", notes: "• Nova tela" })),
    download: vi.fn(async (p: (n: number | null) => void) => {
      p(50);
      return "C:/cache/Reator-LLM-Local-Setup-1.2.0.exe";
    }),
    cancel: vi.fn(),
    launch: vi.fn(async (f: string) => void calls.push(`launch ${f}`)),
    quit: vi.fn(() => void calls.push("quit")),
  };
  const d: UpdateDeps = {
    current: "1.1.0",
    portable: false,
    feed: { check: m.check, download: m.download, cancel: m.cancel },
    saver: {
      save: vi.fn(async () => "C:/Users/u/Downloads/Reator-LLM-Local-1.2.0-portatil.exe"),
      cancel: vi.fn(),
    },
    policy: vi.fn(async () => policy),
    skip: vi.fn(async (v: string) => void calls.push(`skip ${v}`)),
    busy: vi.fn(async () => busy.shift() ?? null),
    launch: m.launch,
    quit: m.quit,
    publish: (s) => published.push(s),
    wait: vi.fn(async () => {}),
    now: () => new Date("2026-12-16T12:00:00.000Z"),
    ...over,
  };
  const c = new UpdateController(d);
  return {
    c,
    d,
    m,
    calls,
    published,
    steps: () => published.map((s) => s.state.step),
    setBusy: (b: (string | null)[]) => (busy = b),
  };
}

describe("checking", () => {
  it("the timer checks only with 'Verificar automaticamente'", async () => {
    for (const check of [null, "manual"] as const) {
      const t = setup({}, { check, skipped: null });
      await t.c.scheduledCheck();
      expect(t.m.check).not.toHaveBeenCalled();
      expect(t.published).toEqual([]);
    }
    const t = setup();
    await t.c.scheduledCheck();
    expect(t.c.status().state).toEqual({
      step: "available",
      version: "1.2.0",
      notes: "• Nova tela",
    });
  });

  it("'Procurar agora' checks even before the question is answered, and shows a skipped version", async () => {
    const t = setup({}, { check: null, skipped: "1.2.0" });
    await t.c.checkNow();
    expect(t.steps()).toEqual(["checking", "available"]);
  });

  it("the timer stays quiet about a version set aside with 'Agora não'", async () => {
    const t = setup({}, { check: "auto", skipped: "1.2.0" });
    await t.c.scheduledCheck();
    expect(t.c.status().state).toEqual({ step: "idle" });
  });

  it("says when this is the newest version, and explains a failed check", async () => {
    const t = setup({ feed: { check: async () => null, download: vi.fn(), cancel: vi.fn() } });
    await t.c.checkNow();
    expect(t.c.status().state).toEqual({ step: "latest", checkedAt: "2026-12-16T12:00:00.000Z" });
    const e = setup({
      feed: {
        check: async () => Promise.reject(new Error("getaddrinfo ENOTFOUND github.com")),
        download: vi.fn(),
        cancel: vi.fn(),
      },
    });
    await e.c.checkNow();
    expect(e.c.status().state).toMatchObject({ step: "error", retry: "check" });
    expect(e.c.status().state).toMatchObject({ message: expect.stringMatching(/GitHub/) });
  });

  it("the timer never interrupts a step the user is in", async () => {
    const t = setup();
    await t.c.checkNow();
    await t.c.scheduledCheck();
    expect(t.m.check).toHaveBeenCalledTimes(1);
  });
});

describe("downloading and installing", () => {
  it("downloads only on 'Baixar', with progress, then waits for 'Reiniciar e atualizar'", async () => {
    const t = setup();
    await t.c.checkNow();
    expect(t.m.download).not.toHaveBeenCalled();
    await t.c.download();
    expect(t.steps()).toEqual(["checking", "available", "downloading", "downloading", "ready"]);
    expect(t.published[3]!.state).toEqual({ step: "downloading", version: "1.2.0", percent: 50 });
    expect(t.m.launch).not.toHaveBeenCalled();
    expect(t.m.quit).not.toHaveBeenCalled();
  });

  it("'Atualizar agora' (ADR-0024): one click downloads, waits for what runs, and installs", async () => {
    const t = setup();
    await t.c.checkNow();
    t.setBusy(["carregando qwen3:8b no Ollama", null]);
    await t.c.updateNow();
    expect(t.published[2]!.state).toMatchObject({ step: "downloading", thenInstall: true });
    expect(t.published[3]!.state).toMatchObject({ percent: 50, thenInstall: true });
    expect(t.steps().slice(4)).toEqual(["ready", "waiting", "installing"]);
    expect(t.calls).toEqual(["launch C:/cache/Reator-LLM-Local-Setup-1.2.0.exe", "quit"]);
  });

  it("'Atualizar agora' cancelled during the download installs nothing", async () => {
    let finish: (f: string) => void = () => {};
    const t = setup({
      feed: {
        check: async () => ({ version: "1.2.0", notes: null }),
        download: () => new Promise<string>((r) => (finish = r)),
        cancel: vi.fn(),
      },
    });
    await t.c.checkNow();
    const running = t.c.updateNow();
    t.c.cancel();
    finish("C:/late.exe");
    await running;
    expect(t.m.launch).not.toHaveBeenCalled();
    expect(t.c.status().state.step).toBe("available");
  });

  it("'Atualizar agora' that fails to download installs nothing and retries the same way", async () => {
    const t = setup({
      feed: {
        check: async () => ({ version: "1.2.0", notes: null }),
        download: async () => Promise.reject(new Error("sha512 checksum mismatch")),
        cancel: vi.fn(),
      },
    });
    await t.c.checkNow();
    await t.c.updateNow();
    expect(t.c.status().state).toMatchObject({ step: "error", retry: "updateNow" });
    expect(t.m.launch).not.toHaveBeenCalled();
  });

  it("'Atualizar agora' on the portable exe only saves the new one", async () => {
    const t = setup({ portable: true });
    await t.c.checkNow();
    await t.c.updateNow();
    expect(t.c.status().state.step).toBe("saved");
    expect(t.m.quit).not.toHaveBeenCalled();
  });

  it("a SHA-512 mismatch is a failed download, said plainly, and can be tried again", async () => {
    const t = setup({
      feed: {
        check: async () => ({ version: "1.2.0", notes: null }),
        download: async () =>
          Promise.reject(new Error("sha512 checksum mismatch, expected abc, got def")),
        cancel: vi.fn(),
      },
    });
    await t.c.checkNow();
    await t.c.download();
    expect(t.c.status().state).toMatchObject({
      step: "error",
      retry: "download",
      version: "1.2.0",
      message: expect.stringMatching(/não confere .* descartado/),
    });
  });

  it("'Cancelar' stops the download and goes back to the offer", async () => {
    let finish: (f: string) => void = () => {};
    const cancel = vi.fn();
    const t = setup({
      feed: {
        check: async () => ({ version: "1.2.0", notes: null }),
        download: () => new Promise<string>((r) => (finish = r)),
        cancel,
      },
    });
    await t.c.checkNow();
    const running = t.c.download();
    t.c.cancel();
    finish("C:/late.exe");
    await running;
    expect(cancel).toHaveBeenCalled();
    expect(t.c.status().state).toMatchObject({ step: "available", version: "1.2.0" });
  });

  it("'Agora não' sets the version aside", async () => {
    const t = setup();
    await t.c.checkNow();
    await t.c.skip();
    expect(t.calls).toEqual(["skip 1.2.0"]);
    expect(t.c.status().state).toEqual({ step: "idle" });
  });

  it("installs only on the click: waits while something runs, then opens the installer and quits", async () => {
    const t = setup();
    await t.c.checkNow();
    await t.c.download();
    t.setBusy(["carregando qwen3:8b no Ollama", null]);
    await t.c.install();
    expect(t.published.some((s) => s.state.step === "waiting")).toBe(true);
    expect(t.calls).toEqual(["launch C:/cache/Reator-LLM-Local-Setup-1.2.0.exe", "quit"]);
  });

  it("'Depois' while waiting: back to ready, nothing opened", async () => {
    const t = setup();
    await t.c.checkNow();
    await t.c.download();
    t.setBusy(["testando qwen3:8b no Ollama", "testando qwen3:8b no Ollama"]);
    t.d.wait = vi.fn(async () => t.c.later());
    await t.c.install();
    expect(t.c.status().state).toEqual({ step: "ready", version: "1.2.0" });
    expect(t.m.launch).not.toHaveBeenCalled();
  });

  it("when Windows won't open the installer, the app stays open and says why", async () => {
    const err = Object.assign(new Error("spawn UNKNOWN"), { code: "UNKNOWN" });
    const t = setup({ launch: async () => Promise.reject(err) });
    await t.c.checkNow();
    await t.c.download();
    await t.c.install();
    expect(t.m.quit).not.toHaveBeenCalled();
    expect(t.c.status().state).toMatchObject({
      step: "blocked",
      file: "C:/cache/Reator-LLM-Local-Setup-1.2.0.exe",
      message: expect.stringMatching(/Controle Inteligente de Aplicativos/),
    });
  });

  it("portable: saves the new exe (checked) and never opens or quits", async () => {
    const t = setup({ portable: true });
    await t.c.checkNow();
    await t.c.download();
    expect(t.m.download).not.toHaveBeenCalled();
    expect(t.c.status()).toMatchObject({
      portable: true,
      state: { step: "saved", file: "C:/Users/u/Downloads/Reator-LLM-Local-1.2.0-portatil.exe" },
    });
    await t.c.install();
    expect(t.m.launch).not.toHaveBeenCalled();
    expect(t.m.quit).not.toHaveBeenCalled();
  });
});

describe("running from source (ADR-0024)", () => {
  const source = (problem: string | null, restarts = true) => ({
    source: () => ({ problem, restarts }),
  });

  it("with a problem, offers nothing that downloads or installs", async () => {
    const t = setup(source("Esta pasta está em outra branch."));
    await t.c.checkNow();
    await t.c.updateNow();
    await t.c.download();
    expect(t.c.status()).toMatchObject({
      source: { problem: "Esta pasta está em outra branch." },
      state: { step: "available" },
    });
    expect(t.m.download).not.toHaveBeenCalled();
  });

  it("says what is being done, and prepares the version that was offered", async () => {
    const t = setup(source(null));
    t.m.download.mockImplementation((async (p: (n: null, phase: string) => void, v: string) => {
      p(null, "Compilando");
      return `C:/repo/.git/reator-update/${v}`;
    }) as never);
    await t.c.checkNow();
    await t.c.updateNow();
    expect(t.published.map((s) => s.state)).toContainEqual({
      step: "downloading",
      version: "1.2.0",
      percent: null,
      thenInstall: true,
      phase: "Compilando",
    });
    expect(t.calls).toEqual(["launch C:/repo/.git/reator-update/1.2.0", "quit"]);
  });

  it("a Daemon started by hand: the files are swapped and the user restarts it", async () => {
    const t = setup(source(null, false));
    await t.c.checkNow();
    await t.c.updateNow();
    expect(t.c.status().state).toEqual({ step: "restart", version: "1.2.0" });
    expect(t.m.quit).not.toHaveBeenCalled();
    await t.c.checkNow(); // nothing more until then
    expect(t.c.status().state.step).toBe("restart");
  });

  it("a version that didn't open says so in its own words", async () => {
    const t = setup({
      ...source(null),
      explainLaunch: (e) => (e as Error).message,
      launch: async () => Promise.reject(new Error("A versão 1.2.0 não abriu.")),
    });
    await t.c.checkNow();
    await t.c.updateNow();
    expect(t.c.status().state).toMatchObject({
      step: "blocked",
      message: "A versão 1.2.0 não abriu.",
    });
  });
});

describe("the .deb, which the system installs (ADR-0024)", () => {
  function deb(over: Partial<UpdateDeps> = {}) {
    const system = { installed: vi.fn(async () => false), restart: vi.fn() };
    const waits: (() => void)[] = [];
    const t = setup({
      package: "deb",
      system,
      wait: (ms) => (ms === 2000 ? new Promise<void>((r) => waits.push(r)) : Promise.resolve()),
      ...over,
    });
    const tick = async () => {
      waits.shift()?.();
      await new Promise((r) => setTimeout(r, 0));
    };
    return { ...t, system, tick };
  }

  it("opens the installer, stays open, and offers the restart once the system is done", async () => {
    const t = deb();
    await t.c.checkNow();
    await t.c.updateNow();
    expect(t.c.status()).toMatchObject({ package: "deb", state: { step: "opened" } });
    await t.tick();
    expect(t.c.status().state.step).toBe("opened");
    expect(t.m.quit).not.toHaveBeenCalled();
    t.system.installed.mockResolvedValue(true);
    await t.tick();
    expect(t.c.status().state).toEqual({ step: "installed", version: "1.2.0" });
    expect(t.system.restart).not.toHaveBeenCalled(); // only on the click
    await t.c.install();
    expect(t.published.at(-1)!.state).toMatchObject({ step: "installing", restarting: true });
    expect(t.system.restart).toHaveBeenCalledTimes(1);
    expect(t.m.launch).toHaveBeenCalledTimes(1); // the installer isn't opened twice
    expect(t.m.quit).toHaveBeenCalledTimes(1);
  });

  it("the restart waits for what is running, and 'Depois' keeps it for later", async () => {
    const t = deb();
    t.system.installed.mockResolvedValue(true);
    await t.c.checkNow();
    await t.c.updateNow();
    await t.tick();
    t.setBusy(["carregando qwen3:8b no Ollama"]);
    const running = t.c.install();
    await new Promise((r) => setTimeout(r, 0));
    expect(t.c.status().state.step).toBe("waiting");
    t.c.later();
    await t.tick();
    await running;
    expect(t.c.status().state.step).toBe("installed");
    expect(t.system.restart).not.toHaveBeenCalled();
  });
});

describe("Linux and macOS in development (ADR-0022)", () => {
  it("'Baixar' opens the release's page: nothing is downloaded, installed or closed", async () => {
    const openPage = vi.fn(async () => {});
    const t = setup({ openPage });
    await t.c.checkNow();
    expect(t.c.status()).toMatchObject({ pageOnly: true, state: { step: "available" } });
    await t.c.download();
    expect(openPage).toHaveBeenCalledWith("1.2.0");
    expect(t.m.download).not.toHaveBeenCalled();
    expect(t.m.launch).not.toHaveBeenCalled();
    expect(t.m.quit).not.toHaveBeenCalled();
    expect(t.c.status().state.step).toBe("idle");
  });
});

describe("words", () => {
  it("turns GitHub's HTML notes into lines", () => {
    expect(
      notesText(
        "<h3>Corrigido</h3><ul><li>O Daemon fecha com a página aberta.</li><li>A &amp; B</li></ul>",
      ),
    ).toBe("Corrigido\n• O Daemon fecha com a página aberta.\n• A & B");
    expect(notesText([{ version: "1.2.0", note: "<p>Um</p>" }])).toBe("Um");
    expect(notesText(null)).toBeNull();
  });

  it("explains errors in English too, a failed checksum included (ADR-0023)", () => {
    setLanguage("en");
    try {
      expect(explain(new Error("SHA-256 doesn't match the release's"), "download")).toMatch(
        /^The downloaded file doesn't match/,
      );
      expect(blockedMessage({ code: "UNKNOWN" })).toMatch(/^Windows Smart App Control blocked/);
    } finally {
      setLanguage("pt-BR");
    }
  });

  it("explains errors in the user's words", () => {
    expect(explain(new Error("boom"), "check")).toBe(
      "Não foi possível verificar se há versão nova: boom",
    );
    // Smart App Control: opening it from the folder is refused too, so it isn't offered.
    expect(blockedMessage({ code: "UNKNOWN" })).toMatch(/^O Controle Inteligente .* bloqueou/);
    expect(blockedMessage({ code: "UNKNOWN" })).not.toMatch(/execute-o/);
    expect(blockedMessage({ code: "ENOENT" })).toBe(
      "Não foi possível abrir o instalador (ENOENT). O arquivo foi baixado e conferido e continua na pasta: abra-a e execute-o.",
    );
  });
});

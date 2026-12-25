// The update's buttons through the Daemon (ADR-0024): a closed list of commands, passed on to the
// desktop app that started it, and to nobody when there is none.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { createSupervisor } from "@reator-llm-local/core";
import { FakeProvider } from "@reator-llm-local/core/testing";
import type { UpdateStatus } from "@reator-llm-local/shared";
import { buildServer } from "../src/server.ts";
import { shellUpdater, type Updater } from "../src/updater.ts";

const PORT = 4317;
const headers = { host: `127.0.0.1:${PORT}`, "content-type": "application/json" };
const STATUS: UpdateStatus = {
  current: "2.1.0",
  portable: false,
  state: { step: "available", version: "2.2.0", notes: null },
};

function fakeShell() {
  let listener: (e: { data: unknown }) => void = () => {};
  const sent: unknown[] = [];
  const updater = shellUpdater({
    on: (_event, l) => (listener = l),
    postMessage: (m) => void sent.push(m),
  });
  // Says it is listening, so the other side answers with the status.
  expect(sent.splice(0)).toEqual([{ type: "update-hello" }]);
  return { updater, sent, say: (data: unknown) => listener({ data }) };
}

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function server(updater?: Updater) {
  const supervisor = createSupervisor({
    providers: [new FakeProvider({ id: "ollama", displayName: "Ollama" })],
    systemMemory: () => ({ totalRamBytes: 1, freeRamBytes: 1 }),
  });
  app = await buildServer({ supervisor, port: PORT, ...(updater && { updater }) });
  const post = (payload: object, h: Record<string, string> = headers) =>
    app!.inject({ method: "POST", url: "/api/updates", headers: h, payload });
  return { post };
}

describe("the channel to the desktop app", () => {
  it("keeps the last valid status and tells who listens; junk is ignored", () => {
    const s = fakeShell();
    const seen = vi.fn();
    const off = s.updater.subscribe(seen);
    s.say({ type: "update-status", status: { current: "nope" } });
    s.say("junk");
    s.say({ type: "shutdown" }); // for the Daemon itself, not a status
    expect(s.updater.status()).toBeNull();
    s.say({ type: "update-status", status: STATUS });
    expect(s.updater.status()).toEqual(STATUS);
    expect(seen).toHaveBeenCalledExactlyOnceWith(STATUS);
    off();
    s.say({ type: "update-status", status: STATUS });
    expect(seen).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/updates", () => {
  it("passes a known command on", async () => {
    const s = fakeShell();
    s.say({ type: "update-status", status: STATUS });
    const { post } = await server(s.updater);
    expect((await post({ command: "updateNow" })).statusCode).toBe(200);
    expect(s.sent).toEqual([{ type: "update-command", command: "updateNow" }]);
  });

  it("refuses anything else: other commands, a version or an address of the caller's", async () => {
    const s = fakeShell();
    s.say({ type: "update-status", status: STATUS });
    const { post } = await server(s.updater);
    for (const body of [
      {},
      { command: "run" },
      { command: "updateNow", version: "9.9.9" },
      { command: "updateNow", url: "http://evil.example/x.exe" },
    ]) {
      expect((await post(body)).statusCode).toBe(400);
    }
    const foreign = { ...headers, host: "evil.example" };
    expect((await post({ command: "updateNow" }, foreign)).statusCode).toBe(403);
    const simple = { ...headers, "content-type": "text/plain" };
    expect((await post({ command: "updateNow" }, simple)).statusCode).toBe(415);
    expect(s.sent).toEqual([]);
  });

  it("is 404 when nothing can update this Reator", async () => {
    const { post } = await server();
    expect((await post({ command: "check" })).statusCode).toBe(404);
  });
});

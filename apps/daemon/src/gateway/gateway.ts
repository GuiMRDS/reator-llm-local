import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { GatewayApi, GatewaySettings, Snapshot } from "@reator-llm-local/shared";
import type { UsageLog } from "@reator-llm-local/core";
import { createMeter } from "./meter.ts";
import { agentName, apiOfPath, errorBody, findRoute, GATEWAY_PATH, sameModel } from "./routes.ts";
import { tr } from "@reator-llm-local/shared";

/** Body up to this size: images go as base64 (ADR-0013). */
export const GATEWAY_BODY_LIMIT = 32 * 1024 * 1024;

export interface GatewayOptions {
  /** The user's choice now (enabled, allowLoad). */
  settings(): GatewaySettings;
  snapshot(): Snapshot;
  /** Where each Runtime answers, e.g. { ollama: "http://127.0.0.1:11434" }. */
  upstreams: Record<string, string>;
  /**
   * Process-per-model Runtimes (llama.cpp, ADR-0014): where a loaded model answers, or null.
   * Each model has its own address, and the Gateway never starts one.
   */
  upstreamFor?: (runtimeId: string, modelId: string) => string | null;
  usage: UsageLog;
}

/** Response headers that describe the transfer, not the content: never copied. */
const HOP = new Set([
  "connection",
  "keep-alive",
  "transfer-encoding",
  "content-length",
  "content-encoding",
  "upgrade",
  "trailer",
]);

/** Request headers the Runtime may need; the agent's "key" (its name) stays here. */
const FORWARD = ["content-type", "accept", "anthropic-version", "anthropic-beta"];

/**
 * The Gateway (ADR-0013): forwards a closed list of routes to the Runtime the path names,
 * measures each inference request, and never stores text. Never starts a Runtime; loads a
 * model only when the user allowed it.
 */
export function createGateway(opts: GatewayOptions) {
  async function handle(req: FastifyRequest, reply: FastifyReply) {
    const params = req.params as { runtimeId: string; "*": string };
    const rest = params["*"] ?? "";
    const api: GatewayApi = apiOfPath(rest);
    const fail = (status: number, message: string, as: GatewayApi = api) =>
      reply.code(status).send(errorBody(as, status, message));

    if (!opts.settings().enabled) {
      return reply.code(404).send({ error: "not_found", message: "Gateway desligado." });
    }
    const runtime = opts.snapshot().runtimes.find((r) => r.id === params.runtimeId);
    const perModel = runtime?.processPerModel === true && opts.upstreamFor !== undefined;
    let base: string | null = opts.upstreams[params.runtimeId] ?? null;
    if (!base && !perModel)
      return fail(
        404,
        tr(`Runtime desconhecido: ${params.runtimeId}.`, `Unknown Runtime: ${params.runtimeId}.`),
      );
    const route = findRoute(req.method, rest);
    if (!route) {
      return fail(
        404,
        tr(
          `O Gateway do Reator não repassa ${req.method} /${rest}.`,
          `The Reator's Gateway doesn't forward ${req.method} /${rest}.`,
        ),
      );
    }

    if (!runtime || runtime.state !== "running") {
      return fail(
        503,
        perModel
          ? tr(
              `Nenhum modelo do ${runtime?.displayName ?? params.runtimeId} está carregado. Carregue um no Reator.`,
              `No ${runtime?.displayName ?? params.runtimeId} model is loaded. Load one in the Reator.`,
            )
          : tr(
              `${runtime?.displayName ?? params.runtimeId} está desligado. Ligue o Runtime no Reator ou pelo MCP.`,
              `${runtime?.displayName ?? params.runtimeId} is off. Start the Runtime in the Reator or through the MCP.`,
            ),
        route.api,
      );
    }

    if (perModel && !route.measured) {
      // No single server to ask: the list is the models in memory, from the snapshot.
      if (route.method === "GET" && route.path === "v1/models") {
        return reply.send({
          object: "list",
          data: runtime.models
            .filter((m) => m.loaded)
            .map((m) => ({ id: m.id, object: "model", owned_by: runtime.id })),
        });
      }
      return fail(
        404,
        tr(
          `O Gateway não repassa /${route.path} ao ${runtime.displayName}.`,
          `The Gateway doesn't forward /${route.path} to ${runtime.displayName}.`,
        ),
        route.api,
      );
    }

    let body = req.body as Record<string, unknown> | undefined;
    const modelId = typeof body?.model === "string" ? body.model : "";
    if (route.measured) {
      if (!modelId)
        return fail(400, tr("Informe o modelo (model).", "Say which model (model)."), route.api);
      if (perModel) {
        base = opts.upstreamFor?.(runtime.id, modelId) ?? null;
        if (!base) {
          // Never loads: placing a llama.cpp model in memory is a person's choice (a profile).
          return fail(
            409,
            tr(
              `O modelo ${modelId} não está na memória. Carregue-o no Reator: o Gateway nunca carrega modelos do ${runtime.displayName}.`,
              `The model ${modelId} isn't in memory. Load it in the Reator: the Gateway never loads ${runtime.displayName} models.`,
            ),
            route.api,
          );
        }
      }
      const inMemory = runtime.models.some((m) => m.loaded && sameModel(runtime.id, modelId, m.id));
      if (!inMemory && !opts.settings().allowLoad) {
        return fail(
          409,
          tr(
            `O modelo ${modelId} não está na memória. Carregue-o no Reator ou pelo MCP, ou permita que o Gateway carregue modelos.`,
            `The model ${modelId} isn't in memory. Load it in the Reator or through the MCP, or allow the Gateway to load models.`,
          ),
          route.api,
        );
      }
    }

    // A streamed OpenAI answer only tells its tokens when asked: ask, and hide the answer.
    let dropUsageChunk = false;
    if (
      route.api === "openai" &&
      route.measured === "chat" &&
      body?.stream === true &&
      obj(body.stream_options)?.include_usage !== true
    ) {
      body = { ...body, stream_options: { ...obj(body.stream_options), include_usage: true } };
      dropUsageChunk = true;
    }

    const live = route.measured
      ? opts.usage.begin({
          agent: agentName(req.headers),
          runtimeId: runtime.id,
          modelId,
          api: route.api,
          kind: route.measured,
        })
      : null;

    // The agent going away aborts the request to the Runtime (counted as cancelled).
    const controller = new AbortController();
    const res = reply.raw;
    res.on("close", () => {
      if (!res.writableFinished) controller.abort();
    });

    const query = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
    const headers: Record<string, string> = {};
    for (const h of FORWARD) {
      const v = req.headers[h];
      if (typeof v === "string") headers[h] = v;
    }

    let upstream: Response;
    try {
      upstream = await fetch(`${base ?? ""}/${route.path}${query}`, {
        method: req.method,
        headers,
        body: req.method === "POST" ? JSON.stringify(body ?? {}) : undefined,
        signal: controller.signal,
      });
    } catch {
      const cancelled = controller.signal.aborted;
      live?.finish({
        outcome: cancelled ? "cancelled" : "error",
        status: null,
        inputTokens: null,
        outputTokens: null,
        estimated: false,
      });
      if (cancelled) return;
      return fail(
        503,
        tr(
          `${runtime.displayName} não respondeu. Ligue o Runtime no Reator ou pelo MCP.`,
          `${runtime.displayName} didn't answer. Start the Runtime in the Reator or through the MCP.`,
        ),
        route.api,
      );
    }

    reply.hijack();
    const out: Record<string, string> = {};
    upstream.headers.forEach((v, k) => {
      if (!HOP.has(k)) out[k] = v;
    });
    res.writeHead(upstream.status, out);

    const meter = live
      ? createMeter({
          api: route.api,
          contentType: upstream.headers.get("content-type") ?? "",
          kind: route.measured || "chat",
          dropUsageChunk,
          onFirstToken: () => live.firstToken(),
          onProgress: (n) => live.progress(n),
        })
      : null;

    let outcome: "ok" | "error" | "cancelled" = upstream.ok ? "ok" : "error";
    try {
      if (upstream.body) {
        const decoder = new TextDecoder();
        for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) {
          if (!meter) {
            res.write(chunk);
            continue;
          }
          const text = meter.push(decoder.decode(chunk, { stream: true }));
          if (text && !res.destroyed) res.write(text);
        }
        if (meter) {
          const tail = meter.push(decoder.decode()) + meter.end();
          if (tail && !res.destroyed) res.write(tail);
        }
      }
    } catch {
      outcome = controller.signal.aborted ? "cancelled" : "error";
    }
    if (controller.signal.aborted) outcome = "cancelled";
    if (!res.destroyed) res.end();
    if (live && meter) live.finish({ outcome, status: upstream.status, ...meter.result() });
  }

  return { handle };
}

const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

/** /gateway/<runtimeId>/<route>, GET and POST; everything else answers 404 inside. */
export function registerGatewayRoutes(
  app: FastifyInstance,
  gateway: ReturnType<typeof createGateway>,
) {
  app.route({
    method: ["GET", "POST"],
    url: `${GATEWAY_PATH}/:runtimeId/*`,
    bodyLimit: GATEWAY_BODY_LIMIT,
    handler: (req, reply) => gateway.handle(req, reply),
  });
}

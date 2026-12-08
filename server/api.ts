import type { IncomingMessage, ServerResponse } from "node:http";
import { extractPage } from "./extract";
import { handlersFromSse, runFollowup, runFork, runMind, runResearch } from "./engine";
import { demoFork, DEMO_MIND, matchDemo, playDemo } from "./demo";
import { openSse, readJson, writeSse } from "./sse";
import { API_KINDS, CATALOG, COMPATIBLE_PRESETS, pickModel, SUBSCRIPTION_KINDS } from "./providers/catalog";
import {
  activeChain,
  allConnections,
  detectSubscriptions,
  displayName,
  listModels,
  loadUserConnections,
  resolveModel,
  saveConnections,
  storeInfo,
  toPublic,
} from "./providers/connections";
import { runWithFallback } from "./providers/router";
import type { Connection } from "./providers/types";

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

function pathOf(req: IncomingMessage) {
  return (req.url || "").split("?")[0];
}

/** Older builds sent an xAI key in a header; honour it when nothing is saved. */
function chainFor(req: IncomingMessage): Connection[] {
  const chain = activeChain();
  if (chain.length) return chain;
  const header = req.headers["x-helix-key"];
  const key = (Array.isArray(header) ? header[0] : header)?.trim();
  return key ? [{ id: "header-xai", kind: "xai", enabled: true, apiKey: key }] : [];
}

async function status(req: IncomingMessage) {
  const chain = chainFor(req);
  const first = chain[0];
  const model = first ? await resolveModel(first).catch(() => undefined) : undefined;
  return {
    live: Boolean(first),
    demo: !first,
    hasKey: Boolean(first),
    assistant: first ? displayName(first) : "Helix",
    reach: !first
      ? "the demo set"
      : CATALOG[first.kind].x
        ? "the live web and X"
        : CATALOG[first.kind].web
          ? "the live web"
          : "Helix's web search",
    model: model || (first ? CATALOG[first.kind].name : "demo"),
    provider: first
      ? {
          id: first.id,
          kind: first.kind,
          name: displayName(first),
          vendor: CATALOG[first.kind].vendor,
          family: CATALOG[first.kind].family,
          model,
        }
      : null,
    fallbacks: chain.slice(1).map((c) => displayName(c)),
    desktop: false,
  };
}

function publicCatalog() {
  return [...SUBSCRIPTION_KINDS, ...API_KINDS].map((kind) => {
    const { modelPattern, ...rest } = CATALOG[kind];
    return rest;
  });
}

function connectionsPayload() {
  return {
    connections: allConnections().map(toPublic),
    subscriptions: detectSubscriptions(),
    catalog: publicCatalog(),
    presets: COMPATIBLE_PRESETS,
    store: storeInfo(),
  };
}

/** A connection from the page: unsaved fields win, saved secrets fill the gaps. */
function draftConnection(raw: Partial<Connection> | undefined): Connection | null {
  if (!raw?.kind || !CATALOG[raw.kind]) return null;
  const saved = allConnections().find((c) => c.id === raw.id);
  return {
    ...(saved || {}),
    ...raw,
    id: raw.id || `draft-${raw.kind}`,
    kind: raw.kind,
    enabled: true,
    apiKey: raw.apiKey || saved?.apiKey,
  } as Connection;
}

async function testConnection(c: Connection) {
  const started = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 120_000);
  let text = "";
  let model: string | undefined;
  try {
    await runWithFallback(
      [c],
      {
        system: () => "You are a connection check. Reply with the single word: ready",
        user: "Reply with the single word: ready",
        search: false,
        signal: ac.signal,
      },
      {
        onProvider: (p) => {
          model = p.model;
        },
        onStatus: () => {},
        onText: (t) => {
          text += t;
        },
        onSource: () => {},
        onResponseId: () => {},
      },
    );
    if (ac.signal.aborted) return { ok: false, error: "No answer within two minutes", kind: "unavailable" };
    return { ok: true, model, ms: Date.now() - started, reply: text.trim().slice(0, 80) };
  } catch (err) {
    const e = err as Error & { kind?: string };
    return { ok: false, error: e.message, kind: e.kind || "other", ms: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

const STREAM_PATHS = new Set(["research", "followup", "fork", "mind"]);

export async function handleApi(req: IncomingMessage, res: ServerResponse) {
  const path = pathOf(req);
  const method = req.method || "GET";

  if (path === "/api/health") {
    const s = await status(req);
    return sendJson(res, 200, { ok: true, name: "helix", model: s.model, assistant: s.assistant });
  }

  if (path === "/api/status" && method === "GET") {
    return sendJson(res, 200, await status(req));
  }

  if (path === "/api/connections" && method === "GET") {
    return sendJson(res, 200, connectionsPayload());
  }

  if (path === "/api/connections" && (method === "PUT" || method === "POST")) {
    const body = await readJson<{ connections?: Partial<Connection>[] }>(req);
    if (!Array.isArray(body.connections)) return sendJson(res, 400, { error: "connections required" });
    saveConnections(body.connections);
    return sendJson(res, 200, connectionsPayload());
  }

  if (path === "/api/connections/test" && method === "POST") {
    const body = await readJson<{ connection?: Partial<Connection> }>(req);
    const c = draftConnection(body.connection);
    if (!c) return sendJson(res, 400, { error: "unknown provider" });
    return sendJson(res, 200, await testConnection(c));
  }

  if (path === "/api/connections/models" && method === "POST") {
    const body = await readJson<{ connection?: Partial<Connection> }>(req);
    const c = draftConnection(body.connection);
    if (!c) return sendJson(res, 400, { error: "unknown provider" });
    try {
      const models = await listModels({ ...c, id: `${c.id}:${c.baseUrl || ""}:${(c.apiKey || "").slice(-6)}` });
      return sendJson(res, 200, { models, suggested: pickModel(c.kind, models) });
    } catch (err) {
      return sendJson(res, 200, { models: [], error: String((err as Error).message || err) });
    }
  }

  // Older builds saved a single xAI key.
  if (path === "/api/key" && method === "POST") {
    const body = await readJson<{ key?: string }>(req);
    const key = (body.key || "").trim();
    if (key) {
      const rest = loadUserConnections().filter((c) => c.id !== "xai");
      saveConnections([{ id: "xai", kind: "xai", enabled: true, apiKey: key }, ...rest]);
    }
    return sendJson(res, 200, await status(req));
  }

  if (path === "/api/extract" && method === "GET") {
    const u = new URL(req.url || "", "http://helix.local");
    const target = u.searchParams.get("url");
    if (!target) return sendJson(res, 400, { error: "url required" });
    try {
      return sendJson(res, 200, await extractPage(target));
    } catch (err) {
      return sendJson(res, 422, { error: String((err as Error).message || err) });
    }
  }

  const m = path.match(/^\/api\/(?:ai|grok)\/(\w+)$/);
  if (m && STREAM_PATHS.has(m[1]) && method === "POST") {
    const kind = m[1];
    const chain = chainFor(req);
    const body = await readJson<{
      query?: string;
      claim?: string;
      context?: string;
      priorEssay?: string;
      previous?: string;
      mode?: "scout" | "skeptic" | "numbers" | "compare";
      page?: string;
    }>(req);

    openSse(res);
    const write = (event: string, data: unknown) => writeSse(res, event, data);
    const h = handlersFromSse(write);
    const ac = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) ac.abort();
    });

    try {
      if (!chain.length) {
        if (kind === "mind") {
          const mode = body.mode || "scout";
          write("status", { phase: "writing", label: "Scout is looking…" });
          write("delta", { text: DEMO_MIND[mode] || DEMO_MIND.scout });
          write("done", { responseId: "demo" });
        } else if (kind === "fork") {
          await playDemo(demoFork(body.claim || body.query || ""), h, ac.signal);
        } else {
          await playDemo(matchDemo(body.query || ""), h, ac.signal);
        }
      } else if (kind === "research") {
        await runResearch(chain, body.query || "", body.context || "", h, ac.signal);
      } else if (kind === "followup") {
        await runFollowup(chain, body.query || "", body.priorEssay || "", body.previous, h, ac.signal);
      } else if (kind === "fork") {
        await runFork(chain, body.claim || "", body.context || "", h, ac.signal);
      } else {
        await runMind(chain, body.mode || "scout", body.page || "", h, ac.signal);
      }
    } catch (err) {
      h.onError(String((err as Error).message || err));
    }
    res.end();
    return;
  }

  sendJson(res, 404, { error: "unknown endpoint" });
}

export { configureStore } from "./providers/connections";
export { configureBrowserSearch } from "./websearch";

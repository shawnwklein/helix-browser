import { searchWeb, sourcesBlock } from "../websearch";
import { runAnthropic } from "./anthropic";
import { CATALOG, type CatalogEntry } from "./catalog";
import { runChat } from "./chat";
import { runCli } from "./cli";
import { displayName, resolveModel } from "./connections";
import { runGemini } from "./gemini";
import { runResponses } from "./responses";
import { ProviderError, type Connection, type RawEvents, type RunInput } from "./types";

export type Caps = { web: boolean; x: boolean; helixSearch: boolean };

export type Job = {
  /** Built per provider, because X search and web search differ by provider. */
  system: (caps: Caps) => string;
  user: string;
  /** The plain question, used for Helix's own search when a model has none. */
  query?: string;
  search: boolean;
  previous?: string;
  signal?: AbortSignal;
};

export type ProviderInfo = {
  id: string;
  kind: string;
  name: string;
  vendor: string;
  family: string;
  model?: string;
};

export type RouterEvents = RawEvents & { onProvider: (p: ProviderInfo) => void };

function capsFor(entry: CatalogEntry, helixSearch: boolean): Caps {
  return { web: entry.web || helixSearch, x: entry.x, helixSearch };
}

const REASON: Record<string, string> = {
  quota: "is out of credits or hit its usage limit",
  auth: "is signed out or its key was refused",
  unavailable: "isn't reachable",
  other: "failed",
};

async function runOne(c: Connection, job: Job, ev: RouterEvents) {
  const entry = CATALOG[c.kind];
  const model = await resolveModel(c);
  const base = (c.baseUrl || entry.baseUrl || "").replace(/\/$/, "");
  ev.onProvider({
    id: c.id,
    kind: c.kind,
    name: displayName(c),
    vendor: entry.vendor,
    family: entry.family,
    model,
  });

  const prefix = `${c.id}|`;
  const previous = job.previous?.startsWith(prefix) ? job.previous.slice(prefix.length) : undefined;
  const wrapped: RawEvents = { ...ev, onResponseId: (id) => ev.onResponseId(prefix + id) };

  let user = job.user;
  let helixSearch = false;
  if (job.search && !entry.web) {
    ev.onStatus("searching_web", "Searching the live web…");
    try {
      const found = await searchWeb(job.query || job.user.slice(0, 300), job.signal);
      if (found.length) {
        helixSearch = true;
        user = `${sourcesBlock(found)}\n\n=====\n\n${job.user}`;
        for (const f of found) ev.onSource(f.url, f.title);
      }
    } catch {
      /* answer without live sources; the prompt says so */
    }
  }
  const input: RunInput = {
    system: job.system(capsFor(entry, helixSearch)),
    user,
    search: job.search,
    previous,
    signal: job.signal,
  };

  switch (c.kind) {
    case "xai":
    case "openai":
      return runResponses(
        { baseUrl: base, apiKey: c.apiKey || "", model: model || entry.defaultModel!, flavor: c.kind },
        input,
        wrapped,
      );
    case "anthropic":
      return runAnthropic({ baseUrl: base, apiKey: c.apiKey || "", model: model! }, input, wrapped);
    case "gemini":
      return runGemini({ baseUrl: base, apiKey: c.apiKey || "", model: model! }, input, wrapped);
    case "openrouter":
      return runChat(
        { baseUrl: base, apiKey: c.apiKey, model: model || "openrouter/auto", who: "OpenRouter", openrouterWeb: true },
        input,
        wrapped,
      );
    case "compatible":
      if (!model) {
        throw new ProviderError(
          `${displayName(c)}: choose a model in Settings (the server at ${base} listed none)`,
          "other",
        );
      }
      return runChat({ baseUrl: base, apiKey: c.apiKey, model, who: displayName(c) }, input, wrapped);
    default:
      return runCli(c.kind, { command: c.command, model }, input, wrapped);
  }
}

/**
 * Try each connection in order. Move to the next one only when the current one
 * failed before writing anything, so a reader never sees two half answers.
 */
export async function runWithFallback(chain: Connection[], job: Job, ev: RouterEvents) {
  const failures: string[] = [];
  for (let i = 0; i < chain.length; i++) {
    const c = chain[i];
    let wrote = false;
    const guarded: RouterEvents = {
      ...ev,
      onText: (t) => {
        if (t) wrote = true;
        ev.onText(t);
      },
    };
    try {
      await runOne(c, job, guarded);
      return;
    } catch (err) {
      if (job.signal?.aborted) return;
      const e =
        err instanceof ProviderError
          ? err
          : new ProviderError(String((err as Error)?.message || err), "other");
      failures.push(e.message);
      const next = chain[i + 1];
      if (wrote || !next) {
        if (failures.length > 1) {
          throw new ProviderError(`None of your AI connections answered:\n- ${failures.join("\n- ")}`, e.kind);
        }
        throw e;
      }
      ev.onStatus(
        "switching",
        `${displayName(c)} ${REASON[e.kind]} — asking ${displayName(next)}…`,
      );
    }
  }
}

import {
  compareSystem,
  followupSystem,
  forkSystem,
  numbersSystem,
  researchSystem,
  scoutSystem,
  skepticSystem,
} from "./prompts";
import { runWithFallback, type Caps, type Job, type ProviderInfo } from "./providers/router";
import type { Connection } from "./providers/types";

export type Citation = {
  n: number;
  url: string;
  title: string;
  kind: "web" | "x";
};

export type HelixMeta = {
  title: string;
  verdict: string;
  holds: string[];
  fails: string[];
  tensions: string[];
  followups: string[];
  nextTabs: { title: string; url: string }[];
};

export type StreamHandlers = {
  onStatus: (phase: string, label: string) => void;
  onMeta: (meta: HelixMeta) => void;
  onDelta: (text: string) => void;
  onCitation: (c: Citation) => void;
  onDone: (info: { responseId?: string }) => void;
  onError: (message: string) => void;
  onProvider?: (p: ProviderInfo) => void;
};

function kindOf(url: string): "web" | "x" {
  try {
    const h = new URL(url).hostname;
    if (h === "x.com" || h === "twitter.com" || h.endsWith(".x.com")) return "x";
  } catch {
    /* ignore */
  }
  return "web";
}

function titleFromUrl(url: string) {
  try {
    const u = new URL(url);
    if (kindOf(url) === "x") return "X";
    return u.hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function createHelixParser(
  onMeta: (m: HelixMeta) => void,
  onDelta: (t: string) => void,
) {
  let mode: "start" | "meta" | "body" = "start";
  let buf = "";
  return {
    push(text: string) {
      if (mode === "body") {
        onDelta(text);
        return;
      }
      buf += text;
      if (mode === "start") {
        const i = buf.indexOf("«helix»");
        if (i === -1) {
          if (buf.length > 120) {
            mode = "body";
            onDelta(buf);
            buf = "";
          }
          return;
        }
        mode = "meta";
        buf = buf.slice(i + "«helix»".length);
      }
      if (mode === "meta") {
        const j = buf.indexOf("«/helix»");
        if (j === -1) return;
        const raw = buf
          .slice(0, j)
          .trim()
          .replace(/^```(?:json)?\s*/i, "")
          .replace(/\s*```$/, "");
        try {
          onMeta(JSON.parse(raw) as HelixMeta);
        } catch {
          /* the model drifted; the essay is still useful */
        }
        mode = "body";
        const rest = buf.slice(j + "«/helix»".length).replace(/^\n+/, "");
        buf = "";
        if (rest) onDelta(rest);
      }
    },
    /** Short answers that never reached 120 characters. */
    flush() {
      if (mode === "start" && buf) {
        mode = "body";
        onDelta(buf);
        buf = "";
      }
    },
  };
}

export function collectCitations(text: string, extra: { url: string; title?: string }[]) {
  const found = new Map<string, Citation>();
  const re = /\[\[(\d+)\]\]\((https?:[^)\s]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const url = m[2];
    if (found.has(url)) continue;
    found.set(url, { n: Number(m[1]), url, title: titleFromUrl(url), kind: kindOf(url) });
  }
  let n = Math.max(0, ...[...found.values()].map((c) => c.n));
  for (const { url, title } of extra) {
    if (!url || !/^https?:/.test(url)) continue;
    const hit = found.get(url);
    if (hit) {
      if (title && hit.title === titleFromUrl(url)) hit.title = title;
      continue;
    }
    n += 1;
    found.set(url, { n, url, title: title || titleFromUrl(url), kind: kindOf(url) });
  }
  return [...found.values()].sort((a, b) => a.n - b.n);
}

async function run(
  chain: Connection[],
  job: Omit<Job, "signal">,
  handlers: StreamHandlers,
  signal?: AbortSignal,
  opts: { meta: boolean } = { meta: true },
) {
  const parser = createHelixParser(handlers.onMeta, handlers.onDelta);
  const sources: { url: string; title?: string }[] = [];
  let essay = "";
  let responseId: string | undefined;
  let writing = false;
  await runWithFallback(chain, { ...job, signal }, {
    onProvider: (p) => {
      // A new provider starts from scratch.
      sources.length = 0;
      handlers.onProvider?.(p);
    },
    onStatus: (phase, label) => {
      if (!writing || phase === "switching") handlers.onStatus(phase, label);
    },
    onText: (delta) => {
      if (!writing) {
        writing = true;
        handlers.onStatus("writing", "Writing the spine…");
      }
      essay += delta;
      if (opts.meta) parser.push(delta);
      else handlers.onDelta(delta);
    },
    onSource: (url, title) => sources.push({ url, title }),
    onResponseId: (id) => {
      responseId = id;
    },
  });
  if (signal?.aborted) return;
  parser.flush();
  for (const c of collectCitations(essay, sources)) handlers.onCitation(c);
  handlers.onDone({ responseId });
}

export function runResearch(
  chain: Connection[],
  query: string,
  context: string,
  handlers: StreamHandlers,
  signal?: AbortSignal,
) {
  const user = context ? `Continuum so far:\n${context}\n\nResearch this:\n${query}` : query;
  return run(chain, { system: researchSystem, user, query, search: true }, handlers, signal);
}

export function runFollowup(
  chain: Connection[],
  query: string,
  priorEssay: string,
  previous: string | undefined,
  handlers: StreamHandlers,
  signal?: AbortSignal,
) {
  return run(
    chain,
    {
      system: followupSystem,
      user: `Prior answer (abridged):\n${priorEssay.slice(0, 8000)}\n\nFollow-up:\n${query}`,
      query,
      search: true,
      previous,
    },
    handlers,
    signal,
    { meta: false },
  );
}

export function runFork(
  chain: Connection[],
  claim: string,
  context: string,
  handlers: StreamHandlers,
  signal?: AbortSignal,
) {
  return run(
    chain,
    {
      system: forkSystem,
      user: `Claim to fork:\n${claim}\n\nContext:\n${context.slice(0, 8000)}`,
      query: `${claim} criticism counter-evidence`,
      search: true,
    },
    handlers,
    signal,
  );
}

const MIND: Record<string, (c: Caps) => string> = {
  scout: scoutSystem,
  skeptic: skepticSystem,
  numbers: numbersSystem,
  compare: compareSystem,
};

export function runMind(
  chain: Connection[],
  mode: "scout" | "skeptic" | "numbers" | "compare",
  page: string,
  handlers: StreamHandlers,
  signal?: AbortSignal,
) {
  const firstLine = page.split("\n").find((l) => l.trim()) || "";
  return run(
    chain,
    {
      system: MIND[mode] || scoutSystem,
      user: page.slice(0, 18000),
      query: firstLine.slice(0, 200),
      search: mode === "skeptic",
    },
    handlers,
    signal,
    { meta: false },
  );
}

export function handlersFromSse(write: (event: string, data: unknown) => void): StreamHandlers {
  const seen = new Set<string>();
  return {
    onStatus: (phase, label) => write("status", { phase, label }),
    onMeta: (meta) => write("meta", meta),
    onDelta: (text) => write("delta", { text }),
    onCitation: (c) => {
      if (seen.has(c.url)) return;
      seen.add(c.url);
      write("citation", c);
    },
    onDone: (info) => write("done", info),
    onError: (message) => write("error", { message }),
    onProvider: (p) => write("provider", p),
  };
}

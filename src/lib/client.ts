import type { Citation, HelixMeta } from "./types";

export type ProviderInfo = {
  id: string;
  kind: string;
  name: string;
  vendor: string;
  family: string;
  model?: string;
};

export type StreamEvent = {
  onStatus?: (phase: string, label: string) => void;
  onMeta?: (meta: HelixMeta) => void;
  onDelta?: (text: string) => void;
  onCitation?: (c: Citation) => void;
  onDone?: (info: { responseId?: string }) => void;
  onError?: (message: string) => void;
  onProvider?: (p: ProviderInfo) => void;
};

function parseSse(raw: string): { event: string; data: string } | null {
  let event = "message";
  const data: string[] = [];
  for (const line of raw.replace(/\r/g, "").split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
  }
  if (!data.length) return null;
  return { event, data: data.join("\n") };
}

/** Streams one Helix job from whichever AI connection answers first. */
export async function streamAi(
  path: string,
  body: unknown,
  ev: StreamEvent,
  signal?: AbortSignal,
) {
  let res: Response;
  try {
    res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (signal?.aborted) return;
    ev.onError?.("Helix could not reach its local AI service. Reload the window and try again.");
    return;
  }
  if (!res.ok || !res.body) {
    const t = await res.text().catch(() => res.statusText);
    ev.onError?.(t || "Helix could not reach its local AI service");
    return;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let finished = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf("\n\n")) !== -1) {
      const raw = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const parsed = parseSse(raw);
      if (!parsed) continue;
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(parsed.data) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (parsed.event === "status")
        ev.onStatus?.(String(data.phase || ""), String(data.label || ""));
      else if (parsed.event === "meta") ev.onMeta?.(data as unknown as HelixMeta);
      else if (parsed.event === "delta") ev.onDelta?.(String(data.text || ""));
      else if (parsed.event === "citation") ev.onCitation?.(data as unknown as Citation);
      else if (parsed.event === "provider") ev.onProvider?.(data as unknown as ProviderInfo);
      else if (parsed.event === "done") {
        finished = true;
        ev.onDone?.({ responseId: data.responseId as string | undefined });
      } else if (parsed.event === "error") {
        finished = true;
        ev.onError?.(String(data.message || "error"));
      }
    }
  }
  if (!finished && !signal?.aborted) {
    ev.onError?.("The answer stopped before it finished.");
  }
}

/** @deprecated kept for older call sites */
export const streamGrok = streamAi;

export type HelixStatus = {
  live: boolean;
  demo: boolean;
  hasKey: boolean;
  assistant: string;
  reach: string;
  model: string;
  provider: ProviderInfo | null;
  fallbacks: string[];
};

const LEGACY_KEY = "helix:key";

/** Builds before 0.3 kept an xAI key in page storage; move it into the key store once. */
async function migrateLegacyKey() {
  const key = localStorage.getItem(LEGACY_KEY);
  if (!key) return;
  try {
    const res = await fetch("/api/key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key }),
    });
    if (res.ok) localStorage.removeItem(LEGACY_KEY);
  } catch {
    /* try again next launch */
  }
}

export async function fetchStatus(): Promise<HelixStatus> {
  await migrateLegacyKey();
  const res = await fetch("/api/status");
  return (await res.json()) as HelixStatus;
}

export async function extractUrl(url: string) {
  const res = await fetch(`/api/extract?url=${encodeURIComponent(url)}`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "extract failed");
  return data;
}

// ---- AI connections -------------------------------------------------------

export type ConnectionDraft = {
  id: string;
  kind: string;
  enabled: boolean;
  label?: string;
  /** Only sent when the person typed a new key; "" clears a saved key. */
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  command?: string;
};

export type PublicConnection = ConnectionDraft & {
  hasKey: boolean;
  keyHint?: string;
  name: string;
  vendor: string;
  family: "api" | "subscription" | "local";
  web: boolean;
  x: boolean;
  source?: "env" | "user";
};

export type CatalogEntry = {
  kind: string;
  name: string;
  vendor: string;
  family: "api" | "subscription" | "local";
  web: boolean;
  x: boolean;
  billing: string;
  keyPlaceholder?: string;
  keyUrl?: string;
  baseUrl?: string;
  defaultModel?: string;
  signIn?: string;
  installHint?: string;
};

export type Subscription = {
  kind: string;
  name: string;
  vendor: string;
  billing: string;
  installed: boolean;
  path?: string;
  signIn: "signed-in" | "unknown";
  signInCommand?: string;
  installHint?: string;
};

export type ConnectionsPayload = {
  connections: PublicConnection[];
  subscriptions: Subscription[];
  catalog: CatalogEntry[];
  presets: { label: string; baseUrl: string }[];
  store: { secure: boolean; where: string };
};

export type TestResult = {
  ok: boolean;
  model?: string;
  ms?: number;
  reply?: string;
  error?: string;
  kind?: string;
};

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error((await res.text().catch(() => "")) || res.statusText);
  return (await res.json()) as T;
}

export async function fetchConnections() {
  return json<ConnectionsPayload>(await fetch("/api/connections"));
}

export async function saveConnections(connections: ConnectionDraft[]) {
  return json<ConnectionsPayload>(
    await fetch("/api/connections", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ connections }),
    }),
  );
}

export async function testConnection(connection: ConnectionDraft) {
  return json<TestResult>(
    await fetch("/api/connections/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ connection }),
    }),
  );
}

export async function listModels(connection: ConnectionDraft) {
  return json<{ models: string[]; suggested?: string; error?: string }>(
    await fetch("/api/connections/models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ connection }),
    }),
  );
}

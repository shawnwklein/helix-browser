import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { API_KINDS, CATALOG, pickModel, SUBSCRIPTION_KINDS } from "./catalog";
import { commandFor, signInHint } from "./cli";
import type { Connection, ProviderKind, PublicConnection } from "./types";

/** Where connections are kept. The desktop app swaps in OS-encrypted storage. */
export type SecretStore = {
  load: () => string | null;
  save: (data: string) => void;
  /** True when the store is encrypted by the operating system. */
  secure: boolean;
  where: string;
};

function fileStore(): SecretStore {
  const dir = process.env.HELIX_CONFIG_DIR || path.join(homedir(), ".config", "helix-dev");
  const file = path.join(dir, "connections.json");
  return {
    secure: false,
    where: file,
    load: () => (existsSync(file) ? readFileSync(file, "utf8") : null),
    save: (data) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, data, { encoding: "utf8", mode: 0o600 });
      try {
        chmodSync(file, 0o600);
      } catch {
        /* Windows */
      }
    },
  };
}

let store: SecretStore = fileStore();
let cache: Connection[] | null = null;

export function configureStore(s: SecretStore) {
  store = s;
  cache = null;
}

export function storeInfo() {
  return { secure: store.secure, where: store.where };
}

const KINDS = new Set<ProviderKind>([...API_KINDS, ...SUBSCRIPTION_KINDS]);

function sanitize(c: Partial<Connection>): Connection | null {
  if (!c || typeof c.id !== "string" || !c.kind || !KINDS.has(c.kind)) return null;
  const s = (v: unknown, max = 400) =>
    typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined;
  return {
    id: c.id.slice(0, 80),
    kind: c.kind,
    enabled: c.enabled !== false,
    label: s(c.label, 60),
    apiKey: s(c.apiKey, 400),
    baseUrl: s(c.baseUrl, 300),
    model: s(c.model, 120),
    command: s(c.command, 400),
    source: "user",
  };
}

export function loadUserConnections(): Connection[] {
  if (cache) return cache;
  try {
    const raw = store.load();
    const parsed = raw ? (JSON.parse(raw) as { connections?: Partial<Connection>[] }) : {};
    cache = (parsed.connections || []).map(sanitize).filter(Boolean) as Connection[];
  } catch {
    cache = [];
  }
  return cache;
}

function persist(list: Connection[]) {
  cache = list;
  store.save(JSON.stringify({ version: 1, connections: list }, null, 2));
}

/** Keys found in the environment (XAI_API_KEY, OPENAI_API_KEY…), not stored. */
export function envConnections(): Connection[] {
  const out: Connection[] = [];
  for (const kind of API_KINDS) {
    const e = CATALOG[kind];
    for (const name of e.envKeys || []) {
      const key = process.env[name]?.trim();
      if (key) {
        out.push({ id: `env-${kind}`, kind, enabled: true, apiKey: key, source: "env" });
        break;
      }
    }
  }
  const m = process.env.HELIX_MODEL?.trim();
  const xai = out.find((c) => c.kind === "xai");
  if (m && xai) xai.model = m;
  return out;
}

/**
 * Every connection in fallback order. Saved entries come first; an entry whose
 * id is an environment connection ("env-openai") only carries its place,
 * on/off switch and model, and the key keeps coming from the environment.
 * Environment keys nobody has placed yet go last.
 */
export function allConnections(): Connection[] {
  const env = new Map(envConnections().map((c) => [c.id, c]));
  const used = new Set<string>();
  const out: Connection[] = [];
  for (const u of loadUserConnections()) {
    const e = env.get(u.id);
    if (e) {
      used.add(u.id);
      out.push({ ...e, ...u, apiKey: u.apiKey || e.apiKey, source: u.apiKey ? "user" : "env" });
    } else if (!u.id.startsWith("env-")) {
      out.push(u);
    }
  }
  for (const [id, e] of env) if (!used.has(id)) out.push(e);
  return out;
}

export function activeChain(): Connection[] {
  return allConnections().filter(
    (c) =>
      c.enabled &&
      (CATALOG[c.kind].family === "subscription" || c.apiKey || c.kind === "compatible"),
  );
}

export function displayName(c: Connection) {
  if (c.label) return c.label;
  const e = CATALOG[c.kind];
  if (c.kind === "compatible" && c.model) return c.model.split(/[/:]/)[0];
  return e.name;
}

export function toPublic(c: Connection): PublicConnection {
  const e = CATALOG[c.kind];
  const { apiKey, ...rest } = c;
  return {
    ...rest,
    hasKey: Boolean(apiKey),
    keyHint: apiKey ? `…${apiKey.slice(-4)}` : undefined,
    name: displayName(c),
    vendor: e.vendor,
    family: e.family,
    web: e.web,
    x: e.x,
  };
}

/**
 * Replace the saved list. A connection sent without apiKey keeps its saved key;
 * an empty string clears it. Environment connections are never written.
 */
export function saveConnections(next: Partial<Connection>[]) {
  const prev = new Map(loadUserConnections().map((c) => [c.id, c]));
  const list: Connection[] = [];
  const seen = new Set<string>();
  for (const raw of next) {
    if (!raw || typeof raw.id !== "string" || seen.has(raw.id)) continue;
    seen.add(raw.id);
    const old = prev.get(raw.id);
    const merged = sanitize({
      ...old,
      ...raw,
      // Never write an environment key to disk; keep a saved key unless cleared.
      apiKey: raw.apiKey === undefined ? old?.apiKey : raw.apiKey,
    });
    if (merged) list.push(merged);
  }
  persist(list);
  modelCache.clear();
  return list;
}

export function detectSubscriptions() {
  return SUBSCRIPTION_KINDS.map((kind) => {
    const found = commandFor(kind);
    return {
      kind,
      name: CATALOG[kind].name,
      vendor: CATALOG[kind].vendor,
      billing: CATALOG[kind].billing,
      installed: Boolean(found),
      path: found,
      signIn: found ? signInHint(kind) : "unknown",
      signInCommand: CATALOG[kind].signIn,
      installHint: CATALOG[kind].installHint,
    };
  });
}

const modelCache = new Map<string, { at: number; ids: string[] }>();

function baseUrl(c: Connection) {
  return (c.baseUrl || CATALOG[c.kind].baseUrl || "").replace(/\/$/, "");
}

const CLI_MODELS: Partial<Record<ProviderKind, string[]>> = {
  "claude-cli": ["opus", "sonnet", "haiku"],
  "gemini-cli": ["gemini-2.5-pro", "gemini-2.5-flash"],
};

/** The provider's live model list (cached ten minutes). */
export async function listModels(c: Connection): Promise<string[]> {
  const e = CATALOG[c.kind];
  if (e.family === "subscription") return CLI_MODELS[c.kind] || [];
  const hit = modelCache.get(c.id);
  if (hit && Date.now() - hit.at < 600_000) return hit.ids;
  const base = baseUrl(c);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 8000);
  try {
    let ids: string[] = [];
    if (c.kind === "anthropic") {
      const r = await fetch(`${base}/models?limit=100`, {
        headers: { "x-api-key": c.apiKey || "", "anthropic-version": "2023-06-01" },
        signal: ac.signal,
      });
      if (!r.ok) throw new Error(`Anthropic ${r.status}`);
      ids = ((await r.json()).data || []).map((m: { id: string }) => m.id);
    } else if (c.kind === "gemini") {
      const r = await fetch(`${base}/models?pageSize=200`, {
        headers: { "x-goog-api-key": c.apiKey || "" },
        signal: ac.signal,
      });
      if (!r.ok) throw new Error(`Gemini ${r.status}`);
      ids = ((await r.json()).models || [])
        .filter((m: { supportedGenerationMethods?: string[] }) =>
          (m.supportedGenerationMethods || []).includes("generateContent"),
        )
        .map((m: { name: string }) => m.name.replace(/^models\//, ""));
    } else {
      const headers: Record<string, string> = {};
      if (c.apiKey) headers.Authorization = `Bearer ${c.apiKey}`;
      const r = await fetch(`${base}/models`, { headers, signal: ac.signal });
      if (!r.ok) throw new Error(`${e.vendor} ${r.status}`);
      ids = ((await r.json()).data || []).map((m: { id: string }) => m.id);
    }
    ids = [...new Set(ids)].sort();
    modelCache.set(c.id, { at: Date.now(), ids });
    return ids;
  } finally {
    clearTimeout(timer);
  }
}

/** The model to use: the person's choice, else the newest sensible one. */
export async function resolveModel(c: Connection): Promise<string | undefined> {
  if (c.model) return c.model;
  const e = CATALOG[c.kind];
  if (e.family === "subscription") return undefined;
  try {
    const ids = await listModels(c);
    return pickModel(c.kind, ids) || e.defaultModel;
  } catch {
    return e.defaultModel;
  }
}

/** Every way Helix can reach a model. */
export type ProviderKind =
  // API keys / credits
  | "xai"
  | "openai"
  | "anthropic"
  | "gemini"
  | "openrouter"
  | "compatible"
  // Subscriptions, through the vendor's own signed-in app
  | "claude-cli"
  | "codex-cli"
  | "grok-cli"
  | "cursor-cli"
  | "gemini-cli";

export type ProviderFamily = "api" | "subscription" | "local";

/** One saved connection. Secrets stay in the main process. */
export type Connection = {
  id: string;
  kind: ProviderKind;
  enabled: boolean;
  label?: string;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  command?: string;
  /** "env" connections come from environment variables and are not stored. */
  source?: "env" | "user";
};

/** What the renderer is allowed to see about a connection. */
export type PublicConnection = Omit<Connection, "apiKey"> & {
  hasKey: boolean;
  keyHint?: string;
  name: string;
  vendor: string;
  family: ProviderFamily;
  web: boolean;
  x: boolean;
};

export type RunInput = {
  system: string;
  user: string;
  /** Ask the provider to use its live web search when it has one. */
  search: boolean;
  /** Provider-side thread id from an earlier answer (Responses APIs). */
  previous?: string;
  signal?: AbortSignal;
};

export type RawEvents = {
  onStatus: (phase: string, label: string) => void;
  onText: (delta: string) => void;
  onSource: (url: string, title?: string) => void;
  onResponseId: (id: string) => void;
};

export type ErrorKind = "quota" | "auth" | "unavailable" | "other";

export class ProviderError extends Error {
  kind: ErrorKind;
  status?: number;
  constructor(message: string, kind: ErrorKind, status?: number) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

const QUOTA =
  /insufficient[_ ]quota|out of credits|credit balance|no credits|credits? (are )?exhausted|billing|payment required|quota|usage limit|limit reached|rate[_ ]limit|too many requests|exceeded your|spending limit|upgrade (your )?plan|not available on free|model unavailable on free/i;
const AUTH =
  /not signed in|not logged in|unauthori[sz]ed|invalid (x-)?api[_ -]?key|incorrect api key|authentication|could not be refreshed|sign in again|log ?in again|permission denied|forbidden|invalid_api_key/i;

export function classifyError(message: string, status?: number): ErrorKind {
  if (status === 402 || status === 429) return "quota";
  if (status === 401 || status === 403) return "auth";
  if (QUOTA.test(message)) return "quota";
  if (AUTH.test(message)) return "auth";
  if (
    (status !== undefined && status >= 500) ||
    /ENOENT|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|isn't installed|not found on this computer/i.test(
      message,
    )
  )
    return "unavailable";
  return "other";
}

export function providerError(message: string, status?: number) {
  return new ProviderError(message, classifyError(message, status), status);
}

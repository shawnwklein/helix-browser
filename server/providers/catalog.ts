import type { ProviderFamily, ProviderKind } from "./types";

export type CatalogEntry = {
  kind: ProviderKind;
  /** What the assistant is called in the chrome ("Ask Claude about…"). */
  name: string;
  vendor: string;
  family: ProviderFamily;
  /** Has live web search the model can call. */
  web: boolean;
  /** Has native X search. */
  x: boolean;
  /** How the person pays for it, in plain words. */
  billing: string;
  envKeys?: string[];
  keyPlaceholder?: string;
  keyUrl?: string;
  baseUrl?: string;
  defaultModel?: string;
  /** Picks a sensible default from the provider's live model list. */
  modelPattern?: RegExp;
  command?: string;
  /** Extra command names to look for (Windows shims, renamed binaries). */
  commandAliases?: string[];
  signIn?: string;
  installHint?: string;
};

export const CATALOG: Record<ProviderKind, CatalogEntry> = {
  "claude-cli": {
    kind: "claude-cli",
    name: "Claude",
    vendor: "Anthropic",
    family: "subscription",
    web: true,
    x: false,
    billing: "Claude Pro or Max, through Claude Code",
    command: "claude",
    signIn: "claude",
    installHint: "Install Claude Code from claude.com/code and sign in once.",
  },
  "codex-cli": {
    kind: "codex-cli",
    name: "ChatGPT",
    vendor: "OpenAI",
    family: "subscription",
    web: true,
    x: false,
    billing: "ChatGPT Plus, Pro or Business, through Codex",
    command: "codex",
    signIn: "codex login",
    installHint: "Install Codex (npm i -g @openai/codex) and run codex login.",
  },
  "grok-cli": {
    kind: "grok-cli",
    name: "Grok",
    vendor: "xAI",
    family: "subscription",
    web: true,
    x: false,
    billing: "SuperGrok or X Premium, through the Grok CLI",
    command: "grok",
    signIn: "grok login",
    installHint: "Install the Grok CLI and run grok login.",
  },
  "cursor-cli": {
    kind: "cursor-cli",
    name: "Cursor",
    vendor: "Cursor",
    family: "subscription",
    web: true,
    x: false,
    billing: "Cursor plan, through Cursor Agent",
    command: "cursor-agent",
    commandAliases: ["agent"],
    signIn: "cursor-agent login",
    installHint: "Install Cursor Agent (cursor.com/cli) and run cursor-agent login.",
  },
  "gemini-cli": {
    kind: "gemini-cli",
    name: "Gemini",
    vendor: "Google",
    family: "subscription",
    web: true,
    x: false,
    billing: "Google AI Pro or a Google account, through Gemini CLI",
    command: "gemini",
    signIn: "gemini",
    installHint: "Install Gemini CLI (npm i -g @google/gemini-cli) and sign in once.",
  },
  xai: {
    kind: "xai",
    name: "Grok",
    vendor: "xAI",
    family: "api",
    web: true,
    x: true,
    billing: "xAI API credits",
    envKeys: ["XAI_API_KEY"],
    keyPlaceholder: "xai-…",
    keyUrl: "https://console.x.ai",
    baseUrl: "https://api.x.ai/v1",
    defaultModel: "grok-4.6",
    modelPattern: /^grok-\d+(\.\d+)?$/,
  },
  openai: {
    kind: "openai",
    name: "ChatGPT",
    vendor: "OpenAI",
    family: "api",
    web: true,
    x: false,
    billing: "OpenAI API credits",
    envKeys: ["OPENAI_API_KEY"],
    keyPlaceholder: "sk-…",
    keyUrl: "https://platform.openai.com/api-keys",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-5",
    modelPattern: /^gpt-\d+(\.\d+)?$/,
  },
  anthropic: {
    kind: "anthropic",
    name: "Claude",
    vendor: "Anthropic",
    family: "api",
    web: true,
    x: false,
    billing: "Anthropic API credits",
    envKeys: ["ANTHROPIC_API_KEY"],
    keyPlaceholder: "sk-ant-…",
    keyUrl: "https://console.anthropic.com/settings/keys",
    baseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-sonnet-4-5",
    modelPattern: /^claude-sonnet-\d/,
  },
  gemini: {
    kind: "gemini",
    name: "Gemini",
    vendor: "Google",
    family: "api",
    web: true,
    x: false,
    billing: "Google AI Studio key (free tier or credits)",
    envKeys: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
    keyPlaceholder: "AIza…",
    keyUrl: "https://aistudio.google.com/apikey",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    defaultModel: "gemini-2.5-pro",
    modelPattern: /^gemini-\d+(\.\d+)?-pro$/,
  },
  openrouter: {
    kind: "openrouter",
    name: "OpenRouter",
    vendor: "OpenRouter",
    family: "api",
    web: true,
    x: false,
    billing: "OpenRouter credits (any model)",
    envKeys: ["OPENROUTER_API_KEY"],
    keyPlaceholder: "sk-or-…",
    keyUrl: "https://openrouter.ai/keys",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "openrouter/auto",
  },
  compatible: {
    kind: "compatible",
    name: "AI",
    vendor: "OpenAI-compatible",
    family: "local",
    web: false,
    x: false,
    billing: "Any OpenAI-compatible server: Ollama, LM Studio, DeepSeek, Groq, Mistral…",
    keyPlaceholder: "optional",
    baseUrl: "http://127.0.0.1:11434/v1",
  },
};

/** Ready-made endpoints for the OpenAI-compatible connection. */
export const COMPATIBLE_PRESETS = [
  { label: "Ollama (this computer)", baseUrl: "http://127.0.0.1:11434/v1" },
  { label: "LM Studio (this computer)", baseUrl: "http://127.0.0.1:1234/v1" },
  { label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1" },
  { label: "Groq", baseUrl: "https://api.groq.com/openai/v1" },
  { label: "Mistral", baseUrl: "https://api.mistral.ai/v1" },
  { label: "Together", baseUrl: "https://api.together.xyz/v1" },
];

export const SUBSCRIPTION_KINDS: ProviderKind[] = [
  "claude-cli",
  "codex-cli",
  "grok-cli",
  "gemini-cli",
  "cursor-cli",
];

export const API_KINDS: ProviderKind[] = [
  "xai",
  "openai",
  "anthropic",
  "gemini",
  "openrouter",
  "compatible",
];

function versionKey(id: string) {
  return (id.match(/\d+(\.\d+)?/g) || []).map(Number);
}

/** Newest model whose id matches the provider's pattern, else the default. */
export function pickModel(kind: ProviderKind, ids: string[]): string | undefined {
  const entry = CATALOG[kind];
  const clean = ids.map((id) => id.replace(/^models\//, ""));
  if (!entry.modelPattern) return entry.defaultModel || clean[0];
  const hits = clean.filter((id) => entry.modelPattern!.test(id));
  if (!hits.length) return entry.defaultModel || clean[0];
  hits.sort((a, b) => {
    const va = versionKey(a);
    const vb = versionKey(b);
    for (let i = 0; i < Math.max(va.length, vb.length); i++) {
      const d = (vb[i] ?? 0) - (va[i] ?? 0);
      if (d) return d;
    }
    return a.localeCompare(b);
  });
  return hits[0];
}

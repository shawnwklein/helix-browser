/**
 * Live smoke test against real providers on this computer. Not part of the
 * gate: it spends real subscription usage and needs the network.
 *   node scripts/live-check.mjs claude-cli
 *   node scripts/live-check.mjs ollama:qwen3.5:4b
 *   node scripts/live-check.mjs codex-cli,claude-cli      (fallback order)
 */
import { runResearch } from "../server/engine";
import type { Connection, ProviderKind } from "../server/providers/types";

const spec = process.argv[2] || "claude-cli";
const question = process.argv[3] || "What did the most recent NASA Artemis mission accomplish, and what is next?";

const chain: Connection[] = spec.split(",").map((s, i) => {
  if (s.startsWith("ollama:")) {
    return { id: `ollama-${i}`, kind: "compatible", enabled: true, baseUrl: "http://127.0.0.1:11434/v1", model: s.slice(7), label: "Ollama" };
  }
  return { id: s, kind: s as ProviderKind, enabled: true };
});

const started = Date.now();
const status: string[] = [];
const providers: string[] = [];
let title = "";
let essay = "";
const cites: string[] = [];
let error = "";
await runResearch(chain, question, "", {
  onStatus: (_p, l) => status.push(l),
  onMeta: (m) => (title = m.title),
  onDelta: (t) => (essay += t),
  onCitation: (c) => cites.push(c.url),
  onDone: () => {},
  onError: (m) => (error = m),
  onProvider: (p) => providers.push(`${p.name}${p.model ? ` (${p.model})` : ""}`),
}).catch((e) => (error = String(e.message || e)));

console.log(JSON.stringify({
  spec,
  seconds: Math.round((Date.now() - started) / 1000),
  providers,
  status: [...new Set(status)],
  title,
  essayChars: essay.length,
  citations: cites.length,
  firstCitations: cites.slice(0, 3),
  opening: essay.slice(0, 280),
  error,
}, null, 2));
process.exit(error || !essay ? 1 : 0);

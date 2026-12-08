/**
 * Provider-layer tests. Bundled by scripts/test-providers.mjs and run in Node.
 * No network: API providers are exercised against a local mock server, and
 * subscription apps against fake CLI programs that print recorded output.
 */
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { collectCitations, createHelixParser, runResearch } from "../server/engine";
import { pickModel } from "../server/providers/catalog";
import { AgentStreamParser, runCli } from "../server/providers/cli";
import {
  activeChain,
  allConnections,
  configureStore,
  saveConnections,
  toPublic,
} from "../server/providers/connections";
import { runWithFallback } from "../server/providers/router";
import { classifyError, ProviderError, type Connection } from "../server/providers/types";
import { bingUrl, configureBrowserSearch, keywords, parseBing, parseResults, relevant, searchWeb } from "../server/websearch";
import { handleApi } from "../server/api";

let passed = 0;
const failures: string[] = [];
async function test(name: string, fn: () => unknown | Promise<unknown>) {
  try {
    await fn();
    passed++;
  } catch (err) {
    failures.push(`${name}: ${(err as Error).stack || err}`);
  }
}

function collect() {
  const out = { text: "", status: [] as string[], sources: [] as string[], ids: [] as string[] };
  return {
    out,
    ev: {
      onStatus: (_p: string, label: string) => out.status.push(label),
      onText: (t: string) => (out.text += t),
      onSource: (u: string) => out.sources.push(u),
      onResponseId: (id: string) => out.ids.push(id),
    },
  };
}

function feed(p: AgentStreamParser, lines: unknown[]) {
  for (const l of lines) p.line(typeof l === "string" ? l : JSON.stringify(l));
  p.finish();
}

const se = (event: unknown) => ({ type: "stream_event", event });

// ---------------------------------------------------------------- parsers

await test("claude: recorded single answer", () => {
  const { out, ev } = collect();
  feed(new AgentStreamParser(ev), [
    { type: "system", subtype: "init", tools: [] },
    se({ type: "message_start", message: { id: "msg_1" } }),
    se({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
    se({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "pong" } }),
    { type: "assistant", message: { content: [{ type: "text", text: "pong" }] } },
    se({ type: "content_block_stop", index: 0 }),
    se({ type: "message_delta", delta: { stop_reason: "end_turn" } }),
    se({ type: "message_stop" }),
    { type: "rate_limit_event" },
    { type: "result", subtype: "success", is_error: false, result: "pong" },
  ]);
  assert.equal(out.text, "pong");
});

await test("claude: preamble before a web search is dropped", () => {
  const { out, ev } = collect();
  feed(new AgentStreamParser(ev), [
    se({ type: "message_start", message: { id: "m1" } }),
    se({ type: "content_block_delta", delta: { type: "text_delta", text: "I'll search for that." } }),
    se({ type: "content_block_start", content_block: { type: "tool_use", name: "WebSearch" } }),
    se({ type: "message_delta", delta: { stop_reason: "tool_use" } }),
    { type: "user", message: { content: [{ type: "tool_result" }] } },
    se({ type: "message_start", message: { id: "m2" } }),
    se({ type: "content_block_delta", delta: { type: "text_delta", text: "«helix»{\"title\":\"T\"}«/helix»\n" } }),
    se({ type: "content_block_delta", delta: { type: "text_delta", text: "Body [[1]](https://a.example/x)." } }),
    se({ type: "message_delta", delta: { stop_reason: "end_turn" } }),
    { type: "result", subtype: "success", result: "ignored because deltas streamed" },
  ]);
  assert.ok(!out.text.includes("I'll search"), out.text);
  assert.ok(out.text.startsWith("«helix»"), out.text);
  assert.ok(out.status.includes("Searching the live web…"));
});

await test("claude: usage-limit result becomes an error", () => {
  const { out, ev } = collect();
  const p = new AgentStreamParser(ev);
  feed(p, [{ type: "result", subtype: "success", is_error: true, result: "Claude AI usage limit reached|1796889600" }]);
  assert.equal(out.text, "");
  assert.match(p.error || "", /usage limit/);
  assert.equal(classifyError(p.error || ""), "quota");
});

await test("cursor: recorded partial + final message gives the answer once", () => {
  const { out, ev } = collect();
  feed(new AgentStreamParser(ev), [
    { type: "system", subtype: "init", model: "Auto" },
    { type: "user", message: { role: "user", content: [{ type: "text", text: "q" }] } },
    { type: "thinking", subtype: "delta", text: "The" },
    { type: "thinking", subtype: "completed" },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "po" }] }, timestamp_ms: 1 },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "ng" }] }, timestamp_ms: 2 },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "pong" }] } },
    { type: "result", subtype: "success", is_error: false, result: "pong" },
  ]);
  assert.equal(out.text, "pong");
});

await test("cursor: text before a tool call is dropped", () => {
  const { out, ev } = collect();
  feed(new AgentStreamParser(ev), [
    { type: "assistant", message: { content: [{ type: "text", text: "Let me look." }] }, timestamp_ms: 1 },
    { type: "tool_call", subtype: "started", tool_call: { webSearchToolCall: {} } },
    { type: "tool_call", subtype: "completed", tool_call: { webSearchToolCall: {} } },
    { type: "assistant", message: { content: [{ type: "text", text: "Answer." }] }, timestamp_ms: 2 },
    { type: "assistant", message: { content: [{ type: "text", text: "Let me look.Answer." }] } },
    { type: "result", subtype: "success", result: "Answer." },
  ]);
  assert.equal(out.text, "Answer.");
});

await test("codex: keeps the final agent message, ignores warnings", () => {
  const { out, ev } = collect();
  const p = new AgentStreamParser(ev, "codex");
  feed(p, [
    { type: "thread.started", thread_id: "t" },
    { type: "item.completed", item: { id: "i0", type: "error", message: "[features].memory_tool is deprecated" } },
    { type: "turn.started" },
    { type: "item.started", item: { type: "web_search", query: "q" } },
    { type: "item.completed", item: { type: "agent_message", text: "Searching now." } },
    { type: "item.completed", item: { type: "agent_message", text: "Final answer." } },
    { type: "turn.completed", usage: {} },
  ]);
  assert.equal(out.text, "Final answer.");
  assert.equal(p.error, undefined);
  assert.ok(out.status.includes("Searching the live web…"));
});

await test("codex: recorded expired sign-in is an auth error", () => {
  const { ev } = collect();
  const p = new AgentStreamParser(ev, "codex");
  feed(p, [
    { type: "error", message: "Reconnecting... 2/5 (workspace routing discovery unauthorized (401))" },
    { type: "turn.failed", error: { message: "workspace routing discovery unauthorized (401)" } },
  ]);
  assert.equal(classifyError(p.error || ""), "auth");
});

await test("grok: messages-json deltas without the stream_event wrapper", () => {
  const { out, ev } = collect();
  feed(new AgentStreamParser(ev), [
    { type: "message_start", message: { id: "g" } },
    { type: "content_block_delta", delta: { type: "text_delta", text: "Hi " } },
    { type: "content_block_delta", delta: { type: "text_delta", text: "there" } },
    { type: "message_delta", delta: { stop_reason: "end_turn" } },
  ]);
  assert.equal(out.text, "Hi there");
});

await test("grok: recorded signed-out line", () => {
  const { ev } = collect();
  const p = new AgentStreamParser(ev);
  feed(p, [{ type: "error", message: "Not signed in. To authenticate without a browser, run:\n  grok login --device-code" }]);
  assert.equal(classifyError(p.error || ""), "auth");
});

await test("gemini cli: message deltas", () => {
  const { out, ev } = collect();
  feed(new AgentStreamParser(ev), [
    { type: "init" },
    { type: "message", role: "user", content: "q" },
    { type: "message", role: "assistant", content: "A", delta: true },
    { type: "message", role: "assistant", content: "B", delta: true },
    { type: "result", status: "success" },
  ]);
  assert.equal(out.text, "AB");
});

await test("non-JSON noise is ignored", () => {
  const { out, ev } = collect();
  feed(new AgentStreamParser(ev), ["Loading…", "", "{broken", { type: "result", result: "ok" }]);
  assert.equal(out.text, "ok");
});

// ---------------------------------------------------------------- helpers

await test("classifyError", () => {
  assert.equal(classifyError("x", 402), "quota");
  assert.equal(classifyError("x", 429), "quota");
  assert.equal(classifyError("x", 401), "auth");
  assert.equal(classifyError("You exceeded your current quota (insufficient_quota)"), "quota");
  assert.equal(classifyError("Your credit balance is too low"), "quota");
  assert.equal(classifyError("Model unavailable on Free Free includes Grok 4.7"), "quota");
  assert.equal(classifyError("Invalid API key"), "auth");
  assert.equal(classifyError("connect ECONNREFUSED 127.0.0.1:11434"), "unavailable");
  assert.equal(classifyError("something odd"), "other");
});

await test("pickModel prefers the newest matching model", () => {
  assert.equal(pickModel("openai", ["gpt-4o", "gpt-5", "gpt-5.1", "gpt-5.1-mini", "o3"]), "gpt-5.1");
  assert.equal(pickModel("xai", ["grok-4.6", "grok-4.7", "grok-4.7-mini", "grok-code"]), "grok-4.7");
  assert.equal(pickModel("anthropic", ["claude-haiku-4-5", "claude-sonnet-4-5", "claude-sonnet-5"]), "claude-sonnet-5");
  assert.equal(pickModel("gemini", ["models/gemini-2.5-flash", "models/gemini-2.5-pro", "models/gemini-3-pro"]), "gemini-3-pro");
  assert.equal(pickModel("xai", []), "grok-4.6");
});

await test("helix parser: metadata in a code fence, and short answers flush", () => {
  const metas: unknown[] = [];
  let body = "";
  const p = createHelixParser((m) => metas.push(m), (t) => (body += t));
  p.push('«helix»\n```json\n{"title":"X","verdict":"v","holds":[],"fails":[],"tensions":[],"followups":[],"nextTabs":[]}\n```\n«/helix»\nEssay');
  p.flush();
  assert.equal((metas[0] as { title: string }).title, "X");
  assert.equal(body, "Essay");
  let short = "";
  const q = createHelixParser(() => {}, (t) => (short += t));
  q.push("Yes.");
  q.flush();
  assert.equal(short, "Yes.");
});

await test("citations: inline numbers kept, extra sources appended with titles", () => {
  const c = collectCitations("a [[2]](https://b.example/p) and [[1]](https://x.com/s/1)", [
    { url: "https://b.example/p", title: "B paper" },
    { url: "https://c.example/", title: "C" },
    { url: "javascript:alert(1)" },
  ]);
  assert.deepEqual(
    c.map((x) => [x.n, x.url, x.kind]),
    [
      [1, "https://x.com/s/1", "x"],
      [2, "https://b.example/p", "web"],
      [3, "https://c.example/", "web"],
    ],
  );
  assert.equal(c[1].title, "B paper");
});

await test("DuckDuckGo results parse and unwrap redirect links", () => {
  const html = `<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fa&rut=x">Example A</a><a class="result__snippet">Snippet A</a></div>
  <div class="result"><a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Ad</a></div>
  <div class="result"><a class="result__a" href="https://example.net/b">B</a></div>`;
  const r = parseResults(html);
  assert.deepEqual(r.map((x) => x.url), ["https://example.org/a", "https://example.net/b"]);
  assert.equal(r[0].snippet, "Snippet A");
});

await test("Bing results decode their /ck/a redirect links", () => {
  const enc = "a1" + Buffer.from("https://www.nasa.gov/artemis/").toString("base64").replace(/=+$/, "");
  assert.equal(bingUrl(`https://www.bing.com/ck/a?!&&p=abc&u=${enc}&ntb=1`), "https://www.nasa.gov/artemis/");
  const html = `<ol><li class="b_algo"><h2><a href="https://www.bing.com/ck/a?!&amp;&amp;p=x&amp;u=${enc}">Artemis - NASA</a></h2><div class="b_caption"><p>Artemis  II flew.</p></div></li>
  <li class="b_algo"><h2><a href="https://www.bing.com/images/search?q=x">Images</a></h2></li>
  <li class="b_algo"><h2><a href="https://example.com/b">B</a></h2><p>b</p></li></ol>`;
  assert.deepEqual(parseBing(html), [
    { url: "https://www.nasa.gov/artemis/", title: "Artemis - NASA", snippet: "Artemis II flew." },
    { url: "https://example.com/b", title: "B", snippet: "b" },
  ]);
});

await test("search: key words, and junk results for a question are dropped", () => {
  const q = "What did the most recent NASA Artemis mission accomplish, and what is next?";
  assert.deepEqual(keywords(q), ["nasa", "artemis", "mission", "accomplish"]);
  // Recorded 2026-12-08: scripted Bing matched only the word "did".
  const junk = [
    { url: "https://www.d-id.com/", title: "D-ID | The #1 Choice for AI Generated Video Creation Platform", snippet: "" },
    { url: "https://www.merriam-webster.com/dictionary/did", title: "DID Definition & Meaning", snippet: "past tense of do" },
  ];
  for (const h of junk) assert.equal(relevant(h, keywords(q)), false, h.url);
  assert.equal(
    relevant({ url: "https://www.nasa.gov/artemis-ii/", title: "Artemis II: NASA's First Crewed Lunar Flyby", snippet: "" }, keywords(q)),
    true,
  );
  assert.equal(relevant({ url: "https://x.example", title: "anything", snippet: "" }, keywords("what is it")), true);
});

await test("search: the desktop's hidden-window results are decoded and filtered", async () => {
  const enc = "a1" + Buffer.from("https://www.nasa.gov/artemis/").toString("base64");
  const prev = process.env.HELIX_SEARCH_ENDPOINT;
  delete process.env.HELIX_SEARCH_ENDPOINT;
  const realFetch = globalThis.fetch;
  // No network: page extraction and Wikipedia both fail fast.
  globalThis.fetch = (async () => {
    throw new Error("offline");
  }) as typeof fetch;
  try {
    configureBrowserSearch(async () => [
      { url: `https://www.bing.com/ck/a?!&&p=1&u=${enc}`, title: "Artemis program - NASA", snippet: "NASA Artemis mission to the Moon" },
      { url: "https://www.d-id.com/", title: "D-ID video", snippet: "" },
      { url: "https://www.bing.com/images/search?q=x", title: "Images of NASA Artemis", snippet: "" },
    ]);
    const found = await searchWeb("What did the most recent NASA Artemis mission accomplish?");
    assert.deepEqual(found.map((f) => f.url), ["https://www.nasa.gov/artemis/"]);
    assert.equal(found[0].text, "NASA Artemis mission to the Moon");
  } finally {
    configureBrowserSearch(null);
    globalThis.fetch = realFetch;
    if (prev !== undefined) process.env.HELIX_SEARCH_ENDPOINT = prev;
  }
});

// ---------------------------------------------------------------- mock API server

type Handler = (req: IncomingMessage, res: ServerResponse, body: string) => void;
const routes = new Map<string, Handler>();
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const h = routes.get(`${req.method} ${req.url?.split("?")[0]}`);
    if (h) h(req, res, body);
    else {
      res.statusCode = 404;
      res.end("{}");
    }
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

function sse(res: ServerResponse, events: [string | null, unknown][]) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const [event, data] of events) {
    res.write(`${event ? `event: ${event}\n` : ""}data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`);
  }
  res.end();
}

let lastBodies: Record<string, any> = {};
routes.set("POST /broke/responses", (_q, res) => {
  res.writeHead(429, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: { message: "You exceeded your current quota", type: "insufficient_quota" } }));
});
routes.set("POST /claude/messages", (q, res, body) => {
  lastBodies.anthropic = JSON.parse(body);
  assert.equal(q.headers["x-api-key"], "sk-ant-test");
  sse(res, [
    ["message_start", { type: "message_start", message: { id: "msg_9" } }],
    ["content_block_start", { type: "content_block_start", content_block: { type: "server_tool_use", name: "web_search" } }],
    ["content_block_start", { type: "content_block_start", content_block: { type: "text", text: "" } }],
    ["content_block_delta", { type: "content_block_delta", delta: { type: "text_delta", text: '«helix»{"title":"Fusion","verdict":"Not yet","holds":["h"],"fails":["f"],"tensions":[],"followups":["q"],"nextTabs":[]}«/helix»\n' } }],
    ["content_block_delta", { type: "content_block_delta", delta: { type: "text_delta", text: "Fusion is close [[1]](https://iter.example/news)." } }],
    ["content_block_delta", { type: "content_block_delta", delta: { type: "citations_delta", citation: { type: "web_search_result_location", url: "https://iter.example/news", title: "ITER news" } } }],
    ["message_stop", { type: "message_stop" }],
  ]);
});
routes.set("POST /half/chat/completions", (_q, res) => {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Partial" } }] })}\n\n`);
  res.write(`data: ${JSON.stringify({ error: { message: "upstream died", code: 500 } })}\n\n`);
  res.end();
});
routes.set("POST /local/chat/completions", (_q, res, body) => {
  lastBodies.local = JSON.parse(body);
  sse(res, [
    [null, { id: "c1", choices: [{ delta: { content: "Local " } }] }],
    [null, { id: "c1", choices: [{ delta: { content: "answer", annotations: [{ type: "url_citation", url_citation: { url: "https://or.example/", title: "OR" } }] } }] }],
    [null, "[DONE]"],
  ]);
});
routes.set("GET /local/models", (_q, res) => {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ data: [{ id: "llama3.3" }, { id: "qwen3" }] }));
});
routes.set("POST /oai/responses", (_q, res, body) => {
  lastBodies.openai = JSON.parse(body);
  sse(res, [
    ["response.created", { type: "response.created", response: { id: "resp_1" } }],
    ["response.web_search_call.searching", { type: "response.web_search_call.searching" }],
    ["response.reasoning_summary_text.delta", { type: "response.reasoning_summary_text.delta", delta: "thinking…" }],
    ["response.output_text.delta", { type: "response.output_text.delta", delta: "Answer" }],
    ["response.output_text.annotation.added", { type: "response.output_text.annotation.added", annotation: { type: "url_citation", url: "https://src.example/", title: "Src" } }],
    ["response.completed", { type: "response.completed", response: { id: "resp_1" } }],
  ]);
});
routes.set("POST /gem/models/gemini-3-pro:streamGenerateContent", (q, res, body) => {
  lastBodies.gemini = JSON.parse(body);
  assert.equal(q.headers["x-goog-api-key"], "AIza-test");
  sse(res, [
    [null, { candidates: [{ content: { parts: [{ text: "Gem", thought: false }, { text: "secret", thought: true }] } }] }],
    [null, { candidates: [{ content: { parts: [{ text: "ini" }] }, groundingMetadata: { webSearchQueries: ["q"], groundingChunks: [{ web: { uri: "https://g.example/", title: "G" } }] } }], responseId: "r9" }],
  ]);
});

const conn = (c: Partial<Connection> & Pick<Connection, "id" | "kind">): Connection => ({ enabled: true, ...c });
const job = (over: Record<string, unknown> = {}) => ({
  system: () => "sys",
  user: "question",
  search: true,
  ...over,
});

await test("router: out-of-credits provider falls through to the next one", async () => {
  const { out, ev } = collect();
  const providers: string[] = [];
  await runWithFallback(
    [
      conn({ id: "a", kind: "openai", apiKey: "sk-x", baseUrl: `${base}/broke`, model: "gpt-5" }),
      conn({ id: "b", kind: "anthropic", apiKey: "sk-ant-test", baseUrl: `${base}/claude`, model: "claude-sonnet-5" }),
    ],
    job(),
    { ...ev, onProvider: (p) => providers.push(p.name) },
  );
  assert.deepEqual(providers, ["ChatGPT", "Claude"]);
  assert.ok(out.status.some((s) => /ChatGPT is out of credits.*asking Claude/.test(s)), out.status.join(" | "));
  assert.ok(out.text.includes("Fusion is close"));
  assert.deepEqual(out.sources, ["https://iter.example/news"]);
  assert.deepEqual(lastBodies.anthropic.tools, [{ type: "web_search_20250305", name: "web_search", max_uses: 6 }]);
  assert.deepEqual(out.ids, ["b|msg_9"]);
});

await test("router: no second answer once the first one started writing", async () => {
  const { out, ev } = collect();
  await assert.rejects(
    runWithFallback(
      [
        conn({ id: "h", kind: "compatible", baseUrl: `${base}/half`, model: "m" }),
        conn({ id: "b", kind: "anthropic", apiKey: "sk-ant-test", baseUrl: `${base}/claude`, model: "c" }),
      ],
      job({ search: false }),
      { ...ev, onProvider: () => {} },
    ),
    /upstream died/,
  );
  assert.equal(out.text, "Partial");
});

await test("router: every provider failing lists each reason", async () => {
  const { ev } = collect();
  await assert.rejects(
    runWithFallback(
      [
        conn({ id: "a", kind: "openai", apiKey: "k", baseUrl: `${base}/broke`, model: "m" }),
        conn({ id: "b", kind: "xai", apiKey: "k", baseUrl: `${base}/broke`, model: "m" }),
      ],
      job(),
      { ...ev, onProvider: () => {} },
    ),
    (err: Error) => err instanceof ProviderError && /None of your AI connections answered/.test(err.message) && /xAI 429/.test(err.message),
  );
});

await test("openai responses: web_search tool, annotations, reasoning text not shown", async () => {
  const { out, ev } = collect();
  await runWithFallback([conn({ id: "o", kind: "openai", apiKey: "k", baseUrl: `${base}/oai`, model: "gpt-5" })], job(), { ...ev, onProvider: () => {} });
  assert.equal(out.text, "Answer");
  assert.deepEqual(lastBodies.openai.tools, [{ type: "web_search" }]);
  assert.deepEqual(out.sources, ["https://src.example/"]);
  assert.ok(out.status.includes("Searching the live web…"));
});

await test("xai responses: adds X search and code interpreter", async () => {
  const { ev } = collect();
  routes.set("POST /xai/responses", routes.get("POST /oai/responses")!);
  await runWithFallback([conn({ id: "x", kind: "xai", apiKey: "k", baseUrl: `${base}/xai`, model: "grok-4.7" })], job(), { ...ev, onProvider: () => {} });
  assert.deepEqual(lastBodies.openai.tools.map((t: { type: string }) => t.type), ["web_search", "x_search", "code_interpreter"]);
});

await test("gemini: google_search grounding, thoughts hidden", async () => {
  const { out, ev } = collect();
  await runWithFallback([conn({ id: "g", kind: "gemini", apiKey: "AIza-test", baseUrl: `${base}/gem`, model: "gemini-3-pro" })], job(), { ...ev, onProvider: () => {} });
  assert.equal(out.text, "Gemini");
  assert.deepEqual(lastBodies.gemini.tools, [{ google_search: {} }]);
  assert.deepEqual(out.sources, ["https://g.example/"]);
});

await test("compatible server: picks a model from its list and streams", async () => {
  const { out, ev } = collect();
  let model = "";
  await runWithFallback([conn({ id: "l", kind: "compatible", baseUrl: `${base}/local` })], job({ search: false }), {
    ...ev,
    onProvider: (p) => (model = p.model || ""),
  });
  assert.equal(model, "llama3.3");
  assert.equal(out.text, "Local answer");
  assert.equal(lastBodies.local.messages[0].content, "sys");
  assert.deepEqual(out.sources, ["https://or.example/"]);
});

await test("engine: research answer gives metadata, essay and citations", async () => {
  const events: Record<string, unknown[]> = {};
  const push = (k: string) => (v: unknown) => (events[k] ||= []).push(v);
  await runResearch(
    [conn({ id: "b", kind: "anthropic", apiKey: "sk-ant-test", baseUrl: `${base}/claude`, model: "c" })],
    "is fusion here",
    "",
    {
      onStatus: (_p, l) => push("status")(l),
      onMeta: push("meta"),
      onDelta: push("delta"),
      onCitation: push("citation"),
      onDone: push("done"),
      onError: push("error"),
      onProvider: push("provider"),
    },
  );
  assert.equal((events.meta[0] as { title: string }).title, "Fusion");
  assert.equal((events.delta as string[]).join(""), "Fusion is close [[1]](https://iter.example/news).");
  assert.deepEqual(events.citation, [{ n: 1, url: "https://iter.example/news", title: "ITER news", kind: "web" }]);
  assert.equal(events.error, undefined);
  assert.match(lastBodies.anthropic.system, /live web search/);
  assert.doesNotMatch(lastBodies.anthropic.system, /On X\*\*/);
});

// ---------------------------------------------------------------- fake CLIs

const WIN = process.platform === "win32";
if (!WIN) {
  const bin = mkdtempSync(path.join(tmpdir(), "helix-fakebin-"));
  const script = (name: string, body: string) => {
    const f = path.join(bin, name);
    writeFileSync(f, `#!/usr/bin/env node\n${body}\n`);
    chmodSync(f, 0o755);
  };
  script(
    "claude",
    `let input="";process.stdin.on("data",d=>input+=d);process.stdin.on("end",()=>{
      const args=process.argv.slice(2);
      const sys=require("fs").readFileSync(args[args.indexOf("--system-prompt-file")+1],"utf8");
      const out=(o)=>console.log(JSON.stringify(o));
      out({type:"system",subtype:"init"});
      out({type:"stream_event",event:{type:"message_start",message:{id:"m"}}});
      out({type:"stream_event",event:{type:"content_block_delta",delta:{type:"text_delta",text:"got:"+input+"|tools="+args[args.indexOf("--tools")+1]+"|rules="+sys.includes("not a coding session")}}});
      out({type:"stream_event",event:{type:"message_delta",delta:{stop_reason:"end_turn"}}});
      out({type:"result",subtype:"success",result:"x"});
    });`,
  );
  script(
    "codex",
    `const a=process.argv.slice(2);process.stdin.resume();process.stdin.on("end",()=>{
      if(a.some(x=>x.includes('"'))){console.log(JSON.stringify({type:"turn.failed",error:{message:"quoted argument "+a.join(" ")}}));process.exit(3);}
      if(!a.some(x=>/^web_search=(live|disabled)$/.test(x))){console.log(JSON.stringify({type:"turn.failed",error:{message:"no web_search setting: "+a.join(" ")}}));process.exit(3);}
      console.log(JSON.stringify({type:"turn.failed",error:{message:"workspace routing discovery unauthorized (401)"}}));process.exit(1);});`,
  );
  script("cursor-agent", `process.stderr.write("Error: You've hit your usage limit\\n");process.exit(2);`);
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${oldPath}`;

  await test("cli: claude gets the question on stdin and only web tools", async () => {
    const { out, ev } = collect();
    await runCli("claude-cli", {}, { system: "S", user: "hello?", search: true }, ev);
    assert.equal(out.text, "got:hello?|tools=WebSearch,WebFetch|rules=true");
    const off = collect();
    await runCli("claude-cli", {}, { system: "S", user: "q", search: false }, off.ev);
    assert.match(off.out.text, /tools=\|/);
  });

  await test("cli: signed-out codex is an auth failure", async () => {
    const { ev } = collect();
    await assert.rejects(
      runCli("codex-cli", {}, { system: "S", user: "q", search: true }, ev),
      (e: Error) => e instanceof ProviderError && e.kind === "auth" && /401/.test(e.message),
    );
  });

  await test("cli: a usage limit on stderr is a quota failure", async () => {
    const { ev } = collect();
    await assert.rejects(
      runCli("cursor-cli", {}, { system: "S", user: "q", search: true }, ev),
      (e: Error) => e instanceof ProviderError && e.kind === "quota",
    );
  });

  await test("cli: missing app says it isn't installed", async () => {
    const { ev } = collect();
    await assert.rejects(
      runCli("gemini-cli", { command: path.join(bin, "nope") }, { system: "S", user: "q", search: true }, ev).catch((e) => {
        throw e;
      }),
      (e: Error) => e instanceof ProviderError && (e.kind === "unavailable" || /isn't installed|ENOENT/.test(e.message)),
    );
  });

  await test("router: signed-out subscription falls back to an API key", async () => {
    const { out, ev } = collect();
    await runWithFallback(
      [
        conn({ id: "codex-cli", kind: "codex-cli" }),
        conn({ id: "l", kind: "compatible", baseUrl: `${base}/local`, model: "llama3.3" }),
      ],
      job({ search: false }),
      { ...ev, onProvider: () => {} },
    );
    assert.ok(out.status.some((s) => /ChatGPT is signed out.*asking llama3\.3/.test(s)), out.status.join(" | "));
    assert.equal(out.text, "Local answer");
  });

  process.env.PATH = oldPath;
  rmSync(bin, { recursive: true, force: true });
}

// ---------------------------------------------------------------- connections + API

let stored: string | null = null;
configureStore({ secure: true, where: "memory", load: () => stored, save: (d) => (stored = d) });

await test("connections: keys kept across saves, never shown, env keys never written", () => {
  process.env.OPENAI_API_KEY = "sk-env-secret-1234";
  saveConnections([{ id: "anth", kind: "anthropic", enabled: true, apiKey: "sk-ant-secret-9876" }]);
  // The page sends the list back without keys; the saved key must survive.
  const pub = allConnections().map(toPublic);
  assert.deepEqual(pub.map((c) => c.id), ["anth", "env-openai"]);
  assert.equal(pub[0].keyHint, "…9876");
  assert.ok(!JSON.stringify(pub).includes("secret"));
  saveConnections(pub.map(({ id, kind, enabled }) => ({ id, kind, enabled })).reverse());
  assert.ok(!stored!.includes("sk-env-secret"), "env key written to disk");
  assert.ok(stored!.includes("sk-ant-secret-9876"));
  assert.deepEqual(activeChain().map((c) => c.id), ["env-openai", "anth"]);
  assert.equal(activeChain()[0].apiKey, "sk-env-secret-1234");
  saveConnections([{ id: "anth", kind: "anthropic", enabled: true, apiKey: "" }]);
  assert.equal(activeChain().find((c) => c.id === "anth"), undefined, "cleared key must drop out");
  saveConnections([{ id: "bad", kind: "nope" as never, enabled: true }]);
  delete process.env.OPENAI_API_KEY;
  assert.deepEqual(allConnections(), []);
});

async function call(method: string, url: string, body?: unknown) {
  const req = Object.assign(
    (async function* () {
      if (body !== undefined) yield Buffer.from(JSON.stringify(body));
    })(),
    { method, url, headers: {} },
  ) as unknown as IncomingMessage;
  let status = 200;
  let text = "";
  const headers: Record<string, string> = {};
  const res = {
    headersSent: false,
    writableFinished: false,
    set statusCode(v: number) {
      status = v;
    },
    setHeader: (k: string, v: string) => (headers[k] = v),
    writeHead: (s: number) => (status = s),
    write: (c: string) => (text += c),
    end: (c?: string) => {
      text += c || "";
    },
    on: () => {},
  } as unknown as ServerResponse;
  await handleApi(req, res);
  return { status, text, json: () => JSON.parse(text) };
}

await test("api: demo with nothing connected, live once a connection is saved", async () => {
  let s = (await call("GET", "/api/status")).json();
  assert.equal(s.demo, true);
  assert.equal(s.assistant, "Helix");
  await call("PUT", "/api/connections", {
    connections: [{ id: "l", kind: "compatible", enabled: true, baseUrl: `${base}/local`, model: "qwen3", label: "Qwen here" }],
  });
  s = (await call("GET", "/api/status")).json();
  assert.equal(s.live, true);
  assert.equal(s.assistant, "Qwen here");
  assert.equal(s.reach, "Helix's web search");
});

await test("api: old builds' saved xAI key moves into the store, not the page", async () => {
  const r = await call("POST", "/api/key", { key: "xai-legacy-secret-5555" });
  assert.equal(r.json().assistant, "Grok");
  const list = await call("GET", "/api/connections");
  assert.ok(!list.text.includes("xai-legacy-secret"));
  assert.equal(list.json().connections[0].keyHint, "…5555");
  assert.equal(list.json().connections[1].label, "Qwen here");
});

await test("api: test endpoint reports a working server", async () => {
  const r = (await call("POST", "/api/connections/test", { connection: { id: "l", kind: "compatible" } })).json();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.reply, "Local answer");
});

await test("api: model list endpoint", async () => {
  const r = (await call("POST", "/api/connections/models", { connection: { kind: "compatible", baseUrl: `${base}/local` } })).json();
  assert.deepEqual(r.models, ["llama3.3", "qwen3"]);
});

await test("api: old /api/grok route still streams through the chain", async () => {
  await call("PUT", "/api/connections", {
    connections: [{ id: "l", kind: "compatible", enabled: true, baseUrl: `${base}/local`, model: "qwen3" }],
  });
  const r = await call("POST", "/api/grok/mind", { mode: "scout", page: "Page text" });
  assert.match(r.text, /event: provider/);
  assert.match(r.text, /Local /);
  assert.match(r.text, /event: done/);
});

server.close();
if (failures.length) {
  console.error(failures.join("\n\n"));
  console.error(`\n${failures.length} provider test(s) failed, ${passed} passed`);
  process.exit(1);
}
console.log(`provider tests passed (${passed})`);

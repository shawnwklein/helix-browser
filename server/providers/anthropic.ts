import { iterateSse } from "../sse";
import { failFromResponse } from "./responses";
import { providerError, type RawEvents, type RunInput } from "./types";

type Target = { baseUrl: string; apiKey: string; model: string };

/** Anthropic Messages API with the server-side web search tool. */
export async function runAnthropic(t: Target, input: RunInput, ev: RawEvents) {
  let res: Response;
  try {
    res = await fetch(`${t.baseUrl.replace(/\/$/, "")}/messages`, {
      method: "POST",
      headers: {
        "x-api-key": t.apiKey,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
      },
      signal: input.signal,
      body: JSON.stringify({
        model: t.model,
        max_tokens: 8192,
        stream: true,
        system: input.system,
        messages: [{ role: "user", content: input.user }],
        ...(input.search
          ? { tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 6 }] }
          : {}),
      }),
    });
  } catch (err) {
    if (input.signal?.aborted) return;
    throw providerError(`Anthropic: ${(err as Error).message}`);
  }
  if (!res.ok) await failFromResponse(res, "Anthropic");

  for await (const sse of iterateSse(res)) {
    if (input.signal?.aborted) return;
    if (!sse.data) continue;
    let j: Record<string, any>;
    try {
      j = JSON.parse(sse.data);
    } catch {
      continue;
    }
    if (j.type === "error") {
      throw providerError(`Anthropic: ${j.error?.message || "stream error"}`);
    }
    if (j.type === "message_start" && j.message?.id) ev.onResponseId(j.message.id);
    if (j.type === "content_block_start") {
      const b = j.content_block || {};
      if (b.type === "server_tool_use") ev.onStatus("searching_web", "Searching the live web…");
      if (b.type === "web_search_tool_result") ev.onStatus("reading", "Reading sources…");
      if (b.type === "text" && Array.isArray(b.citations))
        for (const c of b.citations) if (c?.url) ev.onSource(c.url, c.title);
    }
    if (j.type === "content_block_delta") {
      const d = j.delta || {};
      if (d.type === "text_delta" && d.text) ev.onText(d.text);
      if (d.type === "citations_delta" && d.citation?.url)
        ev.onSource(d.citation.url, d.citation.title);
    }
  }
}

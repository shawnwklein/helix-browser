import { iterateSse } from "../sse";
import { failFromResponse } from "./responses";
import { providerError, type RawEvents, type RunInput } from "./types";

type Target = {
  baseUrl: string;
  apiKey?: string;
  model: string;
  who: string;
  /** OpenRouter's web plugin gives any model live search. */
  openrouterWeb?: boolean;
};

/** Any OpenAI-compatible /chat/completions server (OpenRouter, Ollama, LM Studio, DeepSeek…). */
export async function runChat(t: Target, input: RunInput, ev: RawEvents) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (t.apiKey) headers.Authorization = `Bearer ${t.apiKey}`;
  if (t.openrouterWeb !== undefined) {
    headers["HTTP-Referer"] = "https://github.com/shawnwklein/helix-browser";
    headers["X-Title"] = "Helix";
  }
  let res: Response;
  try {
    res = await fetch(`${t.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers,
      signal: input.signal,
      body: JSON.stringify({
        model: t.model,
        stream: true,
        messages: [
          { role: "system", content: input.system },
          { role: "user", content: input.user },
        ],
        ...(t.openrouterWeb && input.search ? { plugins: [{ id: "web" }] } : {}),
      }),
    });
  } catch (err) {
    if (input.signal?.aborted) return;
    throw providerError(`${t.who}: ${(err as Error).message}`);
  }
  if (!res.ok) await failFromResponse(res, t.who);

  let thinking = false;
  for await (const sse of iterateSse(res)) {
    if (input.signal?.aborted) return;
    if (!sse.data || sse.data === "[DONE]") continue;
    let j: Record<string, any>;
    try {
      j = JSON.parse(sse.data);
    } catch {
      continue;
    }
    if (j.error) {
      throw providerError(`${t.who}: ${j.error.message || "stream error"}`, Number(j.error.code) || undefined);
    }
    if (j.id) ev.onResponseId(String(j.id));
    const choice = j.choices?.[0];
    const delta = choice?.delta || {};
    for (const a of delta.annotations || choice?.message?.annotations || []) {
      const u = a?.url_citation?.url || a?.url;
      if (u) ev.onSource(u, a?.url_citation?.title || a?.title);
    }
    if ((delta.reasoning || delta.reasoning_content) && !thinking) {
      thinking = true;
      ev.onStatus("reading", "Thinking…");
    }
    if (typeof delta.content === "string" && delta.content) ev.onText(delta.content);
  }
}

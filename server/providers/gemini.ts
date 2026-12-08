import { iterateSse } from "../sse";
import { failFromResponse } from "./responses";
import { providerError, type RawEvents, type RunInput } from "./types";

type Target = { baseUrl: string; apiKey: string; model: string };

/** Google Gemini API, streamed, grounded with Google Search. */
export async function runGemini(t: Target, input: RunInput, ev: RawEvents) {
  const model = t.model.replace(/^models\//, "");
  let res: Response;
  try {
    res = await fetch(
      `${t.baseUrl.replace(/\/$/, "")}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
      {
        method: "POST",
        headers: { "x-goog-api-key": t.apiKey, "Content-Type": "application/json" },
        signal: input.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: input.system }] },
          contents: [{ role: "user", parts: [{ text: input.user }] }],
          ...(input.search ? { tools: [{ google_search: {} }] } : {}),
        }),
      },
    );
  } catch (err) {
    if (input.signal?.aborted) return;
    throw providerError(`Gemini: ${(err as Error).message}`);
  }
  if (!res.ok) await failFromResponse(res, "Gemini");

  let searched = false;
  for await (const sse of iterateSse(res)) {
    if (input.signal?.aborted) return;
    if (!sse.data) continue;
    let j: Record<string, any>;
    try {
      j = JSON.parse(sse.data);
    } catch {
      continue;
    }
    if (j.error) throw providerError(`Gemini: ${j.error.message || "stream error"}`, j.error.code);
    if (j.responseId) ev.onResponseId(j.responseId);
    const cand = j.candidates?.[0];
    if (!cand) continue;
    const g = cand.groundingMetadata;
    if (g) {
      if (!searched && g.webSearchQueries?.length) {
        searched = true;
        ev.onStatus("searching_web", "Searching the live web…");
      }
      for (const chunk of g.groundingChunks || []) {
        if (chunk?.web?.uri) ev.onSource(chunk.web.uri, chunk.web.title);
      }
    }
    for (const part of cand.content?.parts || []) {
      if (typeof part.text === "string" && !part.thought) ev.onText(part.text);
    }
  }
}

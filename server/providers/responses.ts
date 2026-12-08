import { iterateSse } from "../sse";
import { providerError, type RawEvents, type RunInput } from "./types";

export type HttpTarget = {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** xAI adds x_search and code_interpreter next to web_search. */
  flavor: "xai" | "openai";
};

export async function failFromResponse(res: Response, who: string): Promise<never> {
  const body = await res.text().catch(() => "");
  let detail = body.slice(0, 400);
  try {
    const j = JSON.parse(body) as {
      error?: { message?: string; type?: string; code?: string } | string;
      message?: string;
    };
    const e = j.error;
    detail =
      (typeof e === "string" ? e : e?.message || e?.code || e?.type) ||
      j.message ||
      detail;
  } catch {
    /* not JSON */
  }
  throw providerError(`${who} ${res.status}: ${detail}`, res.status);
}

export function phaseFromEvent(type: string): { phase: string; label: string } | null {
  const t = type.toLowerCase();
  if (t.includes("web_search") || t.includes("server_tool"))
    return { phase: "searching_web", label: "Searching the live web…" };
  if (t.includes("x_search")) return { phase: "searching_x", label: "Listening to X…" };
  if (t.includes("code")) return { phase: "reading", label: "Running numbers…" };
  if (t.includes("in_progress") || t.includes("output_item"))
    return { phase: "reading", label: "Reading sources…" };
  return null;
}

/** xAI and OpenAI Responses API, streamed. */
export async function runResponses(target: HttpTarget, input: RunInput, ev: RawEvents) {
  const tools: unknown[] = [];
  if (input.search) {
    if (target.flavor === "xai") {
      tools.push(
        { type: "web_search", enable_image_search: true },
        { type: "x_search" },
        { type: "code_interpreter" },
      );
    } else {
      tools.push({ type: "web_search" });
    }
  }
  const who = target.flavor === "xai" ? "xAI" : "OpenAI";
  let res: Response;
  try {
    res = await fetch(`${target.baseUrl.replace(/\/$/, "")}/responses`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${target.apiKey}`,
        "Content-Type": "application/json",
      },
      signal: input.signal,
      body: JSON.stringify({
        model: target.model,
        stream: true,
        input: [
          { role: "system", content: input.system },
          { role: "user", content: input.user },
        ],
        ...(tools.length ? { tools } : {}),
        ...(input.previous ? { previous_response_id: input.previous } : {}),
      }),
    });
  } catch (err) {
    if (input.signal?.aborted) return;
    throw providerError(`${who}: ${(err as Error).message}`);
  }
  if (!res.ok) await failFromResponse(res, who);

  let writing = false;
  for await (const sse of iterateSse(res)) {
    if (input.signal?.aborted) return;
    if (!sse.data || sse.data === "[DONE]") continue;
    let json: Record<string, unknown>;
    try {
      json = JSON.parse(sse.data) as Record<string, unknown>;
    } catch {
      continue;
    }
    const type = String(sse.event || json.type || "");
    if (type === "error" || type === "response.failed") {
      const r = json.response as { error?: { message?: string } } | undefined;
      const msg =
        (json.error as { message?: string } | undefined)?.message ||
        (json.message as string | undefined) ||
        r?.error?.message ||
        "the model stopped with an error";
      throw providerError(`${who}: ${msg}`);
    }
    const response = json.response as
      | { id?: string; citations?: string[] }
      | undefined;
    if (response?.id) ev.onResponseId(response.id);
    if (Array.isArray(response?.citations))
      for (const u of response!.citations!) ev.onSource(u);
    if (Array.isArray(json.citations))
      for (const u of json.citations as string[]) ev.onSource(u);

    // OpenAI: url_citation annotations ride beside the text.
    const ann = json.annotation as
      | { type?: string; url?: string; title?: string }
      | undefined;
    if (ann?.url) ev.onSource(ann.url, ann.title);

    const phase = phaseFromEvent(type);
    if (phase && !writing) ev.onStatus(phase.phase, phase.label);

    let delta = "";
    if (type === "response.output_text.delta" && typeof json.delta === "string") {
      delta = json.delta;
    } else if (typeof json.delta === "string" && type.includes("output_text")) {
      delta = json.delta;
    }
    if (delta) {
      writing = true;
      ev.onText(delta);
    }
  }
}

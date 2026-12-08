import { JSDOM } from "jsdom";
import { extractPage } from "./extract";

export type Found = { n: number; url: string; title: string; text: string };
type Hit = { url: string; title: string; snippet: string };

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const HEADERS = { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9" };

function ddgUrl(href: string) {
  try {
    const u = new URL(href, "https://duckduckgo.com");
    const uddg = u.searchParams.get("uddg");
    return uddg ? decodeURIComponent(uddg) : u.href;
  } catch {
    return "";
  }
}

/** DuckDuckGo's no-script results page. */
export function parseResults(html: string, limit = 5): Hit[] {
  const doc = new JSDOM(html).window.document;
  const out: Hit[] = [];
  for (const a of Array.from(doc.querySelectorAll("a.result__a"))) {
    const url = ddgUrl(a.getAttribute("href") || "");
    if (!/^https?:/.test(url) || /duckduckgo\.com\/y\.js/.test(url)) continue;
    const box = a.closest(".result");
    const snippet = box?.querySelector(".result__snippet")?.textContent?.trim() || "";
    out.push({ url, title: a.textContent?.trim() || url, snippet });
    if (out.length >= limit) break;
  }
  return out;
}

/** Bing wraps result links as /ck/a?…&u=a1<base64url of the real address>. */
export function bingUrl(href: string) {
  try {
    const u = new URL(href, "https://www.bing.com");
    if (u.hostname.endsWith("bing.com") && u.pathname.startsWith("/ck/")) {
      const enc = u.searchParams.get("u") || "";
      if (!enc.startsWith("a1")) return "";
      const b64 = enc.slice(2).replace(/-/g, "+").replace(/_/g, "/");
      return Buffer.from(b64, "base64").toString("utf8");
    }
    return u.href;
  } catch {
    return "";
  }
}

export function parseBing(html: string, limit = 5): Hit[] {
  const doc = new JSDOM(html).window.document;
  const out: Hit[] = [];
  for (const li of Array.from(doc.querySelectorAll("li.b_algo"))) {
    const a = li.querySelector("h2 a");
    const url = bingUrl(a?.getAttribute("href") || "");
    if (!/^https?:/.test(url) || /(^|\.)bing\.com\//.test(new URL(url).hostname + "/")) continue;
    const snippet = (li.querySelector(".b_caption p, p")?.textContent || "").replace(/\s+/g, " ").trim();
    out.push({ url, title: a?.textContent?.trim() || url, snippet });
    if (out.length >= limit) break;
  }
  return out;
}

async function get(url: string, init: RequestInit, signal?: AbortSignal) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 10000);
  const onAbort = () => ac.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const res = await fetch(url, { ...init, signal: ac.signal, redirect: "follow" });
    return res.ok ? await res.text() : "";
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

type Engine = (q: string, signal?: AbortSignal) => Promise<Hit[]>;

/**
 * A search run in a real, hidden Chromium window. Search pages answer scripted
 * requests with bot checks or one-word matches; a real browser gets the real
 * results. The desktop app installs one; the web preview has none.
 */
export type BrowserSearch = (query: string) => Promise<{ url: string; title: string; snippet: string }[]>;
let browserSearch: BrowserSearch | null = null;
export function configureBrowserSearch(fn: BrowserSearch | null) {
  browserSearch = fn;
}

const inBrowser: Engine = async (q) => {
  if (!browserSearch) return [];
  try {
    const raw = await browserSearch(q);
    return raw
      .map((h) => ({ ...h, url: bingUrl(h.url) }))
      .filter((h) => /^https?:/.test(h.url) && !/\.bing\.com$|^bing\.com$/.test(new URL(h.url).hostname));
  } catch {
    return [];
  }
};

/** Only used by tests, which point HELIX_SEARCH_ENDPOINT at a local page. */
const endpoint: Engine = async (q, signal) =>
  parseResults(
    await get(
      process.env.HELIX_SEARCH_ENDPOINT || "",
      {
        method: "POST",
        headers: { ...HEADERS, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ q }).toString(),
      },
      signal,
    ),
  );

const wikipedia: Engine = async (q, signal) => {
  const raw = await get(
    `https://en.wikipedia.org/w/api.php?action=query&list=search&srlimit=4&format=json&srsearch=${encodeURIComponent(
      keywords(q).join(" ") || q,
    )}`,
    { headers: HEADERS },
    signal,
  );
  try {
    const list = (JSON.parse(raw).query?.search || []) as { title: string; snippet: string }[];
    return list.map((r) => ({
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, "_"))}`,
      title: `${r.title} — Wikipedia`,
      snippet: r.snippet.replace(/<[^>]+>/g, ""),
    }));
  } catch {
    return [];
  }
};

function engines(): Engine[] {
  return process.env.HELIX_SEARCH_ENDPOINT ? [endpoint] : [inBrowser, wikipedia];
}

const STOP = new Set(
  "a an and are as at be but by can could did do does for from had has have how i if in into is it its may me might more most my no not of on or our should so than that the their them then there these they this those to up was we were what when where which who whom why will with would you your about after all also any been before being between both each few further here just like many much new next now only other over own same some such through under until very while recent latest current today tell explain know think".split(
    " ",
  ),
);

/** The words in a question that a relevant page must mention. */
export function keywords(q: string): string[] {
  const words = q.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}.+-]*/gu) || [];
  return [...new Set(words.map((w) => w.replace(/[.]+$/, "")).filter((w) => w.length > 2 && !STOP.has(w)))];
}

/** Drop results that share too few of the question's key words to be about it. */
export function relevant(hit: Hit, kws: string[]) {
  if (!kws.length) return true;
  const hay = `${hit.title} ${hit.snippet} ${decodeURIComponent(hit.url)}`.toLowerCase();
  const n = kws.filter((k) => hay.includes(k)).length;
  return n >= Math.min(2, kws.length);
}

/**
 * Helix's own search, for models that have no web tool (local models,
 * most OpenAI-compatible servers): a hidden Chromium window in the desktop
 * app, then Wikipedia. Results that don't mention the question's key words
 * are dropped. Results become numbered sources the model must cite as [[n]](url).
 */
export async function searchWeb(query: string, signal?: AbortSignal): Promise<Found[]> {
  const q = query.replace(/\s+/g, " ").trim().slice(0, 300);
  if (!q) return [];
  const kws = keywords(q);
  const hits: Hit[] = [];
  for (const engine of engines()) {
    if (signal?.aborted) return [];
    for (const h of await engine(q, signal)) {
      if (relevant(h, kws) && !hits.some((x) => x.url === h.url)) hits.push(h);
    }
    if (hits.length >= 4) break;
  }
  const top = hits.slice(0, 5);
  const pages = await Promise.all(
    top.map(async (h, i) => {
      let text = h.snippet;
      try {
        const p = await Promise.race([
          extractPage(h.url),
          new Promise<never>((_, rej) => setTimeout(() => rej(new Error("slow")), 6000)),
        ]);
        if (p.text) text = p.text.slice(0, 1600);
      } catch {
        /* keep the snippet */
      }
      return { n: i + 1, url: h.url, title: h.title, text };
    }),
  );
  return pages.filter((p) => p.text);
}

export function sourcesBlock(found: Found[]) {
  if (!found.length) return "";
  const today = new Date().toISOString().slice(0, 10);
  return (
    `Live web results gathered by Helix on ${today}. Cite them inline as [[n]](url) and do not invent other sources. Where they disagree with what you remember, trust them and say so:\n\n` +
    found.map((f) => `[${f.n}] ${f.title}\n${f.url}\n${f.text}`).join("\n\n---\n\n")
  );
}

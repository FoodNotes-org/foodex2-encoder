/**
 * Web search for label lookups, behind one small interface.
 *
 * The operator supplies the provider and its key; nothing here defaults to
 * a shared key. A search API is not crawled, so robots.txt does not apply,
 * but calls keep a timeout, wait as Retry-After asks on 429 and retry once
 * on network or server errors.
 */

import { type Clock, Deadline, realClock } from "./net.js";
import { Slots } from "./slots.js";

export interface SearchRequest {
  query: string;
  /** ISO 3166-1 alpha-2 code of the country whose pages to prefer. */
  country: string;
  /** ISO 639-1 code of the language whose pages to prefer. */
  language: string;
}

export type SearchResult = { ok: true; urls: string[] } | { ok: false; reason: string };

export interface SearchProvider {
  readonly name: string;
  search(request: SearchRequest, deadline: Deadline): Promise<SearchResult>;
}

export interface MojeekOptions {
  apiKey: string;
  /** Results per search (Mojeek's `t`). */
  results?: number;
  endpoint?: string;
  requestTimeoutMs?: number;
  /** Wait after 429/5xx or a speed-limit reply when the reply gives no Retry-After. */
  defaultBackoffMs?: number;
  /** Searches in flight at once, across all lookups using this provider. */
  maxConcurrent?: number;
  fetch?: typeof fetch;
  clock?: Clock;
}

type JsonResult = { ok: true; body: unknown } | { ok: false; reason: string };

function retryAfterMs(res: Response, now: number): number | null {
  const value = res.headers.get("retry-after")?.trim();
  if (!value) return null;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

/**
 * GET a JSON API with one retry. Failure reasons never include the URL,
 * which may carry the API key.
 */
async function getJson(
  url: string,
  deadline: Deadline,
  fetchImpl: typeof fetch,
  clock: Clock,
  timeoutMs: number,
  backoffMs: number,
): Promise<JsonResult> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (deadline.passed()) return { ok: false, reason: "out of time" };
    let res: Response;
    try {
      res = await fetchImpl(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(Math.max(1, Math.min(timeoutMs, deadline.remaining()))),
      });
    } catch (error) {
      if (attempt === 1) continue;
      return { ok: false, reason: `network: ${(error as Error).name}` };
    }
    if (res.status === 429 || res.status >= 500) {
      res.body?.cancel().catch(() => {});
      const wait = retryAfterMs(res, clock.now()) ?? backoffMs;
      if (attempt === 1 && wait < deadline.remaining()) {
        await clock.sleep(wait);
        continue;
      }
      return { ok: false, reason: `HTTP ${res.status}` };
    }
    const text = await res.text();
    if (!res.ok) return { ok: false, reason: `HTTP ${res.status}` };
    try {
      return { ok: true, body: JSON.parse(text) };
    } catch {
      return { ok: false, reason: "reply is not JSON" };
    }
  }
  return { ok: false, reason: "gave up" };
}

interface MojeekReply {
  response?: { status?: string; results?: { url?: string }[] };
}

/** Mojeek reports its rate limit in a 200 reply: `{"response":{"status":"ERROR: Access Denied: speed limit reached"}}`. */
const MOJEEK_SPEED_LIMIT = /speed limit/i;

/** Mojeek's search API, with country and language boosts. */
export function mojeekSearch(options: MojeekOptions): SearchProvider {
  const endpoint = options.endpoint ?? "https://api.mojeek.com/search";
  const fetchImpl = options.fetch ?? fetch;
  const clock = options.clock ?? realClock;
  const timeoutMs = options.requestTimeoutMs ?? 10000;
  const backoffMs = options.defaultBackoffMs ?? 2000;
  const gate = new Slots(options.maxConcurrent ?? 2);

  async function once(url: string, deadline: Deadline): Promise<SearchResult | "speed limit"> {
    const got = await gate.run(() => getJson(url, deadline, fetchImpl, clock, timeoutMs, backoffMs));
    if (!got.ok) return got;
    const response = (got.body as MojeekReply).response;
    if (response?.status !== undefined && response.status !== "OK") {
      if (MOJEEK_SPEED_LIMIT.test(response.status)) return "speed limit";
      return { ok: false, reason: `Mojeek: ${response.status}` };
    }
    const urls = (response?.results ?? []).flatMap((r) => (typeof r.url === "string" ? [r.url] : []));
    return { ok: true, urls };
  }

  return {
    name: "Mojeek",
    async search(request, deadline) {
      const params = new URLSearchParams({
        api_key: options.apiKey,
        q: request.query,
        fmt: "json",
        t: String(options.results ?? 10),
        rb: request.country.toUpperCase(),
        rbb: "10",
        lb: request.language.toUpperCase(),
        lbb: "100",
      });
      const url = `${endpoint}?${params}`;
      const first = await once(url, deadline);
      if (first !== "speed limit") return first;
      if (backoffMs >= deadline.remaining()) return { ok: false, reason: "Mojeek: speed limit reached" };
      await clock.sleep(backoffMs);
      const second = await once(url, deadline);
      return second === "speed limit" ? { ok: false, reason: "Mojeek: speed limit reached" } : second;
    },
  };
}

/**
 * Polite fetching for label lookups.
 *
 * Every page request:
 * - follows robots.txt (RFC 9309) for our product token, else `*`, on every
 *   redirect hop; 401/403 on robots.txt counts as a refusal, other 4xx as no
 *   rules, 5xx or no answer as a refusal;
 * - keeps one pace per site, shared by all callers: at least `minGapMs`
 *   apart, or the site's Crawl-delay when longer;
 * - waits as Retry-After asks on 429/503 and pauses that site;
 * - retries once on timeouts, network errors and other 5xx;
 * - asks for Markdown first and treats `Content-Signal: ai-input=no` as a
 *   refusal;
 * - reads only text (HTML, Markdown, XML, plain text), never PDFs or images;
 * - is signed with Web Bot Auth when a signer is given;
 * - stops at a deadline.
 */

import type { Signer } from "./sign.js";

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms))),
};

export class Deadline {
  readonly end: number;
  constructor(ms: number, private readonly clock: Clock = realClock) {
    this.end = clock.now() + ms;
  }
  remaining(): number {
    return Math.max(0, this.end - this.clock.now());
  }
  passed(): boolean {
    return this.remaining() === 0;
  }
}

export interface FetcherOptions {
  /** Full User-Agent, e.g. "FoodnotesLabelBot/1.0 (+https://example.org/bot/)". */
  userAgent: string;
  minGapMs?: number;
  requestTimeoutMs?: number;
  /** Pause after 429/503 without Retry-After. */
  defaultBackoffMs?: number;
  robotsTtlMs?: number;
  /** Web Bot Auth headers for each request (`sign.ts`); none when unset. */
  sign?: Signer;
  fetch?: typeof fetch;
  clock?: Clock;
}

export type PageResult =
  | { ok: true; url: string; body: string; markdown: boolean }
  | { ok: false; reason: string };

export const PAGE_ACCEPT = "text/markdown, text/html;q=0.9";
const MAX_HOPS = 5;

interface Rule { allow: boolean; pattern: string }
interface Group { agents: string[]; rules: Rule[]; crawlDelay?: number }
export interface Robots { groups: Group[]; sitemaps: string[] }

type RobotsResult = { robots: Robots } | { refused: string };
type Fetched = { ok: true; res: Response } | { ok: false; reason: string };

interface HostState { next: number; gap: number; blockedUntil: number; queue: Promise<void> }

/** The product token of a User-Agent: the name before the first "/", lower case. */
export function productToken(userAgent: string): string {
  return userAgent.split(/[/\s]/)[0]!.toLowerCase();
}

export function parseRobots(txt: string): Robots {
  const robots: Robots = { groups: [], sitemaps: [] };
  let current: Group | null = null;
  let lastWasAgent = false;
  for (const raw of txt.split(/\r?\n/)) {
    const m = raw.replace(/#.*/, "").trim().match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (key === "sitemap") {
      robots.sitemaps.push(value);
      continue;
    }
    if (key === "user-agent") {
      if (!lastWasAgent || current === null) robots.groups.push((current = { agents: [], rules: [] }));
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (current === null) continue;
    if ((key === "allow" || key === "disallow") && value !== "") {
      current.rules.push({ allow: key === "allow", pattern: value });
    }
    if (key === "crawl-delay" && value !== "" && Number.isFinite(Number(value))) {
      current.crawlDelay = Number(value);
    }
  }
  return robots;
}

/** The groups for `token`; the `*` groups when none names it. */
function groupsFor(robots: Robots, token: string): Group[] {
  const mine = robots.groups.filter((g) => g.agents.includes(token));
  return mine.length > 0 ? mine : robots.groups.filter((g) => g.agents.includes("*"));
}

function ruleRegex(pattern: string): RegExp {
  const anchored = pattern.endsWith("$");
  const body = (anchored ? pattern.slice(0, -1) : pattern)
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${body}${anchored ? "$" : ""}`);
}

/** RFC 9309: the longest matching rule wins; allow wins a tie; no match allows. */
export function robotsAllows(robots: Robots, token: string, path: string): boolean {
  if (path === "/robots.txt") return true;
  let best: { allow: boolean; length: number } | null = null;
  for (const rule of groupsFor(robots, token).flatMap((g) => g.rules)) {
    if (!ruleRegex(rule.pattern).test(path)) continue;
    const length = rule.pattern.length;
    if (best === null || length > best.length || (length === best.length && rule.allow)) {
      best = { allow: rule.allow, length };
    }
  }
  return best === null ? true : best.allow;
}

export function crawlDelaySeconds(robots: Robots, token: string): number {
  return Math.max(0, ...groupsFor(robots, token).map((g) => g.crawlDelay ?? 0));
}

/** True when a Content-Signal header says the content may not be used as AI input. */
export function refusesAiInput(header: string | null): boolean {
  if (header === null) return false;
  return header
    .split(",")
    .map((part) => part.trim().toLowerCase().split("="))
    .some(([key, value]) => key?.trim() === "ai-input" && value?.trim() === "no");
}

/** HTML, Markdown, XML (sitemaps) and plain text; a reply without a type gets the benefit of the doubt. */
export function isTextType(type: string): boolean {
  return type === "" || type.startsWith("text/") || /^application\/([a-z.+-]+\+)?xml$/.test(type);
}

function retryAfterMs(res: Response, now: number): number | null {
  const value = res.headers.get("retry-after")?.trim();
  if (!value) return null;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

/** Drop a body we won't read, without waiting for it. */
function discard(res: Response): void {
  res.body?.cancel().catch(() => {});
}

function redirectTarget(res: Response, url: string): string | null {
  if (res.status < 300 || res.status >= 400) return null;
  const location = res.headers.get("location");
  return location ? new URL(location, url).href : null;
}

export class PoliteFetcher {
  readonly userAgent: string;
  readonly token: string;
  private readonly minGapMs: number;
  private readonly requestTimeoutMs: number;
  private readonly defaultBackoffMs: number;
  private readonly robotsTtlMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sign: Signer | null;
  readonly clock: Clock;
  private readonly hosts = new Map<string, HostState>();
  private readonly robotsCache = new Map<string, { at: number; result: Promise<RobotsResult> }>();

  constructor(options: FetcherOptions) {
    this.userAgent = options.userAgent;
    this.token = productToken(options.userAgent);
    this.minGapMs = options.minGapMs ?? 5000;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15000;
    this.defaultBackoffMs = options.defaultBackoffMs ?? 30000;
    this.robotsTtlMs = options.robotsTtlMs ?? 24 * 3600 * 1000;
    // Called as a method, Workers' global fetch throws "Illegal invocation".
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.clock = options.clock ?? realClock;
    this.sign = options.sign ?? null;
  }

  deadline(ms: number): Deadline {
    return new Deadline(ms, this.clock);
  }

  private host(host: string): HostState {
    let state = this.hosts.get(host);
    if (state === undefined) {
      state = { next: 0, gap: this.minGapMs, blockedUntil: 0, queue: Promise.resolve() };
      this.hosts.set(host, state);
    }
    return state;
  }

  /**
   * Wait for this site's turn: after the previous request to it has gone
   * out, the gap measured from that moment. Null when it is our turn; the
   * reason when the turn would come after the deadline.
   */
  private async turn(state: HostState, deadline: Deadline): Promise<string | null> {
    const previous = state.queue;
    let release!: () => void;
    state.queue = new Promise<void>((resolve) => (release = resolve));
    await previous;
    try {
      const now = this.clock.now();
      const slot = Math.max(now, state.next, state.blockedUntil);
      if (slot >= deadline.end) return state.blockedUntil > now ? "site asked us to wait" : "out of time";
      await this.clock.sleep(slot - now);
      state.next = this.clock.now() + state.gap;
      return null;
    } finally {
      release();
    }
  }

  /** One request through the site's pace; retries once on 429/503, other 5xx and network errors. */
  private async gated(url: string, deadline: Deadline, accept: string): Promise<Fetched> {
    const state = this.host(new URL(url).host);
    for (let attempt = 1; attempt <= 2; attempt++) {
      const refused = await this.turn(state, deadline);
      if (refused !== null) return { ok: false, reason: refused };
      let signed: Record<string, string> = {};
      try {
        if (this.sign) signed = await this.sign(url);
      } catch (error) {
        return { ok: false, reason: `signing: ${(error as Error).message}` };
      }
      let res: Response;
      try {
        res = await this.fetchImpl(url, {
          headers: { "User-Agent": this.userAgent, Accept: accept, ...signed },
          redirect: "manual",
          signal: AbortSignal.timeout(Math.max(1, Math.min(this.requestTimeoutMs, deadline.remaining()))),
        });
      } catch (error) {
        if (attempt === 1 && deadline.remaining() > 0) continue;
        const { name, message } = error as Error;
        return { ok: false, reason: `network: ${name}${message ? ` (${message.slice(0, 80)})` : ""}` };
      }
      if (res.status === 429 || res.status === 503) {
        discard(res);
        const at = this.clock.now();
        state.blockedUntil = at + (retryAfterMs(res, at) ?? this.defaultBackoffMs);
        if (attempt === 1 && state.blockedUntil < deadline.end) continue;
        return { ok: false, reason: `HTTP ${res.status}: asked to slow down` };
      }
      if (res.status >= 500) {
        discard(res);
        if (attempt === 1 && deadline.remaining() > 0) continue;
        return { ok: false, reason: `HTTP ${res.status}` };
      }
      return { ok: true, res };
    }
    return { ok: false, reason: "gave up" };
  }

  private async loadRobots(origin: string, deadline: Deadline): Promise<RobotsResult> {
    let url = `${origin}/robots.txt`;
    for (let hop = 0; hop < MAX_HOPS; hop++) {
      const got = await this.gated(url, deadline, "text/plain");
      if (!got.ok) return { refused: `robots.txt: ${got.reason}` };
      const { res } = got;
      const next = redirectTarget(res, url);
      if (next !== null) {
        discard(res);
        url = next;
        continue;
      }
      if (res.status === 401 || res.status === 403) {
        discard(res);
        return { refused: `robots.txt refused (HTTP ${res.status})` };
      }
      if (res.status >= 400) {
        discard(res);
        return { robots: parseRobots("") };
      }
      const robots = parseRobots(await res.text());
      this.host(new URL(origin).host).gap = Math.max(this.minGapMs, crawlDelaySeconds(robots, this.token) * 1000);
      return { robots };
    }
    return { refused: "robots.txt: too many redirects" };
  }

  /** robots.txt for an origin, shared by concurrent callers and kept `robotsTtlMs`. */
  async robots(origin: string, deadline: Deadline): Promise<RobotsResult> {
    const cached = this.robotsCache.get(origin);
    if (cached !== undefined && this.clock.now() - cached.at < this.robotsTtlMs) return cached.result;
    const result = this.loadRobots(origin, deadline);
    this.robotsCache.set(origin, { at: this.clock.now(), result });
    const settled = await result;
    if ("refused" in settled && /out of time|asked us to wait/.test(settled.refused)) {
      this.robotsCache.delete(origin);
    }
    return settled;
  }

  /** Fetch a page politely; robots.txt is checked again on every redirect hop. */
  async get(url: string, deadline: Deadline, accept = PAGE_ACCEPT): Promise<PageResult> {
    for (let hop = 0; hop < MAX_HOPS; hop++) {
      const target = new URL(url);
      const robots = await this.robots(target.origin, deadline);
      if ("refused" in robots) return { ok: false, reason: robots.refused };
      if (!robotsAllows(robots.robots, this.token, target.pathname + target.search)) {
        return { ok: false, reason: "disallowed by robots.txt" };
      }
      const got = await this.gated(url, deadline, accept);
      if (!got.ok) return got;
      const { res } = got;
      const next = redirectTarget(res, url);
      if (next !== null) {
        discard(res);
        url = next;
        continue;
      }
      if (!res.ok) {
        discard(res);
        return { ok: false, reason: `HTTP ${res.status}` };
      }
      if (refusesAiInput(res.headers.get("content-signal"))) {
        discard(res);
        return { ok: false, reason: "Content-Signal: ai-input=no" };
      }
      const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      if (!isTextType(type)) {
        discard(res);
        return { ok: false, reason: `not text: ${type}` };
      }
      return {
        ok: true,
        url,
        body: await res.text(),
        markdown: /markdown/i.test(res.headers.get("content-type") ?? ""),
      };
    }
    return { ok: false, reason: "too many redirects" };
  }
}

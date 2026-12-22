/**
 * Polite fetching for label lookups, against fake sites (no network).
 * Run: npm test
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type Clock,
  PoliteFetcher,
  crawlDelaySeconds,
  parseRobots,
  productToken,
  realClock,
  isTextType,
  refusesAiInput,
  robotsAllows,
} from "../src/label/net.js";

const UA = "TestLabelBot/1.0 (+https://example.org/bot/)";
const TOKEN = "testlabelbot";

type Reply = Response | Error | (() => Response | Error);

/** A fake web: one reply (or a queue of replies) per URL; unknown URLs are 404. */
function fakeWeb(routes: Record<string, Reply | Reply[]>, clock: Clock) {
  const calls: { url: string; at: number; headers: Record<string, string> }[] = [];
  const queues = new Map(Object.entries(routes).map(([url, r]) => [url, Array.isArray(r) ? [...r] : [r]]));
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, at: clock.now(), headers: (init?.headers ?? {}) as Record<string, string> });
    const queue = queues.get(url);
    if (queue === undefined || queue.length === 0) return new Response("not found", { status: 404 });
    const next = queue.length > 1 ? queue.shift()! : queue[0]!;
    const reply = typeof next === "function" ? next() : next;
    if (reply instanceof Error) throw reply;
    return new Response(await reply.clone().text(), { status: reply.status, headers: reply.headers });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function fakeClock(): Clock & { t: number } {
  const clock = {
    t: 1_000_000,
    now: () => clock.t,
    sleep: async (ms: number) => {
      clock.t += Math.max(0, ms);
    },
  };
  return clock;
}

const ok = (body: string, headers: Record<string, string> = {}) => new Response(body, { status: 200, headers });
const status = (code: number, headers: Record<string, string> = {}) => new Response("", { status: code, headers });

describe("robots.txt rules", () => {
  const robots = parseRobots(`
User-agent: *
Disallow: /private/
Allow: /private/open
Disallow: /*.pdf$
Crawl-delay: 2

User-agent: OtherBot
User-agent: TestLabelBot
Disallow: /shop/
Crawl-delay: 12

Sitemap: https://brand.example/sitemap.xml
`);

  it("uses the group that names our product token, case-insensitively", () => {
    assert.equal(robotsAllows(robots, TOKEN, "/shop/item"), false);
    assert.equal(robotsAllows(robots, TOKEN, "/private/x"), true);
    assert.equal(crawlDelaySeconds(robots, TOKEN), 12);
  });

  it("falls back to the * group", () => {
    assert.equal(robotsAllows(robots, "anotherbot", "/private/x"), false);
    assert.equal(robotsAllows(robots, "anotherbot", "/private/open/page"), true);
    assert.equal(robotsAllows(robots, "anotherbot", "/doc.pdf"), false);
    assert.equal(robotsAllows(robots, "anotherbot", "/doc.pdf?x=1"), true);
    assert.equal(crawlDelaySeconds(robots, "anotherbot"), 2);
  });

  it("lets allow win a tie and treats an empty Disallow as no rule", () => {
    const tie = parseRobots("User-agent: *\nDisallow: /a\nAllow: /a\n");
    assert.equal(robotsAllows(tie, TOKEN, "/a"), true);
    const empty = parseRobots("User-agent: *\nDisallow:\n");
    assert.equal(robotsAllows(empty, TOKEN, "/anything"), true);
  });

  it("collects sitemaps", () => {
    assert.deepEqual(robots.sitemaps, ["https://brand.example/sitemap.xml"]);
  });

  it("takes the product token from the User-Agent", () => {
    assert.equal(productToken(UA), TOKEN);
  });
});

describe("Content-Signal", () => {
  it("refuses only ai-input=no", () => {
    assert.equal(refusesAiInput("ai-train=no, search=yes, ai-input=no"), true);
    assert.equal(refusesAiInput("ai-train=no, search=yes, ai-input=yes"), false);
    assert.equal(refusesAiInput("ai-train=no"), false);
    assert.equal(refusesAiInput(null), false);
  });
});

describe("PoliteFetcher", () => {
  it("sends our User-Agent, asks for Markdown first and reports Markdown replies", async () => {
    const clock = fakeClock();
    const web = fakeWeb({
      "https://shop.example/robots.txt": ok("User-agent: *\nDisallow:\n"),
      "https://shop.example/p/1": ok("# Product\nIngredients: oats", { "content-type": "text/markdown; charset=utf-8" }),
    }, clock);
    const fetcher = new PoliteFetcher({ userAgent: UA, fetch: web.fetchImpl, clock });
    const page = await fetcher.get("https://shop.example/p/1", fetcher.deadline(60000));
    assert.equal(page.ok, true);
    assert.equal(page.ok && page.markdown, true);
    const call = web.calls.find((c) => c.url.endsWith("/p/1"))!;
    assert.equal(call.headers["User-Agent"], UA);
    assert.match(call.headers.Accept!, /^text\/markdown/);
  });

  it("refuses a site whose robots.txt answers 401 or 403, or fails", async () => {
    for (const reply of [status(401), status(403), status(500), new TypeError("fetch failed")]) {
      const clock = fakeClock();
      const web = fakeWeb({ "https://brand.example/robots.txt": reply, "https://brand.example/p": ok("x") }, clock);
      const fetcher = new PoliteFetcher({ userAgent: UA, fetch: web.fetchImpl, clock });
      const page = await fetcher.get("https://brand.example/p", fetcher.deadline(60000));
      assert.equal(page.ok, false);
      assert.match(!page.ok ? page.reason : "", /^robots\.txt/);
      assert.equal(web.calls.some((c) => c.url === "https://brand.example/p"), false);
    }
  });

  it("treats a missing robots.txt (404) as no rules", async () => {
    const clock = fakeClock();
    const web = fakeWeb({ "https://shop.example/p": ok("ingredients") }, clock);
    const fetcher = new PoliteFetcher({ userAgent: UA, fetch: web.fetchImpl, clock });
    const page = await fetcher.get("https://shop.example/p", fetcher.deadline(60000));
    assert.equal(page.ok, true);
  });

  it("does not fetch a disallowed page", async () => {
    const clock = fakeClock();
    const web = fakeWeb({
      "https://shop.example/robots.txt": ok("User-agent: testlabelbot\nDisallow: /p\n"),
      "https://shop.example/p": ok("x"),
    }, clock);
    const fetcher = new PoliteFetcher({ userAgent: UA, fetch: web.fetchImpl, clock });
    const page = await fetcher.get("https://shop.example/p", fetcher.deadline(60000));
    assert.deepEqual(page, { ok: false, reason: "disallowed by robots.txt" });
    assert.equal(web.calls.length, 1);
  });

  it("checks robots.txt of the site a redirect leads to", async () => {
    const clock = fakeClock();
    const web = fakeWeb({
      "https://brand.example/robots.txt": ok(""),
      "https://brand.example/p": status(301, { location: "https://other.example/p" }),
      "https://other.example/robots.txt": status(401),
      "https://other.example/p": ok("x"),
    }, clock);
    const fetcher = new PoliteFetcher({ userAgent: UA, fetch: web.fetchImpl, clock });
    const page = await fetcher.get("https://brand.example/p", fetcher.deadline(60000));
    assert.equal(page.ok, false);
    assert.equal(web.calls.some((c) => c.url === "https://other.example/p"), false);
  });

  it("follows robots.txt redirects", async () => {
    const clock = fakeClock();
    const web = fakeWeb({
      "https://brand.example/robots.txt": status(301, { location: "https://cdn.example/brand/robots.txt" }),
      "https://cdn.example/brand/robots.txt": ok("User-agent: *\nDisallow: /p\n"),
      "https://brand.example/p": ok("x"),
    }, clock);
    const fetcher = new PoliteFetcher({ userAgent: UA, fetch: web.fetchImpl, clock });
    const page = await fetcher.get("https://brand.example/p", fetcher.deadline(60000));
    assert.deepEqual(page, { ok: false, reason: "disallowed by robots.txt" });
  });

  it("treats Content-Signal ai-input=no as a refusal", async () => {
    const clock = fakeClock();
    const web = fakeWeb({ "https://shop.example/p": ok("x", { "content-signal": "search=yes, ai-input=no" }) }, clock);
    const fetcher = new PoliteFetcher({ userAgent: UA, fetch: web.fetchImpl, clock });
    const page = await fetcher.get("https://shop.example/p", fetcher.deadline(60000));
    assert.deepEqual(page, { ok: false, reason: "Content-Signal: ai-input=no" });
  });

  it("refuses replies that are not text, such as PDFs", async () => {
    const clock = fakeClock();
    const web = fakeWeb({ "https://brand.example/spec.pdf": ok("%PDF-1.7", { "content-type": "application/pdf" }) }, clock);
    const fetcher = new PoliteFetcher({ userAgent: UA, fetch: web.fetchImpl, clock });
    const page = await fetcher.get("https://brand.example/spec.pdf", fetcher.deadline(60000));
    assert.deepEqual(page, { ok: false, reason: "not text: application/pdf" });
    assert.equal(isTextType("text/html"), true);
    assert.equal(isTextType("application/xhtml+xml"), true);
    assert.equal(isTextType("application/xml"), true);
    assert.equal(isTextType("image/jpeg"), false);
  });

  it("keeps at least the minimum gap between requests to one site, and the crawl-delay when longer", async () => {
    const clock = fakeClock();
    const web = fakeWeb({
      "https://slow.example/robots.txt": ok("User-agent: *\nCrawl-delay: 12\n"),
      "https://slow.example/a": ok("a"),
      "https://slow.example/b": ok("b"),
      "https://fast.example/a": ok("a"),
      "https://fast.example/b": ok("b"),
    }, clock);
    const fetcher = new PoliteFetcher({ userAgent: UA, fetch: web.fetchImpl, clock, minGapMs: 5000 });
    const deadline = fetcher.deadline(120000);
    for (const url of ["https://fast.example/a", "https://fast.example/b", "https://slow.example/a", "https://slow.example/b"]) {
      assert.equal((await fetcher.get(url, deadline)).ok, true);
    }
    const at = (url: string) => web.calls.find((c) => c.url === url)!.at;
    assert.ok(at("https://fast.example/b") - at("https://fast.example/a") >= 5000);
    assert.ok(at("https://fast.example/a") - at("https://fast.example/robots.txt") >= 5000);
    assert.ok(at("https://slow.example/b") - at("https://slow.example/a") >= 12000);
  });

  it("shares one pace per site between parallel callers, and one robots.txt fetch", async () => {
    const web = fakeWeb({
      "https://shop.example/robots.txt": ok(""),
      "https://shop.example/a": ok("a"),
      "https://shop.example/b": ok("b"),
      "https://shop.example/c": ok("c"),
    }, realClock);
    const fetcher = new PoliteFetcher({ userAgent: UA, fetch: web.fetchImpl, minGapMs: 40 });
    const deadline = fetcher.deadline(5000);
    await Promise.all(["a", "b", "c"].map((p) => fetcher.get(`https://shop.example/${p}`, deadline)));
    assert.equal(web.calls.filter((c) => c.url.endsWith("/robots.txt")).length, 1);
    const times = web.calls.map((c) => c.at).sort((x, y) => x - y);
    for (let i = 1; i < times.length; i++) assert.ok(times[i]! - times[i - 1]! >= 35, `gap ${times[i]! - times[i - 1]!} ms`);
  });

  it("waits as Retry-After asks on 429, then retries once", async () => {
    const clock = fakeClock();
    const web = fakeWeb({
      "https://shop.example/p": [status(429, { "retry-after": "20" }), ok("x")],
    }, clock);
    const fetcher = new PoliteFetcher({ userAgent: UA, fetch: web.fetchImpl, clock });
    const page = await fetcher.get("https://shop.example/p", fetcher.deadline(60000));
    assert.equal(page.ok, true);
    const tries = web.calls.filter((c) => c.url === "https://shop.example/p");
    assert.equal(tries.length, 2);
    assert.ok(tries[1]!.at - tries[0]!.at >= 20000);
  });

  it("gives up when the site asks to wait past the deadline, and pauses that site", async () => {
    const clock = fakeClock();
    const web = fakeWeb({
      "https://shop.example/p": status(503, { "retry-after": "120" }),
      "https://shop.example/q": ok("x"),
    }, clock);
    const fetcher = new PoliteFetcher({ userAgent: UA, fetch: web.fetchImpl, clock });
    const deadline = fetcher.deadline(60000);
    const page = await fetcher.get("https://shop.example/p", deadline);
    assert.equal(page.ok, false);
    assert.equal(web.calls.filter((c) => c.url === "https://shop.example/p").length, 1);
    const other = await fetcher.get("https://shop.example/q", deadline);
    assert.deepEqual(other, { ok: false, reason: "site asked us to wait" });
  });

  it("retries once on a server error or network error", async () => {
    const clock = fakeClock();
    const web = fakeWeb({
      "https://a.example/p": [status(502), ok("x")],
      "https://b.example/p": [new TypeError("fetch failed"), new TypeError("fetch failed")],
    }, clock);
    const fetcher = new PoliteFetcher({ userAgent: UA, fetch: web.fetchImpl, clock });
    const deadline = fetcher.deadline(120000);
    assert.equal((await fetcher.get("https://a.example/p", deadline)).ok, true);
    const failed = await fetcher.get("https://b.example/p", deadline);
    assert.deepEqual(failed, { ok: false, reason: "network: TypeError (fetch failed)" });
    assert.equal(web.calls.filter((c) => c.url === "https://b.example/p").length, 2);
  });

  it("calls the global fetch unbound, as the Workers runtime requires", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = function (this: unknown, input: string | URL | Request) {
      if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
      const body = String(input).endsWith("/robots.txt") ? "User-agent: *\nDisallow:\n" : "<p>label</p>";
      return Promise.resolve(new Response(body, { headers: { "content-type": "text/html" } }));
    } as typeof fetch;
    try {
      const fetcher = new PoliteFetcher({ userAgent: UA, minGapMs: 0 });
      assert.equal((await fetcher.get("https://a.example/p", fetcher.deadline(10000))).ok, true);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("stops at the deadline instead of waiting for the site's turn", async () => {
    const clock = fakeClock();
    const web = fakeWeb({ "https://shop.example/a": ok("a"), "https://shop.example/b": ok("b") }, clock);
    const fetcher = new PoliteFetcher({ userAgent: UA, fetch: web.fetchImpl, clock, minGapMs: 5000 });
    const deadline = fetcher.deadline(7000);
    assert.equal((await fetcher.get("https://shop.example/a", deadline)).ok, true);
    assert.deepEqual(await fetcher.get("https://shop.example/b", deadline), { ok: false, reason: "out of time" });
  });

  it("reads robots.txt again after its time to live", async () => {
    const clock = fakeClock();
    const web = fakeWeb({ "https://shop.example/robots.txt": ok(""), "https://shop.example/p": ok("x") }, clock);
    const fetcher = new PoliteFetcher({ userAgent: UA, fetch: web.fetchImpl, clock, robotsTtlMs: 3600_000 });
    await fetcher.get("https://shop.example/p", fetcher.deadline(60000));
    await fetcher.get("https://shop.example/p", fetcher.deadline(60000));
    assert.equal(web.calls.filter((c) => c.url.endsWith("/robots.txt")).length, 1);
    clock.t += 3600_000;
    await fetcher.get("https://shop.example/p", fetcher.deadline(60000));
    assert.equal(web.calls.filter((c) => c.url.endsWith("/robots.txt")).length, 2);
  });
});

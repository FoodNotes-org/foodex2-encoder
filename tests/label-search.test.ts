/**
 * Search provider for label lookups, against a fake Mojeek (no network).
 * Run: npm test
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type Clock, Deadline } from "../src/label/net.js";
import { mojeekSearch } from "../src/label/search.js";

const KEY = "secret-test-key";
const request = { query: "Marmite yeast extract", country: "nl", language: "nl" };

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

/** Replies in order, the last one repeating; records each request. */
function fakeApi(replies: (Response | Error)[], clock: Clock) {
  const calls: { url: URL; at: number }[] = [];
  const queue = [...replies];
  const fetchImpl = (async (input: string | URL | Request) => {
    calls.push({ url: new URL(String(input)), at: clock.now() });
    const next = queue.length > 1 ? queue.shift()! : queue[0]!;
    if (next instanceof Error) throw next;
    return new Response(await next.clone().text(), { status: next.status, headers: next.headers });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const status = (code: number, headers: Record<string, string> = {}) => new Response("", { status: code, headers });
const results = (...urls: string[]) => json({ response: { status: "OK", results: urls.map((url) => ({ url, title: "t" })) } });

describe("mojeekSearch", () => {
  it("sends the query with the key, country and language boosts, and returns the result URLs in order", async () => {
    const clock = fakeClock();
    const api = fakeApi([results("https://www.ah.nl/p/1", "https://marmite.co.uk/")], clock);
    const search = mojeekSearch({ apiKey: KEY, fetch: api.fetchImpl, clock });
    const got = await search.search(request, new Deadline(60000, clock));
    assert.deepEqual(got, { ok: true, urls: ["https://www.ah.nl/p/1", "https://marmite.co.uk/"] });
    const params = api.calls[0]!.url.searchParams;
    assert.equal(api.calls[0]!.url.origin + api.calls[0]!.url.pathname, "https://api.mojeek.com/search");
    assert.equal(params.get("api_key"), KEY);
    assert.equal(params.get("q"), request.query);
    assert.equal(params.get("fmt"), "json");
    assert.equal(params.get("rb"), "NL");
    assert.equal(params.get("lb"), "NL");
  });

  it("treats an OK reply without results as an empty search", async () => {
    const clock = fakeClock();
    const api = fakeApi([json({ response: { status: "OK" } })], clock);
    const got = await mojeekSearch({ apiKey: KEY, fetch: api.fetchImpl, clock }).search(request, new Deadline(60000, clock));
    assert.deepEqual(got, { ok: true, urls: [] });
  });

  it("reports an error status from Mojeek", async () => {
    const clock = fakeClock();
    const api = fakeApi([json({ response: { status: "ERROR: invalid api key" } })], clock);
    const got = await mojeekSearch({ apiKey: KEY, fetch: api.fetchImpl, clock }).search(request, new Deadline(60000, clock));
    assert.deepEqual(got, { ok: false, reason: "Mojeek: ERROR: invalid api key" });
  });

  it("waits as Retry-After asks on 429, then retries once", async () => {
    const clock = fakeClock();
    const api = fakeApi([status(429, { "retry-after": "3" }), results("https://a.example/")], clock);
    const got = await mojeekSearch({ apiKey: KEY, fetch: api.fetchImpl, clock }).search(request, new Deadline(60000, clock));
    assert.deepEqual(got, { ok: true, urls: ["https://a.example/"] });
    assert.ok(api.calls[1]!.at - api.calls[0]!.at >= 3000);
  });

  it("gives up without waiting when Retry-After runs past the deadline", async () => {
    const clock = fakeClock();
    const api = fakeApi([status(429, { "retry-after": "120" }), results("https://a.example/")], clock);
    const got = await mojeekSearch({ apiKey: KEY, fetch: api.fetchImpl, clock }).search(request, new Deadline(60000, clock));
    assert.deepEqual(got, { ok: false, reason: "HTTP 429" });
    assert.equal(api.calls.length, 1);
  });

  it("retries once on a network error, and never puts the key in the reason", async () => {
    const clock = fakeClock();
    const api = fakeApi([new TypeError("fetch failed"), new TypeError("fetch failed")], clock);
    const got = await mojeekSearch({ apiKey: KEY, fetch: api.fetchImpl, clock }).search(request, new Deadline(60000, clock));
    assert.deepEqual(got, { ok: false, reason: "network: TypeError" });
    assert.equal(api.calls.length, 2);
  });

  it("reports a reply that is not JSON or not 200", async () => {
    const clock = fakeClock();
    const html = fakeApi([new Response("<html>", { status: 200 })], clock);
    assert.deepEqual(
      await mojeekSearch({ apiKey: KEY, fetch: html.fetchImpl, clock }).search(request, new Deadline(60000, clock)),
      { ok: false, reason: "reply is not JSON" },
    );
    const denied = fakeApi([status(403)], clock);
    const got = await mojeekSearch({ apiKey: KEY, fetch: denied.fetchImpl, clock }).search(request, new Deadline(60000, clock));
    assert.deepEqual(got, { ok: false, reason: "HTTP 403" });
    assert.ok(!JSON.stringify(got).includes(KEY));
  });

  it("waits and retries once when Mojeek reports its speed limit", async () => {
    const clock = fakeClock();
    const limited = json({ response: { status: "ERROR: Access Denied: speed limit reached" } });
    const api = fakeApi([limited, results("https://a.example/")], clock);
    const got = await mojeekSearch({ apiKey: KEY, fetch: api.fetchImpl, clock }).search(request, new Deadline(60000, clock));
    assert.deepEqual(got, { ok: true, urls: ["https://a.example/"] });
    assert.ok(api.calls[1]!.at - api.calls[0]!.at >= 2000);
    const always = fakeApi([limited], clock);
    const again = await mojeekSearch({ apiKey: KEY, fetch: always.fetchImpl, clock }).search(request, new Deadline(60000, clock));
    assert.deepEqual(again, { ok: false, reason: "Mojeek: speed limit reached" });
    assert.equal(always.calls.length, 2);
  });

  it("keeps at most the given number of searches in flight", async () => {
    let active = 0;
    let most = 0;
    const fetchImpl = (async () => {
      active++;
      most = Math.max(most, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return results("https://a.example/");
    }) as unknown as typeof fetch;
    const search = mojeekSearch({ apiKey: KEY, fetch: fetchImpl, maxConcurrent: 2 });
    await Promise.all(Array.from({ length: 6 }, () => search.search(request, new Deadline(5000))));
    assert.equal(most, 2);
  });

  it("does not search after the deadline", async () => {
    const clock = fakeClock();
    const api = fakeApi([results("https://a.example/")], clock);
    const deadline = new Deadline(1000, clock);
    clock.t += 1000;
    const got = await mojeekSearch({ apiKey: KEY, fetch: api.fetchImpl, clock }).search(request, deadline);
    assert.deepEqual(got, { ok: false, reason: "out of time" });
    assert.equal(api.calls.length, 0);
  });
});

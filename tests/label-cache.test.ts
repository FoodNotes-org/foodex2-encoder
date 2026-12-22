/**
 * Label-lookup cache: key, lifetimes, catalogue version, shared lookups, file store.
 * Run: npm test
 */

import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { cacheKey, DAY_MS, type LabelCache, MemoryLabelCache, withLabelCache } from "../src/label/cache.js";
import { FileLabelCache } from "../src/label/cache-file.js";
import type { LabelLookup, LabelLookupInput } from "../src/label/lookup.js";

const input = { description: "Gistextract Marmite", country: "NL" };

const found = (): LabelLookup => ({
  outcome: "found",
  query: "Marmite",
  language: "nl",
  agents: ["A0EXP"],
  used: [
    {
      url: "https://www.ah.nl/p",
      country: "NL",
      fit: "same country",
      match: "product",
      source: "shop",
      agents: ["A0EXP"],
      text: "Ingrediënten: gistextract, thiamine",
    },
  ],
  note: "label read 2026-12-22 from a shop: https://www.ah.nl/p",
  searches: [{ query: "Marmite", results: 10 }],
  pages: [{ url: "https://www.ah.nl/p", via: "search", fit: "same country", status: "label" }],
  ms: 15000,
});

/** A lookup that counts its calls and answers with `answer()`. */
function counting(answer: () => LabelLookup) {
  const calls: LabelLookupInput[] = [];
  const lookup = async (i: LabelLookupInput) => {
    calls.push(i);
    await new Promise((resolve) => setTimeout(resolve, 5));
    return answer();
  };
  return { lookup, calls };
}

describe("cache key", () => {
  it("keeps the description as given, with only its spaces tidied", () => {
    assert.equal(cacheKey({ description: "  Gistextract   Marmite ", country: "nl" }), "NL\nGistextract Marmite");
    assert.notEqual(cacheKey(input), cacheKey({ description: "gistextract marmite", country: "NL" }));
    assert.notEqual(cacheKey(input), cacheKey({ ...input, country: "BE" }));
  });
});

describe("withLabelCache", () => {
  it("answers a repeat from the cache, keeping the original note", async () => {
    let t = Date.parse("2026-12-22T09:00:00Z");
    const { lookup, calls } = counting(found);
    const cached = withLabelCache(lookup, new MemoryLabelCache(), { catalogueVersion: "17.1", now: () => t });
    const first = await cached(input);
    assert.equal(first.outcome === "found" && first.cached, undefined);
    t += DAY_MS;
    const second = await cached(input);
    assert.equal(calls.length, 1);
    assert.equal(second.outcome, "found");
    if (second.outcome !== "found") return;
    assert.equal(second.cached, "2026-12-22T09:00:00.000Z");
    assert.equal(second.note, "label read 2026-12-22 from a shop: https://www.ah.nl/p");
    assert.deepEqual(second.agents, ["A0EXP"]);
    assert.equal(second.used[0]!.text, "Ingrediënten: gistextract, thiamine");
    assert.deepEqual(second.pages, []);
  });

  it("keeps a found label 90 days and a missing one 7 days", async () => {
    let t = 0;
    const store = new MemoryLabelCache();
    const hit = counting(found);
    const foundCache = withLabelCache(hit.lookup, store, { catalogueVersion: "17.1", now: () => t });
    await foundCache(input);
    t = 89 * DAY_MS;
    await foundCache(input);
    assert.equal(hit.calls.length, 1);
    t = 91 * DAY_MS;
    await foundCache(input);
    assert.equal(hit.calls.length, 2);

    t = 0;
    const miss = counting((): LabelLookup => {
      const base = found() as Exclude<LabelLookup, { outcome: "failed" | "no brand" }>;
      return { ...base, outcome: "not found", agents: [], used: [] };
    });
    const missCache = withLabelCache(miss.lookup, new MemoryLabelCache(), { catalogueVersion: "17.1", now: () => t });
    await missCache(input);
    t = 6 * DAY_MS;
    await missCache(input);
    assert.equal(miss.calls.length, 1);
    t = 8 * DAY_MS;
    await missCache(input);
    assert.equal(miss.calls.length, 2);
  });

  it("keeps 'no brand', never a failed lookup", async () => {
    const noBrand = counting(() => ({ outcome: "no brand", ms: 900 }));
    const a = withLabelCache(noBrand.lookup, new MemoryLabelCache(), { catalogueVersion: "17.1" });
    await a(input);
    assert.equal((await a(input)).outcome, "no brand");
    assert.equal(noBrand.calls.length, 1);

    const failed = counting(() => ({ outcome: "failed", reason: "provider down", ms: 10 }));
    const b = withLabelCache(failed.lookup, new MemoryLabelCache(), { catalogueVersion: "17.1" });
    await b(input);
    await b(input);
    assert.equal(failed.calls.length, 2);
  });

  it("looks up again under another catalogue version", async () => {
    const store = new MemoryLabelCache();
    const { lookup, calls } = counting(found);
    await withLabelCache(lookup, store, { catalogueVersion: "17.1" })(input);
    await withLabelCache(lookup, store, { catalogueVersion: "18.0" })(input);
    assert.equal(calls.length, 2);
  });

  it("shares one lookup between concurrent calls for the same food", async () => {
    const { lookup, calls } = counting(found);
    const cached = withLabelCache(lookup, new MemoryLabelCache(), { catalogueVersion: "17.1" });
    const results = await Promise.all([cached(input), cached(input), cached({ ...input, country: "BE" })]);
    assert.equal(calls.length, 2);
    assert.equal(results[0], results[1]);
  });

  it("still answers when the store fails", async () => {
    const broken: LabelCache = {
      get: async () => {
        throw new Error("read failed");
      },
      put: async () => {
        throw new Error("write failed");
      },
    };
    const { lookup } = counting(found);
    const got = await withLabelCache(lookup, broken, { catalogueVersion: "17.1" })(input);
    assert.equal(got.outcome, "found");
  });
});

describe("FileLabelCache", () => {
  it("stores one JSON file per food with provenance, and reads it back", async () => {
    const dir = await mkdtemp(join(tmpdir(), "label-cache-"));
    try {
      const cache = new FileLabelCache(join(dir, "nested"));
      const key = cacheKey(input);
      assert.equal(await cache.get(key), null);
      const lookup = found();
      const entry = { ...input, catalogueVersion: "17.1", storedAt: 1000, expiresAt: 2000, lookup: lookup as Exclude<LabelLookup, { outcome: "failed" }> };
      await cache.put(key, entry);
      assert.deepEqual(await cache.get(key), entry);
      const files = await readdir(join(dir, "nested"));
      assert.equal(files.length, 1);
      const raw = JSON.parse(await readFile(join(dir, "nested", files[0]!), "utf8"));
      assert.equal(raw._provenance.generated_by, "src/label/cache-file.ts");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

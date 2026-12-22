/**
 * Cache for label lookups, keyed on the description and country as given.
 *
 * Kept: the outcome, query, chosen pages (address, country, kind), agents
 * and note; no page text, and nothing about who asked. Found, or no brand
 * named: 90 days. Not found: 7 days, since a refusing site may let us in
 * later. Failed lookups are not kept. An entry stored under another catalogue version is a miss:
 * its agent codes may have changed.
 *
 * Storage sits behind `LabelCache`; the file store is in `cache-file.ts` so
 * runtimes without a file system can import this module.
 */

import type { LabelLookup, LabelLookupInput } from "./lookup.js";

type Kept = Exclude<LabelLookup, { outcome: "failed" }>;

export interface CacheEntry {
  description: string;
  country: string;
  catalogueVersion: string;
  /** Epoch milliseconds. */
  storedAt: number;
  expiresAt: number;
  lookup: Kept;
}

export interface LabelCache {
  get(key: string): Promise<CacheEntry | null>;
  put(key: string, entry: CacheEntry): Promise<void>;
}

export const DAY_MS = 24 * 3600 * 1000;

export interface CacheTtls {
  foundMs: number;
  notFoundMs: number;
  noBrandMs: number;
}

export const DEFAULT_TTLS: CacheTtls = { foundMs: 90 * DAY_MS, notFoundMs: 7 * DAY_MS, noBrandMs: 90 * DAY_MS };

/** The description with its spaces tidied, and the country code; nothing else is folded. */
export function cacheKey(input: LabelLookupInput): string {
  return `${input.country.trim().toUpperCase()}\n${input.description.trim().replace(/\s+/g, " ")}`;
}

/** What is kept of a lookup: the traces of searches and pages read are dropped. */
function keepable(lookup: LabelLookup): Kept | null {
  if (lookup.outcome === "failed") return null;
  if (lookup.outcome === "no brand") return { outcome: "no brand", ms: lookup.ms };
  const { cached: _cached, searches: _searches, pages: _pages, ...rest } = lookup;
  return { ...rest, searches: [], pages: [] };
}

export class MemoryLabelCache implements LabelCache {
  private readonly entries = new Map<string, CacheEntry>();
  async get(key: string): Promise<CacheEntry | null> {
    return this.entries.get(key) ?? null;
  }
  async put(key: string, entry: CacheEntry): Promise<void> {
    this.entries.set(key, entry);
  }
}

export interface CachedOptions {
  catalogueVersion: string;
  now?: () => number;
  ttls?: CacheTtls;
}

/**
 * Wrap a lookup with the cache. Concurrent calls for the same key share one
 * lookup. Cache errors never fail a lookup: a read error is a miss, a write
 * error is ignored.
 */
export function withLabelCache(
  lookup: (input: LabelLookupInput) => Promise<LabelLookup>,
  cache: LabelCache,
  options: CachedOptions,
): (input: LabelLookupInput) => Promise<LabelLookup> {
  const now = options.now ?? Date.now;
  const ttls = options.ttls ?? DEFAULT_TTLS;
  const inFlight = new Map<string, Promise<LabelLookup>>();

  async function run(key: string, input: LabelLookupInput): Promise<LabelLookup> {
    const entry = await cache.get(key).catch(() => null);
    if (entry !== null && entry.expiresAt > now() && entry.catalogueVersion === options.catalogueVersion) {
      return { ...entry.lookup, cached: new Date(entry.storedAt).toISOString() };
    }
    const fresh = await lookup(input);
    const kept = keepable(fresh);
    if (kept !== null) {
      const ttl = kept.outcome === "found" ? ttls.foundMs : kept.outcome === "not found" ? ttls.notFoundMs : ttls.noBrandMs;
      const storedAt = now();
      await cache
        .put(key, {
          description: input.description,
          country: input.country,
          catalogueVersion: options.catalogueVersion,
          storedAt,
          expiresAt: storedAt + ttl,
          lookup: kept,
        })
        .catch(() => {});
    }
    return fresh;
  }

  return (input) => {
    const key = cacheKey(input);
    const pending = inFlight.get(key);
    if (pending !== undefined) return pending;
    const started = run(key, input).finally(() => inFlight.delete(key));
    inFlight.set(key, started);
    return started;
  };
}

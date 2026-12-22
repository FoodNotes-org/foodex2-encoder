/**
 * Label lookup: find a branded food's ingredient list online and read its
 * fortification agents. Best effort within a time limit; never throws.
 *
 * 1. Ask for the search query; no brand named means no lookup.
 * 2. Search three ways at once: the query, the query with the language's
 *    word for ingredients, and the description with that word.
 * 3. Read result pages whose country may be used (see `page.ts`), the
 *    user's country first and pages whose address names no country last,
 *    a few per site; sites in parallel. Each page:
 *    excerpt around the ingredient list, then product or variant, then the
 *    agents and the kind of site. Reading stops at a product label from the
 *    user's country on the brand's site or a shop.
 * 4. Without such a label and with time left, try the sitemaps of the
 *    brand's sites from the search results.
 * 5. Choose one source and write the free-text note (see `select.ts`).
 */

import type { Catalogue } from "../catalogue.js";
import { resolveCountry } from "../country.js";
import { chatJson } from "../llm.js";
import { type Deadline, PAGE_ACCEPT, type PoliteFetcher } from "./net.js";
import { countryFit, countryFromPage, FITS, type Fit, fitOf, fold, htmlText, ingredientsExcerpt, pageCountry } from "./page.js";
import {
  askAgents,
  askMatch,
  askSearchQuery,
  askSitemap,
  askSource,
  type Chat,
  type SourceKind,
} from "./questions.js";
import type { SearchProvider } from "./search.js";
import { chooseLabel, type LabelPage, labelNote } from "./select.js";
import { Slots } from "./slots.js";

const sharedModelSlots = new Slots(4);

export interface LabelLookupInput {
  description: string;
  /** ISO 3166-1 alpha-2 code of the country where the food is sold. */
  country: string;
}

export interface LabelLookupDeps {
  fetcher: PoliteFetcher;
  search: SearchProvider;
  cat: Catalogue;
  chat?: Chat;
  /** Limits model calls across lookups (default: 4 at once per process). */
  modelSlots?: Slots;
}

export interface LabelLookupOptions {
  timeLimitMs?: number;
  maxPages?: number;
  maxPagesPerSite?: number;
  /** Time that must be left to try sitemaps. */
  sitemapMinMs?: number;
}

export interface PageTrace {
  url: string;
  via: "search" | "sitemap";
  fit: Fit | null;
  status: string;
  /** The country the page itself gives, when its address names none. */
  country?: string | null;
  source?: SourceKind;
  agents?: string[];
  markdown?: boolean;
}

export interface SearchTrace {
  query: string;
  results: number | null;
  reason?: string;
}

export type LabelLookup =
  | { outcome: "no brand"; ms: number; cached?: string }
  | { outcome: "failed"; reason: string; ms: number }
  | {
      outcome: "found" | "not found";
      /** When the result comes from the cache: the time it was stored (ISO 8601). */
      cached?: string;
      query: string;
      language: string;
      agents: string[];
      used: LabelPage[];
      note: string;
      searches: SearchTrace[];
      pages: PageTrace[];
      ms: number;
    };

interface Run {
  input: LabelLookupInput;
  countryName: string;
  ingredientsWord: string;
  deadline: Deadline;
  deps: LabelLookupDeps;
  chat: Chat;
  slots: Slots;
  pages: PageTrace[];
  labels: LabelPage[];
}

interface Item {
  url: string;
  via: PageTrace["via"];
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

async function readPage(item: Item, run: Run): Promise<{ trace: PageTrace; label: LabelPage | null }> {
  let country = pageCountry(item.url);
  const addressed = country !== null;
  let fit = fitOf(country, run.input.country);
  const trace: PageTrace = { url: item.url, via: item.via, fit, status: "" };
  const done = (status: string, label: LabelPage | null = null) => ({ trace: { ...trace, status }, label });
  // Markdown drops the page head, where a silent address's page says its country.
  const got = await run.deps.fetcher.get(item.url, run.deadline, addressed ? PAGE_ACCEPT : "text/html");
  if (!got.ok) return done(got.reason);
  trace.markdown = got.markdown;
  if (!addressed) {
    country = got.markdown ? null : countryFromPage(got.body, got.url);
    fit = fitOf(country, run.input.country);
    trace.country = country;
    trace.fit = fit;
    if (fit === null) return done("country not usable");
  }
  const text = ingredientsExcerpt(got.markdown ? got.body.replace(/\s+/g, " ") : htmlText(got.body), run.ingredientsWord);
  if (text === null) return done("no ingredient list");
  if (run.deadline.passed()) return done("out of time");
  const page = { description: run.input.description, countryName: run.countryName, url: item.url, text };
  try {
    const match = await run.slots.run(() => askMatch(page, run.chat));
    if (match === "no") return done("other product");
    const [agents, source] = await Promise.all([
      run.slots.run(() => askAgents(text, run.deps.cat, run.chat)),
      run.slots.run(() => askSource(page, run.chat)),
    ]);
    trace.agents = agents;
    trace.source = source;
    const label: LabelPage = { url: item.url, country: country!, fit: fit!, match, source, agents, text };
    return done(match === "product" ? "label" : "variant label", label);
  } catch (error) {
    return done(`model failed: ${reasonOf(error)}`);
  }
}

const settled = (run: Run) =>
  run.labels.some((p) => p.match === "product" && p.fit === "same country" && p.source !== "other");

/**
 * Read items in parallel across sites, one site's items in order, until a
 * settled label or the deadline. Items left unread are traced.
 */
async function readAll(items: Item[], run: Run): Promise<void> {
  let closed = false;
  const bySite = new Map<string, Item[]>();
  for (const item of items) {
    const host = new URL(item.url).host;
    bySite.set(host, [...(bySite.get(host) ?? []), item]);
  }
  const pending = new Set(items.map((i) => i.url));
  const workers = [...bySite.values()].map(async (queue) => {
    for (const item of queue) {
      if (closed || settled(run) || run.deadline.passed()) return;
      const { trace, label } = await readPage(item, run);
      if (closed) return;
      pending.delete(item.url);
      run.pages.push(trace);
      if (label !== null) run.labels.push(label);
    }
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeUp = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, run.deadline.remaining());
  });
  await Promise.race([Promise.all(workers), timeUp]);
  clearTimeout(timer);
  closed = true;
  for (const item of items.filter((i) => pending.has(i.url))) {
    run.pages.push({ url: item.url, via: item.via, fit: countryFit(item.url, run.input.country), status: settled(run) ? "not needed" : "out of time" });
  }
}

const MAX_SITEMAP_FILES = 10;
const MAX_SITEMAP_URLS = 400;

/** Addresses from one site's sitemaps that the model takes for pages of the product or its variants. */
async function sitemapItems(origin: string, query: string, run: Run): Promise<Item[]> {
  const { fetcher } = run.deps;
  const robots = await fetcher.robots(origin, run.deadline);
  if ("refused" in robots) return [];
  const host = new URL(origin).host;
  const own = robots.robots.sitemaps.filter((s) => URL.canParse(s, origin) && new URL(s, origin).host === host);
  const queue = own.length > 0 ? own.map((s) => new URL(s, origin).href) : [`${origin}/sitemap.xml`];
  const seen = new Set<string>();
  const urls: string[] = [];
  while (queue.length > 0 && seen.size < MAX_SITEMAP_FILES && !run.deadline.passed()) {
    const sitemap = queue.shift()!;
    if (seen.has(sitemap) || new URL(sitemap).host !== host) continue;
    seen.add(sitemap);
    const got = await fetcher.get(sitemap, run.deadline, "application/xml, text/xml;q=0.9");
    if (!got.ok) continue;
    const locs = [...got.body.matchAll(/<loc>\s*(?:<!\[CDATA\[)?([^<\]]+)/g)].map((m) => m[1]!.trim());
    if (/<sitemapindex/i.test(got.body)) {
      queue.unshift(...locs.sort((a, b) => Number(/product/i.test(b)) - Number(/product/i.test(a))));
    } else urls.push(...locs.filter((u) => URL.canParse(u)));
  }
  const words = [...new Set(fold(query).split(/[^a-z0-9]+/).filter((w) => w.length >= 3))];
  const listed = [...new Set(urls)]
    .filter((url) => countryFit(url, run.input.country) !== null)
    .map((url, i) => ({ url, i, score: words.filter((w) => fold(new URL(url).pathname).includes(w)).length }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, MAX_SITEMAP_URLS)
    .map((x) => x.url);
  if (listed.length === 0 || run.deadline.passed()) return [];
  try {
    const picked = await run.slots.run(() => askSitemap(run.input.description, run.countryName, listed, run.chat));
    return picked.map((url) => ({ url, via: "sitemap" as const }));
  } catch {
    return [];
  }
}

export async function lookupLabel(
  input: LabelLookupInput,
  deps: LabelLookupDeps,
  options: LabelLookupOptions = {},
): Promise<LabelLookup> {
  const timeLimitMs = options.timeLimitMs ?? 60000;
  const maxPages = options.maxPages ?? 12;
  const maxPagesPerSite = options.maxPagesPerSite ?? 3;
  const sitemapMinMs = options.sitemapMinMs ?? 10000;
  const clock = deps.fetcher.clock;
  const started = clock.now();
  const ms = () => clock.now() - started;
  const deadline = deps.fetcher.deadline(timeLimitMs);
  const chat = deps.chat ?? chatJson;
  const slots = deps.modelSlots ?? sharedModelSlots;

  const resolved = resolveCountry(input.country);
  if (!resolved.ok) return { outcome: "failed", reason: resolved.message, ms: ms() };

  let asked;
  try {
    asked = await slots.run(() => askSearchQuery(input.description, resolved.name, chat));
  } catch (error) {
    return { outcome: "failed", reason: `search query: ${reasonOf(error)}`, ms: ms() };
  }
  if (asked === null) return { outcome: "failed", reason: "search query: unusable answer", ms: ms() };
  if (asked.query === null) return { outcome: "no brand", ms: ms() };
  const { query, language, ingredientsWord } = asked;

  const run: Run = {
    input: { ...input, country: resolved.code },
    countryName: resolved.name,
    ingredientsWord,
    deadline,
    deps,
    chat,
    slots,
    pages: [],
    labels: [],
  };

  const queries = [...new Set([query, `${query} ${ingredientsWord}`.trim(), `${input.description} ${ingredientsWord}`.trim()])];
  const found = await Promise.all(
    queries.map((q) => deps.search.search({ query: q, country: resolved.code, language }, deadline)),
  );
  const searches: SearchTrace[] = found.map((r, i) =>
    r.ok ? { query: queries[i]!, results: r.urls.length } : { query: queries[i]!, results: null, reason: r.reason },
  );
  const results = [...new Set(found.flatMap((r) => (r.ok ? r.urls : [])).filter((u) => URL.canParse(u)))];

  const perSite = new Map<string, number>();
  const rank = (c: { fit: Fit | null }) => (c.fit === null ? FITS.length : FITS.indexOf(c.fit));
  const candidates = results
    .map((url, i) => ({ url, i, fit: countryFit(url, resolved.code), silent: pageCountry(url) === null }))
    .filter((c) => {
      if (c.fit === null && !c.silent) run.pages.push({ url: c.url, via: "search", fit: null, status: "country not usable" });
      return c.fit !== null || c.silent;
    })
    .sort((a, b) => rank(a) - rank(b) || a.i - b.i)
    .filter((c) => {
      const host = new URL(c.url).host;
      const n = perSite.get(host) ?? 0;
      perSite.set(host, n + 1);
      return n < maxPagesPerSite;
    })
    .slice(0, maxPages);
  await readAll(candidates.map((c) => ({ url: c.url, via: "search" })), run);

  if (!settled(run) && deadline.remaining() > sitemapMinMs) {
    const brandWords = fold(query).split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
    const origins = [...new Set(results.map((u) => new URL(u).origin))]
      .filter((o) => pageCountry(`${o}/`) === null || countryFit(`${o}/`, resolved.code) !== null)
      .filter((o) => brandWords.some((w) => fold(new URL(o).hostname).includes(w)))
      .slice(0, 3);
    const read = new Set(run.pages.map((p) => p.url));
    const picks = (await Promise.all(origins.map((o) => sitemapItems(o, query, run))))
      .flat()
      .filter((item) => !read.has(item.url));
    await readAll(picks, run);
  }

  const choice = chooseLabel(run.labels);
  const date = new Date(clock.now()).toISOString().slice(0, 10);
  return {
    outcome: choice === null ? "not found" : "found",
    query,
    language,
    agents: choice?.agents ?? [],
    used: choice?.used ?? [],
    note: labelNote(choice, resolved.code, date, timeLimitMs),
    searches,
    pages: run.pages,
    ms: ms(),
  };
}

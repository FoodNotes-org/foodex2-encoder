/**
 * The model questions of a label lookup. Each asks one narrow thing; code
 * checks every answer against what it offered and decides the rest.
 *
 * Each question has a request builder and an answer checker, so both can be
 * tested without a model; `ask*` joins them through `chat` (default
 * `chatJson`). Model errors are thrown to the caller.
 */

import type { Catalogue } from "../catalogue.js";
import { type ChatJsonOptions, chatJson } from "../llm.js";

export type Chat = (options: ChatJsonOptions) => Promise<{ content: unknown }>;

const F09 = "F09";
const FORT_ROOT = "A0EVE";

function field(content: unknown, key: string): unknown {
  return typeof content === "object" && content !== null ? (content as Record<string, unknown>)[key] : undefined;
}

// --- search query ---

export const SEARCH_QUERY_SYSTEM = `You work in food classification. A user describes a food and names the country where it is sold. When the description names a brand, write a web search query that finds the product's own page, such as the brand's product page or a shop's product page.

Inputs: "description" is the user's wording; food tables often put the food type first and the brand last. "country" is where the food is sold.

The query holds only the brand and the product name, as printed on the pack in that country. All other words of the description stay out.

Output JSON: {"language": the ISO 639-1 code of the description's language, "query": string, or null when the description names no brand, "ingredients_word": the word a pack in that language uses to head its ingredient list}.`;

export interface SearchQuery {
  language: string;
  /** Null when the description names no brand: no lookup. */
  query: string | null;
  ingredientsWord: string;
}

export function searchQueryRequest(description: string, countryName: string): ChatJsonOptions {
  return { system: SEARCH_QUERY_SYSTEM, user: JSON.stringify({ description, country: countryName }) };
}

/** Null when the answer is unusable. */
export function parseSearchQuery(content: unknown): SearchQuery | null {
  const language = field(content, "language");
  const query = field(content, "query");
  const word = field(content, "ingredients_word");
  if (typeof language !== "string" || !/^[a-z]{2}$/i.test(language.trim())) return null;
  if (query !== null && typeof query !== "string") return null;
  const trimmed = typeof query === "string" ? query.trim() : "";
  return {
    language: language.trim().toLowerCase(),
    query: trimmed === "" ? null : trimmed,
    ingredientsWord: typeof word === "string" ? word.trim() : "",
  };
}

export async function askSearchQuery(description: string, countryName: string, chat: Chat = chatJson): Promise<SearchQuery | null> {
  return parseSearchQuery((await chat(searchQueryRequest(description, countryName))).content);
}

// --- product or variant ---

export const MATCH_SYSTEM = `You work in food classification. A user named a packaged food product and the country where it is sold. You are given text from a web page. Decide whether the text holds the named product's ingredient list: the full list of ingredients as printed on its pack.

Inputs: "description" is the user's wording for the product. "country" is where it is sold. "url" is the page address. "text" is the page text around the first mention of ingredients.

Output JSON: {"match": "product" | "variant" | "no"}.
- "product": the list is that of the product exactly as the description names it.
- "variant": the list is that of one flavour or pack size of the same product line that the description does not name. When the description names no flavour, each single flavour is a variant.
- "no": anything else, such as a different product of the same brand, or a product the page says is sold only outside the country.`;

export const MATCHES = ["product", "variant", "no"] as const;
export type Match = (typeof MATCHES)[number];

export interface PageInput {
  description: string;
  countryName: string;
  url: string;
  text: string;
}

export function matchRequest(page: PageInput): ChatJsonOptions {
  return {
    system: MATCH_SYSTEM,
    user: JSON.stringify({ description: page.description, country: page.countryName, url: page.url, text: page.text }),
  };
}

/** An answer outside the closed set counts as "no". */
export function parseMatch(content: unknown): Match {
  const match = field(content, "match");
  return MATCHES.includes(match as Match) ? (match as Match) : "no";
}

export async function askMatch(page: PageInput, chat: Chat = chatJson): Promise<Match> {
  return parseMatch((await chat(matchRequest(page))).content);
}

// --- kind of site ---

export const SOURCE_SYSTEM = `You work in food classification. A user named a packaged food product. You are given a web page that shows an ingredient list for it. Say what kind of site the page is on.

Inputs: "description" names the product. "url" is the page address. "text" is the page text around the ingredient list.

"brand" is the site of the brand or of the company that makes the product. "shop" is a shop or supermarket that sells it. "other" is any other site, such as a blog, recipe site, news site or price-comparison site.

Output JSON: {"source": "brand" | "shop" | "other"}.`;

export const SOURCE_KINDS = ["brand", "shop", "other"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export function sourceRequest(page: Omit<PageInput, "countryName">): ChatJsonOptions {
  return { system: SOURCE_SYSTEM, user: JSON.stringify({ description: page.description, url: page.url, text: page.text }) };
}

/** An answer outside the closed set counts as "other", the least trusted kind. */
export function parseSource(content: unknown): SourceKind {
  const source = field(content, "source");
  return SOURCE_KINDS.includes(source as SourceKind) ? (source as SourceKind) : "other";
}

export async function askSource(page: Omit<PageInput, "countryName">, chat: Chat = chatJson): Promise<SourceKind> {
  return parseSource((await chat(sourceRequest(page))).content);
}

// --- sitemap pages ---

export const SITEMAP_SYSTEM = `You work in food classification. A user named a packaged food product and the country where it is sold. You are given page addresses from the sitemap of the brand's website. Pick the addresses that are likely product pages for the named product or a variant of it: another flavour or pack size of the same product line.

Inputs: "description" is the user's wording for the product. "country" is where it is sold. "urls" are the page addresses.

Judge from the words in each address only.

Output JSON: {"urls": [...]}, at most 5, copied exactly from the given list. The list is empty when no address fits.`;

export const MAX_SITEMAP_PICKS = 5;

export function sitemapRequest(description: string, countryName: string, urls: string[]): ChatJsonOptions {
  return { system: SITEMAP_SYSTEM, user: JSON.stringify({ description, country: countryName, urls }) };
}

/** Only addresses that were offered, without repeats, at most five. */
export function parseSitemap(content: unknown, offered: string[]): string[] {
  const urls = field(content, "urls");
  if (!Array.isArray(urls)) return [];
  const allowed = new Set(offered);
  return [...new Set(urls.filter((u): u is string => typeof u === "string" && allowed.has(u)))].slice(0, MAX_SITEMAP_PICKS);
}

export async function askSitemap(description: string, countryName: string, urls: string[], chat: Chat = chatJson): Promise<string[]> {
  return parseSitemap((await chat(sitemapRequest(description, countryName, urls))).content, urls);
}

// --- fortification agents ---

export const AGENTS_SYSTEM = `You work in food classification. You are given text from a web page around a food product's ingredient list, and a list of fortification agents. Pick the agents that the ingredient list names.

Inputs: "facet" says what a fortification agent is. "agents" are the agents to choose from, each with a code, a name and a note on what it covers. "text" is the page text.

Use only the ingredient list in the text. An agent counts when the list names it, by name, by vitamin letter or as a chemical form of it, and its use fits "facet" and the agent's note.

Output JSON: {"agents": [...]}, codes copied from "agents". The list is empty when the ingredient list names none.`;

export interface Agent {
  code: string;
  name: string;
  note: string;
}

const agentsByCatalogue = new WeakMap<Catalogue, Agent[]>();

/** The reportable, current fortification agents under A0EVE, with their scope notes. */
export function fortificationAgents(cat: Catalogue): Agent[] {
  let agents = agentsByCatalogue.get(cat);
  if (agents === undefined) agentsByCatalogue.set(cat, (agents = walkAgents(cat)));
  return agents;
}

function walkAgents(cat: Catalogue): Agent[] {
  const hierarchy = cat.facetCategory(F09)!.hierarchyCode;
  const out: Agent[] = [];
  const walk = (code: string) => {
    for (const child of cat.children(code, hierarchy)) {
      const term = cat.term(child)!;
      if (cat.isReportable(child, hierarchy) && !cat.isDeprecated(child)) {
        out.push({ code: child, name: (term.name ?? child).replace(/\s+/g, " ").trim(), note: term.scopeNote?.trim() ?? "" });
      }
      walk(child);
    }
  };
  walk(FORT_ROOT);
  return out;
}

export function agentsRequest(text: string, cat: Catalogue): ChatJsonOptions {
  return {
    system: AGENTS_SYSTEM,
    userPrefix: JSON.stringify({ facet: cat.facetCategory(F09)!.scopeNote, agents: fortificationAgents(cat) }),
    user: JSON.stringify({ text }),
  };
}

/** Offered codes only; a group (e.g. Vitamins) is dropped when one of its members is picked. */
export function parseAgents(content: unknown, cat: Catalogue): string[] {
  const picked = field(content, "agents");
  if (!Array.isArray(picked)) return [];
  const offered = new Set(fortificationAgents(cat).map((a) => a.code));
  const hierarchy = cat.facetCategory(F09)!.hierarchyCode;
  const codes = [...new Set(picked.filter((c): c is string => typeof c === "string" && offered.has(c)))];
  return codes.filter((group) => !codes.some((c) => c !== group && cat.isAncestor(group, c, hierarchy)));
}

export async function askAgents(text: string, cat: Catalogue, chat: Chat = chatJson): Promise<string[]> {
  return parseAgents((await chat(agentsRequest(text, cat))).content, cat);
}

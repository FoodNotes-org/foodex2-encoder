/**
 * Choosing one source among the label pages read, and the free-text note
 * that names it.
 *
 * Order: the brand's site or a shop before any other site; the user's
 * country before the same market; the product itself before a variant;
 * brand before shop; then the page read first. A product label is used alone.
 * When the best is a variant, the variants of the same country fit and
 * trust are compared and only the agents they all share are kept.
 */

import { resolveCountry } from "../country.js";
import { FITS, type Fit } from "./page.js";
import { SOURCE_KINDS, type SourceKind } from "./questions.js";

export interface LabelPage {
  url: string;
  /** The page's country (ISO alpha-2). */
  country: string;
  fit: Fit;
  match: "product" | "variant";
  source: SourceKind;
  agents: string[];
  /** The page text around the ingredient list, as read. */
  text: string;
}

export interface Choice {
  used: LabelPage[];
  agents: string[];
}

const SOURCE_WORDS: Record<SourceKind, string> = {
  brand: "the brand's own site",
  shop: "a shop",
  other: "a third-party site",
};

const trusted = (p: LabelPage) => p.source !== "other";

function rank(p: LabelPage): number[] {
  return [trusted(p) ? 0 : 1, FITS.indexOf(p.fit), p.match === "product" ? 0 : 1, SOURCE_KINDS.indexOf(p.source)];
}

/** `pages` in reading order; null when there is none. */
export function chooseLabel(pages: LabelPage[]): Choice | null {
  const sorted = pages
    .map((p, i) => ({ p, key: [...rank(p), i] }))
    .sort((a, b) => a.key.reduce((d, v, i) => d || v - b.key[i]!, 0))
    .map((x) => x.p);
  const best = sorted[0];
  if (best === undefined) return null;
  if (best.match === "product") return { used: [best], agents: [...best.agents] };
  const used = sorted.filter((p) => p.match === "variant" && p.fit === best.fit && trusted(p) === trusted(best));
  const agents = best.agents.filter((code) => used.every((p) => p.agents.includes(code)));
  return { used, agents };
}

function countryName(code: string): string {
  const resolved = resolveCountry(code);
  return resolved.ok ? resolved.name : code;
}

/**
 * The free-text note for a lookup. `date` is the day the pages were read
 * (YYYY-MM-DD); `country` is the user's.
 */
export function labelNote(choice: Choice | null, country: string, date: string, timeLimitMs: number): string {
  if (choice === null) return `no label found for ${countryName(country)} within ${Math.round(timeLimitMs / 1000)} s`;
  const { used } = choice;
  const what = used.length > 1 ? `${used.length} variant labels` : used[0]!.match === "product" ? "label" : "variant label";
  const sources = [...new Set(used.map((p) => SOURCE_WORDS[p.source]))].join(" and ");
  const shared = used.length > 1 ? "; only what all variants share" : "";
  const awayPages = used.filter((p) => p.fit !== "same country");
  const away = [...new Set(awayPages.map((p) => countryName(p.country)))];
  const where = away.length > 0 ? `; ${awayPages.length > 1 ? "pages" : "a page"} for ${away.join(" and ")}, not ${countryName(country)}` : "";
  return `${what} read ${date} from ${sources}: ${used.map((p) => p.url).join(", ")}${shared}${where}`;
}

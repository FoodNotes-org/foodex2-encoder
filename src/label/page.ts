/**
 * What a label page is for: its country and market, and its text around
 * the ingredient list.
 *
 * Country policy: a label from the user's country is used; from another
 * country in the same market, used with a note; from another market, or a
 * page whose country can't be told, not used. The EU and EEA are one market;
 * every other country is its own. A page's country comes from its address,
 * or, when the address doesn't say, from the page itself.
 */

import { resolveCountry } from "../country.js";

const EU_EEA = new Set([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT",
  "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE", "IS", "LI", "NO",
]);

/** Domains that say nothing about a country. */
const GENERIC_TLDS = new Set(["com", "org", "net", "eu", "info", "shop", "store", "co", "io", "biz", "online", "site"]);
/** Country domains that differ from the ISO code. */
const TLD_COUNTRY: Record<string, string> = { uk: "GB" };

export function marketOf(country: string): string {
  return EU_EEA.has(country) ? "EU/EEA" : country;
}

/**
 * The country a page address is for: its country domain, or a locale in the
 * path of a generic domain (`/nl/`, `/nl-nl/`, `/fr_be/`). Null when neither
 * says.
 */
export function pageCountry(url: string): string | null {
  const u = new URL(url);
  const tld = u.hostname.split(".").pop()!.toLowerCase();
  if (!GENERIC_TLDS.has(tld)) {
    const code = TLD_COUNTRY[tld] ?? tld.toUpperCase();
    return resolveCountry(code).ok ? code : null;
  }
  const locale = u.pathname.toLowerCase().match(/(?:^|\/)(?:[a-z]{2}[-_])?([a-z]{2})(?:\/|$)/);
  if (!locale) return null;
  const code = locale[1]!.toUpperCase();
  return resolveCountry(code).ok ? code : null;
}

export const FITS = ["same country", "same market"] as const;
export type Fit = (typeof FITS)[number];

/** How a page's country fits the user's; null when its label may not be used. */
export function countryFit(url: string, country: string): Fit | null {
  return fitOf(pageCountry(url), country);
}

export function fitOf(page: string | null, country: string): Fit | null {
  if (page === null) return null;
  if (page === country) return "same country";
  return marketOf(page) === marketOf(country) ? "same market" : null;
}

/**
 * Countries where each currency is legal tender. A list must hold every such
 * country: one left out makes its pages look contradictory. A currency used
 * in one country names that country; one not listed says nothing.
 */
const CURRENCY_COUNTRIES: Record<string, string[]> = {
  EUR: [
    "AT", "BE", "BG", "HR", "CY", "EE", "FI", "FR", "DE", "GR", "IE", "IT", "LV", "LT", "LU", "MT", "NL",
    "PT", "SK", "SI", "ES", "AD", "MC", "SM", "VA", "ME", "XK",
  ],
  GBP: ["GB"], SEK: ["SE"], PLN: ["PL"], CZK: ["CZ"], HUF: ["HU"], RON: ["RO"], ISK: ["IS"], NOK: ["NO"],
  CHF: ["CH", "LI"], DKK: ["DK", "FO", "GL"], RSD: ["RS"], MKD: ["MK"], ALL: ["AL"], BAM: ["BA"],
  MDL: ["MD"], UAH: ["UA"], TRY: ["TR"], GEL: ["GE"], JPY: ["JP"], CNY: ["CN"], KRW: ["KR"], CAD: ["CA"],
  MXN: ["MX"], BRL: ["BR"], AUD: ["AU", "KI", "NR", "TV"], NZD: ["NZ", "CK", "NU", "PN", "TK"],
  INR: ["IN", "BT"], ZAR: ["ZA", "LS", "NA", "SZ"],
  USD: ["US", "EC", "SV", "PA", "PR", "TL", "ZW", "FM", "MH", "PW", "BQ", "TC", "VG", "AS", "GU", "MP", "VI", "UM", "IO"],
};

const countryCode = (raw: string): string | null => {
  const code = raw.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) && resolveCountry(code).ok ? code : null;
};

/** The region of a language tag ("en-GB", "en_GB"); null without one. */
const regionOf = (tag: string): string | null => {
  const m = tag.trim().match(/^[a-z]{2,3}[-_]([a-z]{2})(?:$|[-_])/i);
  return m ? countryCode(m[1]!) : null;
};

function attributes(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([a-zA-Z:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1]!.toLowerCase()] = m[2] ?? m[3] ?? "";
  return out;
}

const sameAddress = (a: string, b: string) => {
  const norm = (u: URL) => `${u.host}${u.pathname.replace(/\/+$/, "")}`.toLowerCase();
  return norm(new URL(a)) === norm(new URL(b));
};

/** Countries and currencies named in schema.org data, JSON-LD or microdata. */
function schemaSignals(html: string): { countries: string[]; currencies: string[] } {
  const countries: string[] = [];
  const currencies: string[] = [];
  const place = (value: unknown) => {
    if (typeof value === "string") {
      const code = countryCode(value);
      if (code) countries.push(code);
    } else if (Array.isArray(value)) value.forEach(place);
    else if (value !== null && typeof value === "object") {
      const o = value as Record<string, unknown>;
      for (const key of ["identifier", "name", "addressCountry", "address"]) if (key in o) place(o[key]);
    }
  };
  const walk = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node === null || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === "priceCurrency" && typeof value === "string") currencies.push(value.trim().toUpperCase());
      else if (key === "addressCountry" || key === "eligibleRegion" || key === "areaServed") place(value);
      else walk(value);
    }
  };
  for (const m of html.matchAll(/<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      walk(JSON.parse(m[1]!));
    } catch {
      // Broken JSON-LD is common; the other signals still count.
    }
  }
  for (const m of html.matchAll(/<[a-z]+\b[^>]*\bitemprop\s*=\s*["'](priceCurrency|addressCountry)["'][^>]*>/gi)) {
    const content = attributes(m[0]).content;
    if (content === undefined) continue;
    if (m[1] === "priceCurrency") currencies.push(content.trim().toUpperCase());
    else place(content);
  }
  return { countries, currencies };
}

/**
 * The country a page says it is for, from its HTML: the region of its
 * language (`<html lang>`, `og:locale`, its own `hreflang` entry) and its
 * schema.org seller country, region served and price currency. The
 * countries named must agree, and a currency must not contradict them. A
 * currency of one country names it on its own. Null when the page doesn't
 * say, or says two things.
 */
export function countryFromPage(html: string, url: string): string | null {
  const bodyAt = html.search(/<body[\s>]/i);
  const head = bodyAt === -1 ? html : html.slice(0, bodyAt);
  const tags: string[] = [];
  const htmlTag = head.match(/<html\b[^>]*>/i);
  const lang = htmlTag ? attributes(htmlTag[0]).lang : undefined;
  if (lang) tags.push(lang);
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attributes(m[0]);
    if (a.property === "og:locale" && a.content) tags.push(a.content);
  }
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const a = attributes(m[0]);
    if (a.rel?.toLowerCase() !== "alternate" || !a.hreflang || !a.href || !URL.canParse(a.href, url)) continue;
    if (sameAddress(new URL(a.href, url).href, url)) tags.push(a.hreflang);
  }
  const schema = schemaSignals(html);
  const regions = tags.map(regionOf).filter((c): c is string => c !== null);
  const named = new Set([...regions, ...schema.countries]);
  const currencies = new Set(schema.currencies.filter((c) => c in CURRENCY_COUNTRIES));
  if (named.size > 1) return null;
  if (named.size === 1) {
    const country = [...named][0]!;
    return [...currencies].every((c) => CURRENCY_COUNTRIES[c]!.includes(country)) ? country : null;
  }
  const single = new Set([...currencies].map((c) => (CURRENCY_COUNTRIES[c]!.length === 1 ? CURRENCY_COUNTRIES[c]![0]! : "")));
  return single.size === 1 && !single.has("") ? [...single][0]! : null;
}

export function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Visible text of an HTML page, on one line. */
export function htmlText(body: string): string {
  return body
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/\s+/g, " ")
    .trim();
}

const BEFORE = 300;
const AFTER = 3000;

/**
 * The text around the first mention of the ingredient-list heading, or null
 * when the page has none.
 */
export function ingredientsExcerpt(text: string, ingredientsWord: string): string | null {
  const folded = fold(text);
  const word = fold(ingredientsWord.trim());
  let i = word ? folded.indexOf(word) : -1;
  if (i === -1) i = folded.search(/ingredi|zutaten/);
  return i === -1 ? null : text.slice(Math.max(0, i - BEFORE), i + AFTER);
}

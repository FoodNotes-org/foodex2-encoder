/**
 * Label-lookup configuration. The lookup is off unless the operator sets
 * all of: a search provider and its key, and the bot's name, information
 * page and contact. Nothing defaults to someone else's key or bot.
 *
 * The CLI and stdio server read `process.env`; the hosted service passes
 * its own secrets as a plain record.
 */

import type { Catalogue } from "../catalogue.js";
import { type LabelCache, withLabelCache } from "./cache.js";
import { type LabelLookup, type LabelLookupInput, lookupLabel } from "./lookup.js";
import { PoliteFetcher } from "./net.js";
import { mojeekSearch, type SearchProvider } from "./search.js";
import { createSigner, type Ed25519Jwk, parsePrivateJwk } from "./sign.js";

export const LABEL_ENV = {
  provider: "FOODEX2_LABEL_SEARCH_PROVIDER",
  apiKey: "FOODEX2_LABEL_SEARCH_API_KEY",
  botName: "FOODEX2_LABEL_BOT_NAME",
  botInfoUrl: "FOODEX2_LABEL_BOT_INFO_URL",
  botContact: "FOODEX2_LABEL_BOT_CONTACT",
  timeLimitMs: "FOODEX2_LABEL_TIME_LIMIT_MS",
  signingKey: "FOODEX2_LABEL_SIGNING_KEY",
  keyDirectory: "FOODEX2_LABEL_KEY_DIRECTORY_URL",
} as const;

const KEY_DIRECTORY_PATH = "/.well-known/http-message-signatures-directory";

export const SEARCH_PROVIDERS = ["mojeek"] as const;
export type SearchProviderName = (typeof SEARCH_PROVIDERS)[number];

export interface LabelLookupConfig {
  provider: SearchProviderName;
  apiKey: string;
  /** Product token of the User-Agent, e.g. "ExampleLabelBot". */
  botName: string;
  /** Public page that says what the bot reads and how to block it. */
  botInfoUrl: string;
  /** An e-mail address or URL where site owners reach the operator. */
  botContact: string;
  timeLimitMs: number;
  /** Web Bot Auth: the private key and the https address of its public key directory. */
  signing: { key: Ed25519Jwk; directoryUrl: string } | null;
}

export type ConfigResult =
  | { ok: true; config: LabelLookupConfig }
  | { ok: false; off: true; missing: string[] }
  | { ok: false; off: false; problems: string[] };

const DEFAULT_TIME_LIMIT_MS = 60000;

/**
 * Read the configuration. All settings unset: off, no problem. Some set:
 * the missing or invalid ones are reported, so a half-done setup is noticed.
 */
export function labelConfigFrom(env: Record<string, string | undefined>): ConfigResult {
  const get = (key: string) => {
    const value = env[key]?.trim();
    return value === undefined || value === "" ? null : value;
  };
  const required = [LABEL_ENV.provider, LABEL_ENV.apiKey, LABEL_ENV.botName, LABEL_ENV.botInfoUrl, LABEL_ENV.botContact];
  const missing = required.filter((key) => get(key) === null);
  if (missing.length === required.length) return { ok: false, off: true, missing };

  const problems = missing.map((key) => `${key} is not set`);
  const provider = get(LABEL_ENV.provider)?.toLowerCase() ?? null;
  if (provider !== null && !SEARCH_PROVIDERS.includes(provider as SearchProviderName)) {
    problems.push(`${LABEL_ENV.provider} must be one of: ${SEARCH_PROVIDERS.join(", ")}`);
  }
  const botName = get(LABEL_ENV.botName);
  if (botName !== null && !/^[A-Za-z][A-Za-z0-9_-]*$/.test(botName)) {
    problems.push(`${LABEL_ENV.botName} must be one word of letters, digits, "-" or "_"`);
  }
  const botInfoUrl = get(LABEL_ENV.botInfoUrl);
  if (botInfoUrl !== null && !/^https?:\/\//.test(botInfoUrl)) {
    problems.push(`${LABEL_ENV.botInfoUrl} must be an http(s) URL`);
  }
  const botContact = get(LABEL_ENV.botContact);
  if (botContact !== null && !/^(https?:\/\/\S+|mailto:\S+|[^\s@]+@[^\s@]+\.[^\s@]+)$/.test(botContact)) {
    problems.push(`${LABEL_ENV.botContact} must be an e-mail address or an http(s) URL`);
  }
  const rawLimit = get(LABEL_ENV.timeLimitMs);
  const timeLimitMs = rawLimit === null ? DEFAULT_TIME_LIMIT_MS : Number(rawLimit);
  if (!Number.isInteger(timeLimitMs) || timeLimitMs < 5000) {
    problems.push(`${LABEL_ENV.timeLimitMs} must be a whole number of milliseconds, at least 5000`);
  }
  const rawKey = get(LABEL_ENV.signingKey);
  const directoryUrl = get(LABEL_ENV.keyDirectory);
  let signing: LabelLookupConfig["signing"] = null;
  if ((rawKey === null) !== (directoryUrl === null)) {
    problems.push(`${LABEL_ENV.signingKey} and ${LABEL_ENV.keyDirectory} go together: set both or neither`);
  } else if (rawKey !== null && directoryUrl !== null) {
    let key: Ed25519Jwk | null = null;
    try {
      key = parsePrivateJwk(rawKey);
    } catch (error) {
      problems.push(`${LABEL_ENV.signingKey}: ${(error as Error).message}`);
    }
    if (!URL.canParse(directoryUrl) || new URL(directoryUrl).protocol !== "https:" || new URL(directoryUrl).pathname !== KEY_DIRECTORY_PATH) {
      problems.push(`${LABEL_ENV.keyDirectory} must be an https address ending in ${KEY_DIRECTORY_PATH}`);
    } else if (key !== null) signing = { key, directoryUrl };
  }
  if (problems.length > 0) return { ok: false, off: false, problems };
  return {
    ok: true,
    config: {
      provider: provider as SearchProviderName,
      apiKey: get(LABEL_ENV.apiKey)!,
      botName: botName!,
      botInfoUrl: botInfoUrl!,
      botContact: botContact!,
      timeLimitMs,
      signing,
    },
  };
}

/** "Name/1.0 (+info-url; contact)", the form crawlers use to say who they are. */
export function botUserAgent(config: Pick<LabelLookupConfig, "botName" | "botInfoUrl" | "botContact">): string {
  return `${config.botName}/1.0 (+${config.botInfoUrl}; ${config.botContact})`;
}

export type LabelLookupService = (input: LabelLookupInput) => Promise<LabelLookup>;

export interface ServiceOverrides {
  fetch?: typeof fetch;
  search?: SearchProvider;
  /** Where lookups are kept; none means every encode looks up again. */
  cache?: LabelCache;
  /** Told of each lookup that ran (not of cache hits). */
  observe?: (lookup: LabelLookup) => void;
}

/**
 * One line about a lookup for an operator's log, with no description, query
 * or page address: the outcome, time, search result counts, and each page's
 * status, fit and host.
 */
export function lookupLogLine(lookup: LabelLookup): string {
  const head = `label lookup ${lookup.outcome} in ${(lookup.ms / 1000).toFixed(1)} s`;
  if (lookup.outcome === "failed") return `${head}: ${lookup.reason}`;
  if (lookup.outcome === "no brand") return head;
  const searches = lookup.searches.map((s) => (s.results === null ? `failed (${s.reason ?? "?"})` : String(s.results))).join(", ");
  const pages = lookup.pages.map((p) => `${new URL(p.url).host} ${p.fit ?? "-"}: ${p.status}`).join("; ");
  return `${head}; search results ${searches}; pages ${pages || "none"}`;
}

/**
 * One fetcher and one search provider for the process, so the pace per site
 * and the search queue hold across all encodes.
 */
export function createLabelLookup(
  config: LabelLookupConfig,
  cat: Catalogue,
  overrides: ServiceOverrides = {},
): LabelLookupService {
  const fetcher = new PoliteFetcher({
    userAgent: botUserAgent(config),
    ...(config.signing ? { sign: createSigner(config.signing.key, config.signing.directoryUrl) } : {}),
    ...(overrides.fetch ? { fetch: overrides.fetch } : {}),
  });
  const search = overrides.search ?? mojeekSearch({ apiKey: config.apiKey, ...(overrides.fetch ? { fetch: overrides.fetch } : {}) });
  const service: LabelLookupService = async (input) => {
    let lookup: LabelLookup;
    try {
      lookup = await lookupLabel(input, { fetcher, search, cat }, { timeLimitMs: config.timeLimitMs });
    } catch (error) {
      lookup = { outcome: "failed", reason: error instanceof Error ? error.message : String(error), ms: 0 };
    }
    overrides.observe?.(lookup);
    return lookup;
  };
  return overrides.cache ? withLabelCache(service, overrides.cache, { catalogueVersion: cat.version }) : service;
}

let configured: LabelLookupService | null = null;

/** Set the process-wide lookup (null turns it off). Called once at start-up. */
export function configureLabelLookup(service: LabelLookupService | null): void {
  configured = service;
}

export function configuredLabelLookup(): LabelLookupService | null {
  return configured;
}

/**
 * Turn the lookup on from `env` when it is fully configured. Returns a line
 * for the operator's log: on, off, or what is missing.
 */
export function configureLabelLookupFrom(
  env: Record<string, string | undefined>,
  cat: Catalogue,
  cache?: LabelCache,
  observe?: ServiceOverrides["observe"],
): string {
  const read = labelConfigFrom(env);
  if (read.ok) {
    configureLabelLookup(createLabelLookup(read.config, cat, { ...(cache ? { cache } : {}), ...(observe ? { observe } : {}) }));
    const { provider, botName, timeLimitMs, signing } = read.config;
    return `label lookup on: ${provider}, bot ${botName}${signing ? " (signed)" : ""}, ${timeLimitMs / 1000} s${cache ? ", cached" : ""}`;
  }
  configureLabelLookup(null);
  return read.off ? "label lookup off (not configured)" : `label lookup off: ${read.problems.join("; ")}`;
}

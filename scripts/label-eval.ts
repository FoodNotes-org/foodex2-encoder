/**
 * Label-lookup eval: fortification agents (F09) read from packaged-food
 * labels online, on eval/label-lookup.yaml.
 *
 *   npm run label-eval [-- --refresh] [--encode] [--only nl-marmite,...] [--concurrency 9]
 *
 * Lookups come from the saved cache in eval/label-cache, so runs repeat
 * without crawling. The cache is not in the repository (it holds excerpts
 * of third-party pages): the first run fills it. A food missing from it is looked up live when the label
 * lookup is configured (README); `--refresh` looks every selected food up
 * again and saves the result. Saved lookups do not expire here; a new
 * catalogue version makes them a miss.
 *
 * `--encode` runs the whole encode with the lookup and scores the code's F09
 * agents; with `--refresh` it also shows the time the lookup adds (how long
 * the encode waited for it). Encoding needs a configured model.
 *
 * A complete run writes eval/results/label-lookup.json, or
 * label-lookup-encode.json with `--encode`.
 */

import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Catalogue } from "../src/catalogue.js";
import { encodeBaseTerm } from "../src/encode/base-term.js";
import { codeList, loadCaseRecords, requiredText, text } from "../src/eval/cases.js";
import { loadReferenceSet } from "../src/eval/reference-set.js";
import { loadEnv } from "../src/env.js";
import { type LabelCache, withLabelCache } from "../src/label/cache.js";
import { FileLabelCache } from "../src/label/cache-file.js";
import { createLabelLookup, labelConfigFrom, type LabelLookupService } from "../src/label/config.js";
import type { LabelLookup } from "../src/label/lookup.js";
import { fortificationAgents } from "../src/label/questions.js";
import { defaultModel } from "../src/llm.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CACHE_DIR = join(ROOT, "eval", "label-cache");
const KEEP_MS = 100 * 365 * 24 * 3600 * 1000;
const RULE = "-".repeat(100);

interface LabelCase {
  id: string;
  description: string;
  country: string;
  /** Null: reported, not scored. */
  expected: string[] | null;
  from: string | null;
}

interface CaseResult {
  case: LabelCase;
  outcome: LabelLookup["outcome"] | "encode rejected";
  agents: string[];
  missing: string[];
  extra: string[];
  note: string | null;
  used: string[];
  reason: string | null;
  cached: string | null;
  lookupMs: number;
  code: string | null;
  waitedMs: number | null;
  ms: number;
}

interface Args {
  refresh: boolean;
  encode: boolean;
  only?: Set<string>;
  concurrency: number;
}

function parseArgs(argv: string[]): Args {
  const out: Args = { refresh: false, encode: false, concurrency: 9 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--refresh") out.refresh = true;
    else if (arg === "--encode") out.encode = true;
    else if (arg === "--only" && argv[i + 1]) out.only = new Set(argv[++i]!.split(",").map((s) => s.trim()));
    else if (arg === "--concurrency") {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1) throw new Error("--concurrency needs a whole number of at least 1");
      out.concurrency = n;
    } else throw new Error(`unexpected argument: ${arg}`);
  }
  return out;
}

function gitDescribe(cwd: string): string | null {
  try {
    return execSync("git describe --tags --always --dirty", { cwd, encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

const f09Agents = (code: string) => [...code.matchAll(/F09\.(\w+)/g)].map((m) => m[1]!);

function loadCases(): LabelCase[] {
  const reference = new Map(loadReferenceSet().map((f) => [f.id, f]));
  return loadCaseRecords(join(ROOT, "eval", "label-lookup.yaml")).map((rec) => {
    const id = requiredText(rec, "id");
    const ref = text(rec, "reference");
    const agents = codeList(rec, "agents");
    if (ref !== undefined && agents !== undefined) throw new Error(`case ${id}: give reference or agents, not both`);
    let expected: string[] | null = agents ?? null;
    if (ref !== undefined) {
      const food = reference.get(ref);
      if (food === undefined) throw new Error(`case ${id}: reference ${ref} is not in the reference set`);
      expected = f09Agents(food.code);
    }
    return {
      id,
      description: requiredText(rec, "description"),
      country: requiredText(rec, "country").toUpperCase(),
      expected,
      from: ref ?? (agents !== undefined ? "agents" : null),
    };
  });
}

/** The live lookup when configured; otherwise every miss fails with the reason. */
function lookupService(cat: Catalogue, refresh: boolean): { service: LabelLookupService; live: boolean } {
  const read = labelConfigFrom(process.env);
  const live: LabelLookupService = read.ok
    ? createLabelLookup(read.config, cat)
    : async () => ({
        outcome: "failed",
        reason: `not in the saved cache, and the label lookup is ${read.off ? "not configured" : `off: ${read.problems.join("; ")}`}`,
        ms: 0,
      });
  if (refresh && !read.ok) throw new Error(`--refresh needs the label lookup configured: ${read.off ? "not configured" : read.problems.join("; ")}`);
  const file = new FileLabelCache(CACHE_DIR);
  const cache: LabelCache = refresh ? { get: async () => null, put: (key, entry) => file.put(key, entry) } : file;
  const ttls = { foundMs: KEEP_MS, notFoundMs: KEEP_MS, noBrandMs: KEEP_MS };
  return { service: withLabelCache(live, cache, { catalogueVersion: cat.version, ttls }), live: read.ok };
}

function score(c: LabelCase, agents: string[]): Pick<CaseResult, "missing" | "extra"> {
  if (c.expected === null) return { missing: [], extra: [] };
  return { missing: c.expected.filter((a) => !agents.includes(a)), extra: agents.filter((a) => !c.expected!.includes(a)) };
}

function fromLookup(c: LabelCase, lookup: LabelLookup): Omit<CaseResult, "code" | "waitedMs" | "ms" | "missing" | "extra"> {
  const found = lookup.outcome === "found" || lookup.outcome === "not found";
  return {
    case: c,
    outcome: lookup.outcome,
    agents: found ? lookup.agents : [],
    note: found ? lookup.note : null,
    used: found ? lookup.used.map((p) => p.url) : [],
    reason: lookup.outcome === "failed" ? lookup.reason : null,
    cached: lookup.outcome !== "failed" ? (lookup.cached ?? null) : null,
    lookupMs: lookup.ms,
  };
}

async function runLookup(c: LabelCase, service: LabelLookupService): Promise<CaseResult> {
  const started = performance.now();
  const lookup = await service({ description: c.description, country: c.country });
  const base = fromLookup(c, lookup);
  return { ...base, ...score(c, base.agents), code: null, waitedMs: null, ms: Math.round(performance.now() - started) };
}

async function runEncode(c: LabelCase, service: LabelLookupService): Promise<CaseResult> {
  const started = performance.now();
  let lookup: LabelLookup | null = null;
  const watched: LabelLookupService = async (input) => (lookup = await service(input));
  const result = await encodeBaseTerm(c.description, { country: c.country, labelLookup: watched });
  const ms = Math.round(performance.now() - started);
  const audit = result.audit.find((a) => a.step === "label_lookup")?.detail;
  const code = result.status === "ok" ? (result.code ?? null) : null;
  const agents = code === null ? [] : f09Agents(code);
  const base = lookup !== null ? fromLookup(c, lookup) : { case: c, outcome: "failed" as const, agents: [], note: null, used: [], reason: "no lookup", cached: null, lookupMs: 0 };
  return {
    ...base,
    ...(result.status === "rejected" ? { outcome: "encode rejected" as const, reason: result.reason } : {}),
    agents,
    ...score(c, agents),
    code,
    waitedMs: typeof audit?.waited_ms === "number" ? audit.waited_ms : null,
    ms,
  };
}

function print(r: CaseResult, name: (code: string) => string): void {
  const scored = r.case.expected === null ? "not scored" : r.missing.length + r.extra.length === 0 ? "pass" : "differs from gold";
  const timing = `${(r.ms / 1000).toFixed(1)} s${r.cached ? ", from cache" : ""}${r.waitedMs !== null ? `, waited ${(r.waitedMs / 1000).toFixed(1)} s` : ""}`;
  console.log(`[${r.case.country}] ${r.case.id}: ${r.outcome}; ${scored}; ${timing}`);
  if (r.code !== null) console.log(`  code     ${r.code}`);
  console.log(`  agents   ${r.agents.map(name).join(", ") || "-"}`);
  if (r.missing.length > 0) console.log(`  missing  ${r.missing.map(name).join(", ")}`);
  if (r.extra.length > 0) console.log(`  extra    ${r.extra.map(name).join(", ")}`);
  if (r.note !== null) console.log(`  note     ${r.note}`);
  if (r.reason !== null) console.log(`  reason   ${r.reason}`);
}

function writeResults(results: CaseResult[], args: Args, cat: Catalogue): void {
  const scored = results.filter((r) => r.case.expected !== null);
  const waits = results.map((r) => r.waitedMs).filter((w): w is number => w !== null);
  const payload = {
    _provenance: {
      generated_by: "scripts/label-eval.ts",
      generated_at: new Date().toISOString(),
      mtx_version: cat.version,
      git_commit: gitDescribe(ROOT),
      mode: args.encode ? "encode" : "lookup",
      refreshed: args.refresh,
      ...(args.encode ? { model: defaultModel() } : {}),
    },
    summary: {
      foods: results.length,
      scored: scored.length,
      pass: scored.filter((r) => r.missing.length + r.extra.length === 0).length,
      expected_agents: scored.reduce((n, r) => n + r.case.expected!.length, 0),
      found_agents: scored.reduce((n, r) => n + r.case.expected!.length - r.missing.length, 0),
      extra_agents: scored.reduce((n, r) => n + r.extra.length, 0),
      ...(waits.length > 0 ? { waited_ms_max: Math.max(...waits), waited_ms_total: waits.reduce((a, b) => a + b, 0) } : {}),
    },
    cases: results.map((r) => ({
      id: r.case.id,
      description: r.case.description,
      country: r.case.country,
      expected_from: r.case.from,
      expected: r.case.expected,
      outcome: r.outcome,
      agents: r.agents,
      missing: r.missing,
      extra: r.extra,
      code: r.code,
      note: r.note,
      used: r.used,
      reason: r.reason,
      cached: r.cached,
      lookup_ms: r.lookupMs,
      waited_ms: r.waitedMs,
      ms: r.ms,
    })),
  };
  const path = join(ROOT, "eval", "results", args.encode ? "label-lookup-encode.json" : "label-lookup.json");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`);
  console.log(`Wrote ${path}`);
}

async function main(): Promise<void> {
  loadEnv();
  const args = parseArgs(process.argv.slice(2));
  const all = loadCases();
  if (args.only) {
    const unknown = [...args.only].filter((id) => !all.some((c) => c.id === id));
    if (unknown.length > 0) throw new Error(`--only: unknown ids ${unknown.join(", ")}`);
  }
  const cases = args.only ? all.filter((c) => args.only!.has(c.id)) : all;
  const cat = Catalogue.load();
  const { service, live } = lookupService(cat, args.refresh);
  const names = new Map(fortificationAgents(cat).map((a) => [a.code, a.name.replace(/\s*\(.*\)$/, "")]));
  const name = (code: string) => names.get(code) ?? code;
  console.log(
    `Label eval (${cases.length} foods, MTX v${cat.version}, ${args.encode ? `encode, model ${defaultModel()}` : "lookup only"}, ` +
      `${args.refresh ? "fresh lookups" : `saved cache${live ? ", live on a miss" : ""}`})\n`
  );

  const results: Array<CaseResult | undefined> = new Array(cases.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < cases.length) {
      const i = next++;
      const c = cases[i]!;
      results[i] = await (args.encode ? runEncode(c, service) : runLookup(c, service));
      print(results[i]!, name);
    }
  }
  await Promise.all(Array.from({ length: Math.min(args.concurrency, cases.length) }, worker));
  const done = results.filter((r): r is CaseResult => r !== undefined);

  const scored = done.filter((r) => r.case.expected !== null);
  const expected = scored.reduce((n, r) => n + r.case.expected!.length, 0);
  const found = scored.reduce((n, r) => n + r.case.expected!.length - r.missing.length, 0);
  const extra = scored.reduce((n, r) => n + r.extra.length, 0);
  const pass = scored.filter((r) => r.missing.length + r.extra.length === 0).length;
  console.log(RULE);
  console.log(`Scored: ${pass}/${scored.length} foods as gold; agents ${found}/${expected} found, ${extra} extra. Not scored: ${done.length - scored.length}.`);
  const waits = done.filter((r) => r.waitedMs !== null);
  if (waits.length > 0) {
    console.log(`Time added (encode waited for the lookup): ${waits.map((r) => `${r.case.id} ${(r.waitedMs! / 1000).toFixed(1)} s`).join(", ")}`);
  }
  if (cases.length === all.length) writeResults(done, args, cat);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});

/**
 * Which candidate base terms remain once the processes a description states
 * are taken into account. Code only: EFSA's process tables
 * (rules/efsa-processes.yaml) and the catalogue's implied facets decide.
 *
 * Each stated process comes with the candidate it was applied to, when one
 * is: for "Pork, ground, raw", Mincing was applied to Pig fresh meat. The
 * tables then say what the process is for that food: it makes a new food of
 * it, or it is a detail (a facet).
 *
 * In this order:
 * 1. Carry. A raw commodity term goes when the tables make a stated process a
 *    new food of it and the term does not build that process in (business
 *    rule BR19). Mincing makes a new food of Pig fresh meat, so that term
 *    goes and Pig minced meat stays. A derivative or composite term can take
 *    further processes (guidance 5.4.2). When every term would go, none is
 *    dropped.
 * 2. Built in. A term that builds in a stated process is the base over terms
 *    that do not (guidance 5.4.2, 5.14.4), unless the tables class the
 *    process as a facet on the food it was applied to. Pickling read from
 *    "Piccalilly" was applied to Piccalilly pickle, where it is a facet, so
 *    Pickled vegetables does not become the base. A process in no table
 *    counts: the catalogue made a group for it. When the food the process
 *    was applied to is not known, the process counts unless Table 22 lists
 *    it; Table 22's exceptions are then judged for the food the term is made
 *    from.
 * 3. Table 6. Among several such terms, Table 6's order decides (guidance
 *    3.1.3): canned before smoked.
 * 4. Coating. When step 2 finds no term, a term that builds in a stated
 *    coating is the base: it is the specific group that guidance 3.1.9
 *    (Table 10) asks for before the coating is recorded as an ingredient.
 * 5. Applied to. A term that a stated process was applied to is the base when
 *    the tables class that process as a facet on it: pan-frying on Fresh raw
 *    sausages. A term inside that term stays with it when it builds in no
 *    further process: it names the same food more precisely. Boiling applied
 *    to Cod keeps Cod, atlantic; grinding applied to Pig fresh meat does not
 *    keep Pig minced meat.
 */

import { Catalogue, DEFAULT_HIERARCHY } from "../catalogue.js";
import { catalogueLookup } from "../rules/catalogue-lookup.js";
import { REPORTING_HIERARCHY } from "../rules/check.js";
import { isTable22Process, judgeTreatment, treatmentPriority } from "../rules/processes.js";
import type { TermLookup } from "../rules/types.js";

const PROCESS_HIERARCHY = "process";
const RAW_COMMODITY = "r";
const PROCESS_FACET = "F28.";
const SOURCE_FACET = "F27.";

/**
 * Table 22's coatings: breading, battering, glazing / icing, sugar coating,
 * chocolate coating, nuts coating. The catalogue has no class of their own
 * for them, so they are listed.
 */
export const COATING_PROCESSES: ReadonlySet<string> = new Set([
  "A07HK",
  "A07HL",
  "A07HM",
  "A07HN",
  "A07HP",
  "A07HQ",
]);

/** A process the description states, and the candidate term it was applied to, if any. */
export interface AppliedProcess {
  code: string;
  appliedTo: string | null;
}

export type ProcessRuleName = "carry" | "built_in" | "table_6" | "coating" | "applied_to";

export interface ProcessRuleStep {
  rule: ProcessRuleName;
  kept: string[];
  dropped: string[];
}

/** The process, then its parents nearest first. */
function processChain(lookup: TermLookup, process: string): string[] {
  const ancestors = lookup.term(process)?.hierarchies[PROCESS_HIERARCHY]?.ancestors ?? [];
  return [process, ...[...ancestors].reverse()];
}

/** The processes the catalogue builds into a term. */
export function builtInProcesses(cat: Catalogue, term: string): string[] {
  return cat
    .impliedFacets(term)
    .filter((facet) => facet.startsWith(PROCESS_FACET))
    .map((facet) => facet.slice(PROCESS_FACET.length));
}

/** True when the term builds in the process or a broader one: Cooking covers pan-frying. */
export function buildsInProcess(cat: Catalogue, term: string, process: string): boolean {
  const chain = processChain(catalogueLookup(cat), process);
  return builtInProcesses(cat, term).some((builtIn) => chain.includes(builtIn));
}

/**
 * The food a term is made from: its source commodity when the catalogue gives
 * exactly one, else its parent.
 */
export function madeFrom(cat: Catalogue, term: string): string {
  const sources = cat
    .impliedFacets(term)
    .filter((facet) => facet.startsWith(SOURCE_FACET))
    .map((facet) => facet.slice(SOURCE_FACET.length))
    .filter((source) => source !== term);
  return sources.length === 1 ? sources[0]! : (cat.parent(term, DEFAULT_HIERARCHY) ?? term);
}

/** Step 1 for one term and one stated process. */
export function canCarry(cat: Catalogue, term: string, process: string): boolean {
  if (cat.term(term)?.termType !== RAW_COMMODITY) return true;
  if (buildsInProcess(cat, term, process)) return true;
  return judgeTreatment(catalogueLookup(cat), process, term).kind !== "new_food";
}

/**
 * The food a stated process was applied to, when the tables can judge the
 * process for it. Null when no term was named, when the tables' food groups
 * cannot place the term (it is outside the reporting hierarchy), or when the
 * term builds the process in, so that it is not the food before the process.
 */
export function foodBefore(cat: Catalogue, process: AppliedProcess): string | null {
  const named = process.appliedTo;
  if (named === null) return null;
  if (catalogueLookup(cat).term(named)?.hierarchies[REPORTING_HIERARCHY] === undefined) return null;
  return buildsInProcess(cat, named, process.code) ? null : named;
}

/**
 * Step 2 for one term: its built-in processes that decide the base. A
 * built-in process counts when a stated process is it, or falls under it.
 * It decides unless the tables class that stated process as a facet on the
 * food it was applied to. When that food is not known, it decides unless
 * Table 22 lists it; Table 22's exceptions are then judged for the food the
 * term is made from.
 */
export function decidingProcesses(cat: Catalogue, term: string, applied: readonly AppliedProcess[]): string[] {
  const lookup = catalogueLookup(cat);
  const builtIn = builtInProcesses(cat, term);
  const deciding = new Set<string>();
  for (const process of applied) {
    const chain = processChain(lookup, process.code);
    const food = foodBefore(cat, process);
    for (const code of builtIn.filter((candidate) => chain.includes(candidate))) {
      const decides =
        food !== null
          ? judgeTreatment(lookup, process.code, food).kind !== "facet"
          : !isTable22Process(lookup, code) ||
            judgeTreatment(lookup, code, madeFrom(cat, term)).kind === "new_food";
      if (decides) deciding.add(code);
    }
  }
  return builtIn.filter((code) => deciding.has(code));
}

/**
 * Step 5 for one term and one stated process: the term denotes the food the
 * process was applied to, and the tables class the process as a facet on it.
 * The term denotes that food when it is the term named, or a term inside the
 * named one that builds in no process the named one lacks.
 */
export function isFoodAppliedTo(cat: Catalogue, term: string, process: AppliedProcess): boolean {
  const named = process.appliedTo;
  if (named === null) return false;
  const lookup = catalogueLookup(cat);
  const isFacetOn = (food: string) => judgeTreatment(lookup, process.code, food).kind === "facet";
  if (!isFacetOn(named)) return false;
  if (term === named) return true;
  if (!cat.isAncestor(named, term, DEFAULT_HIERARCHY)) return false;
  const builtIntoNamed = builtInProcesses(cat, named);
  return builtInProcesses(cat, term).every((code) => builtIntoNamed.includes(code)) && isFacetOn(term);
}

/** Step 4 for one term: it builds in a coating that a stated process is, or falls under. */
function buildsInStatedCoating(cat: Catalogue, term: string, stated: readonly string[]): boolean {
  const lookup = catalogueLookup(cat);
  const chains = stated.map((process) => processChain(lookup, process));
  return builtInProcesses(cat, term).some(
    (builtIn) => COATING_PROCESSES.has(builtIn) && chains.some((chain) => chain.includes(builtIn))
  );
}

/** The candidates that remain under the five steps, and what each step that dropped a term did. */
export function applyProcessRules<T extends { code: string }>(
  cat: Catalogue,
  candidates: readonly T[],
  applied: readonly AppliedProcess[]
): { candidates: T[]; steps: ProcessRuleStep[] } {
  const lookup = catalogueLookup(cat);
  const stated = applied.map((process) => process.code);
  const steps: ProcessRuleStep[] = [];
  let current = [...candidates];

  /** Keep `kept` when it drops some terms and not all. */
  function narrow(rule: ProcessRuleName, kept: T[]): void {
    if (kept.length === 0 || kept.length === current.length) return;
    steps.push({
      rule,
      kept: kept.map((term) => term.code),
      dropped: current.filter((term) => !kept.includes(term)).map((term) => term.code),
    });
    current = kept;
  }

  narrow(
    "carry",
    current.filter((term) => stated.every((process) => canCarry(cat, term.code, process)))
  );

  const deciding = new Map(current.map((term) => [term.code, decidingProcesses(cat, term.code, applied)]));
  const builtIn = current.filter((term) => deciding.get(term.code)!.length > 0);
  if (builtIn.length > 0) {
    narrow("built_in", builtIn);
    const rank = (term: T) =>
      Math.min(
        ...deciding.get(term.code)!.map((process) => treatmentPriority(lookup, process) ?? Number.POSITIVE_INFINITY)
      );
    const best = Math.min(...current.map(rank));
    narrow(
      "table_6",
      current.filter((term) => rank(term) === best)
    );
  } else {
    narrow(
      "coating",
      current.filter((term) => buildsInStatedCoating(cat, term.code, stated))
    );
  }

  narrow(
    "applied_to",
    current.filter((term) => applied.some((process) => isFoodAppliedTo(cat, term.code, process)))
  );

  return { candidates: current, steps };
}

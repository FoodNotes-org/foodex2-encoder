/**
 * Which candidate base terms remain once the processes a description states
 * are taken into account. Code only: EFSA's process tables
 * (rules/efsa-processes.yaml) and the catalogue's implied facets decide.
 *
 * Each stated process comes with the candidate it was applied to, when one
 * is: for "Pork, ground, raw", Mincing was applied to Pig fresh meat.
 *
 * In this order:
 * 1. Carry. A term stays when it can carry each stated process: the process is
 *    built into the term, or the tables do not make it a new food for that
 *    term, so it can be added as a facet, or the term builds in another stated
 *    process that Table 6 ranks higher. Mincing makes a new food of Pig fresh
 *    meat, so that term goes and Pig minced meat stays. When no term can carry
 *    them all, none is dropped.
 * 2. Built in. A term that builds in a stated process is the base over terms
 *    that do not (guidance 5.4.2, 5.14.4), unless Table 22 lists the process
 *    as one that makes no new food. Table 22's exceptions count: they are
 *    judged for the food the term is made from.
 * 3. Table 6. Among several such terms, Table 6's order decides (guidance
 *    3.1.3): fermented before smoked. Step 1 has already dropped a term for
 *    which the tables make the other process a new food, so this step decides
 *    only where they do not.
 * 4. Coating. When step 2 finds no term, a term that builds in a stated
 *    coating is the base: it is the specific group that guidance 3.1.9
 *    (Table 10) asks for before the coating is recorded as an ingredient.
 * 5. Applied to. A term that a stated process was applied to is the base when
 *    the tables class that process as a facet on it: pan-frying on Fresh raw
 *    sausages.
 */

import { Catalogue, DEFAULT_HIERARCHY } from "../catalogue.js";
import { catalogueLookup } from "../rules/catalogue-lookup.js";
import { isTable22Process, judgeTreatment, treatmentPriority } from "../rules/processes.js";
import type { TermLookup } from "../rules/types.js";

const PROCESS_HIERARCHY = "process";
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
export function canCarry(cat: Catalogue, term: string, process: string, stated: readonly string[]): boolean {
  const lookup = catalogueLookup(cat);
  if (buildsInProcess(cat, term, process)) return true;
  if (judgeTreatment(lookup, process, term).kind !== "new_food") return true;
  const rank = treatmentPriority(lookup, process);
  if (rank === null) return false;
  return stated.some((other) => {
    const otherRank = treatmentPriority(lookup, other);
    return other !== process && otherRank !== null && otherRank < rank && buildsInProcess(cat, term, other);
  });
}

/** The built-in processes of a term that a stated process is, or falls under. */
function builtInStated(cat: Catalogue, term: string, stated: readonly string[]): string[] {
  const lookup = catalogueLookup(cat);
  const chains = stated.map((process) => processChain(lookup, process));
  return builtInProcesses(cat, term).filter((builtIn) => chains.some((chain) => chain.includes(builtIn)));
}

/** Step 2 for one term: its built-in stated processes that decide the base. */
export function decidingProcesses(cat: Catalogue, term: string, stated: readonly string[]): string[] {
  const lookup = catalogueLookup(cat);
  return builtInStated(cat, term, stated).filter(
    (process) =>
      !isTable22Process(lookup, process) ||
      judgeTreatment(lookup, process, madeFrom(cat, term)).kind === "new_food"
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
    current.filter((term) => stated.every((process) => canCarry(cat, term.code, process, stated)))
  );

  const deciding = new Map(current.map((term) => [term.code, decidingProcesses(cat, term.code, stated)]));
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
      current.filter((term) =>
        builtInStated(cat, term.code, stated).some((process) => COATING_PROCESSES.has(process))
      )
    );
  }

  narrow(
    "applied_to",
    current.filter((term) =>
      applied.some(
        (process) =>
          process.appliedTo === term.code && judgeTreatment(lookup, process.code, term.code).kind === "facet"
      )
    )
  );

  return { candidates: current, steps };
}

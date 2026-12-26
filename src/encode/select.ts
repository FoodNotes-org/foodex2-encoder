/**
 * Base-term selection from a recall pool.
 *
 * Recall-stage SKOS match is audit only — it does not gate or score here.
 * Classify against the full input. Residuals also see that input.
 *
 * 1. One model pass: fit class per candidate (exact|broad|narrow|related|none).
 *    Beside it, one question per stated process: which candidate denotes the
 *    food the process was applied to (applied-to.ts).
 * 2. Exact and broad terms are shelves, and so is a term a stated process was
 *    applied to. EFSA's process tables then say which of them can be the base
 *    (process-rule.ts). A term that contains another shelf is dropped. Narrow,
 *    related, and none stay on the audit.
 * 3. A generic group the named foods share is the base when the walk already
 *    accepted it: a same-nature mix. A strict majority is enough when every
 *    food outside that group is a minor addition.
 * 4. When more than one shelf remains, the model chooses the term that names
 *    most closely what type of food it is. Only when it gives no usable answer
 *    does fit, then detail level, then the deterministic tie-break decide.
 * 5. pickKind / residual fit is the chosen term's class (exact|broad).
 */

import { Catalogue, DEFAULT_HIERARCHY } from "../catalogue.js";
import { chatJson, defaultModel } from "../llm.js";
import { contentTokens } from "../search/content-match.js";
import { assessSelectClassify, pickProductKind } from "./select-classify.js";
import { appliedProcesses } from "./applied-to.js";
import type { StatedProcess } from "./base-compare.js";
import { COMPOSITE_DISHES } from "./classify-ladder.js";
import { catalogueSenses } from "./definition.js";
import { applyProcessRules, type AppliedProcess, type ProcessRuleStep } from "./process-rule.js";
import type {
  AuditEntry,
  BaseTermCandidate,
  BaseTermRef,
  CandidateFit,
  ScoredCandidate,
  SelectFit,
} from "./types.js";

/** Selectable fit classes, best first. */
export const SELECTABLE_FITS: SelectFit[] = ["exact", "broad"];

/** Fit class → points (higher is better). Used for ranking / audit. */
const FIT_POINTS: Record<CandidateFit, number> = {
  exact: 4,
  broad: 3,
  narrow: 2,
  related: 3,
  none: 0,
};

export function fitPoints(fit: CandidateFit | null | undefined): number {
  return fit === null || fit === undefined ? 0 : FIT_POINTS[fit];
}

/**
 * Bonus for Core (C), Extended (E), and Non-specific (P).
 * Applied only within the same selectable fit class.
 */
export const DETAIL_LEVEL_BONUS = 2;
/**
 * A broad shelf that already carries a process. Once, however many processes
 * it lists. Larger than the detail bonus, so the process stands over core.
 */
export const PROCESS_BONUS = 3;
const DETAIL_LEVELS = ["C", "E", "P"];

function detailLevelBonus(detailLevel: string | null | undefined): number {
  return detailLevel !== null && detailLevel !== undefined && DETAIL_LEVELS.includes(detailLevel)
    ? DETAIL_LEVEL_BONUS
    : 0;
}

/** Scoring rules as recorded on every select_pick audit entry. */
const SCORING_AUDIT = {
  fit: FIT_POINTS,
  selectable: SELECTABLE_FITS,
  detailLevelBonus: DETAIL_LEVEL_BONUS,
  detailLevels: DETAIL_LEVELS,
  detailBonusScope: "within_fit_class",
};

/** Fit points + detail bonus (for audit). Shortlist uses fit class first. */
export function selectScore(
  cat: Catalogue,
  code: string,
  fit: CandidateFit | null | undefined
): { score: number; fitPoints: number; detailLevelBonus: number } {
  const points = fitPoints(fit);
  const bonus = detailLevelBonus(cat.term(code)?.detailLevel ?? null);
  return { score: points + bonus, fitPoints: points, detailLevelBonus: bonus };
}

export interface SelectOptions {
  model?: string;
  /** English name of the country the description comes from. */
  country?: string | null;
  /** The processes the description states, each with the words that state it. */
  statedProcesses?: readonly StatedProcess[];
}

export interface SelectResult {
  /** Full recall pool after select classify (no recall SKOS gate). */
  pool: BaseTermCandidate[];
  scored: ScoredCandidate[];
  pick: BaseTermRef | null;
  /** Winner's fit class; residual routing uses this (no post-pick call). */
  pickKind: SelectFit | null;
  /** The pick is the generic group the named foods share: a same-nature mix. */
  sameNature: boolean;
  /**
   * Named foods outside the shared generic group, kept because each is a minor
   * addition. Residuals record these as ingredients.
   */
  minorFoods?: string[];
  audit: AuditEntry[];
}

function isCoreOrExtended(detailLevel: string | null): boolean {
  return detailLevel === "C" || detailLevel === "E";
}

/** True when the term already carries a process, declared or inherited. */
export function carriesProcess(cat: Catalogue, code: string): boolean {
  return cat.impliedFacets(code).some((facet) => facet.startsWith("F28."));
}

/**
 * Score for choosing among broad shelves: fit, detail level, and one process
 * bonus. An exact match is scored without the process bonus.
 */
export function broadShelfScore(
  cat: Catalogue,
  code: string
): { score: number; fitPoints: number; detailLevelBonus: number; processBonus: number } {
  const points = fitPoints("broad");
  const detail = detailLevelBonus(cat.term(code)?.detailLevel ?? null);
  const process = carriesProcess(cat, code) ? PROCESS_BONUS : 0;
  return {
    score: points + detail + process,
    fitPoints: points,
    detailLevelBonus: detail,
    processBonus: process,
  };
}

/** The nearest generic group above `code` in the exposure hierarchy, or `code` itself when it is generic. */
export function nearestGenericGroup(cat: Catalogue, code: string): string | null {
  const seen = new Set<string>();
  let current: string | null = code;
  while (current !== null && !seen.has(current)) {
    seen.add(current);
    if (cat.term(current)?.detailLevel === "M") return current;
    current = cat.parent(current, DEFAULT_HIERARCHY);
  }
  return null;
}

/** True when every word of the catalogue name appears in the description. */
export function nameStatedIn(name: string, input: string): boolean {
  const nameTokens = contentTokens(name);
  const inputTokens = contentTokens(input);
  if (nameTokens.size === 0) return false;
  for (const token of nameTokens) if (!inputTokens.has(token)) return false;
  return true;
}

export interface SameNatureGroup {
  /** Generic group that contains every stated component, or a strict majority of them. */
  group: string;
  /** Stated components whose own generic group is a different one. */
  outside: string[];
}

/**
 * The generic group of the foods the description names.
 * A food counts when selection called it related and its name is in the
 * description. The group has to be one the walk already called broad. A group
 * that contains only half, or that the walk did not accept, is no result.
 */
export function sameNatureGroup(
  cat: Catalogue,
  input: string,
  candidates: readonly { code: string; name: string; fit: CandidateFit | null }[],
  broadCodes: ReadonlySet<string>
): SameNatureGroup | null {
  const stated = candidates.filter(
    (candidate) => candidate.fit === "related" && nameStatedIn(candidate.name, input)
  );
  if (stated.length < 2) return null;

  const members = new Map<string, string[]>();
  for (const component of stated) {
    const generic = nearestGenericGroup(cat, component.code);
    if (generic === null) continue;
    const list = members.get(generic) ?? [];
    list.push(component.code);
    members.set(generic, list);
  }

  let best: { code: string; members: string[] } | null = null;
  for (const [code, list] of members) {
    if (best === null || list.length > best.members.length) best = { code, members: list };
  }
  if (best === null || best.members.length * 2 <= stated.length) return null;
  if (!broadCodes.has(best.code)) return null;

  return {
    group: best.code,
    outside: stated
      .filter((component) => !best.members.includes(component.code))
      .map((component) => component.code),
  };
}

/** Catalogue term types for composite food: simple and aggregated. */
const COMPOSITE_TERM_TYPES = new Set(["s", "c"]);

/**
 * Composite food includes terms outside the composite-dishes class, such as
 * sausages, sauces and cakes.
 */
export function isCompositeFood(cat: Catalogue, code: string): boolean {
  return (
    COMPOSITE_TERM_TYPES.has(cat.term(code)?.termType ?? "") ||
    cat.isAncestor(COMPOSITE_DISHES, code, DEFAULT_HIERARCHY)
  );
}

/**
 * Whether the same-nature group may be the base. For a mixture of the same
 * nature EFSA does not consider a composite group (guidance 2015, p. 41), so
 * only a shelf that is not composite food and fits exactly keeps it out.
 */
export function sameNatureMayApply(
  cat: Catalogue,
  shelves: readonly { code: string }[],
  byCode: ReadonlyMap<string, CandidateFit>
): boolean {
  return !shelves.some((shelf) => byCode.get(shelf.code) === "exact" && !isCompositeFood(cat, shelf.code));
}

/**
 * When every shelf is broad, composite shelves give way to the others: EFSA
 * proposes a non-composite group as standard for minor ingredients and
 * same-nature mixtures (guidance 2015, p. 41). An exact shelf keeps them all.
 */
export function foodShelvesOverComposite<T extends { code: string }>(
  cat: Catalogue,
  shelves: readonly T[],
  byCode: ReadonlyMap<string, CandidateFit>
): T[] {
  if (shelves.some((shelf) => byCode.get(shelf.code) !== "broad")) return [...shelves];
  const foods = shelves.filter((shelf) => !isCompositeFood(cat, shelf.code));
  return foods.length > 0 ? foods : [...shelves];
}

export function systemMinorAddition(): string {
  return `You are an expert in food classification for dietary exposure assessment.

The description of a food product names several foods. The food product will be recorded either as the foods it mainly consists of, with minor additions, or as a combination of all the foods it names. Your task is to judge, for each food in \`foods\`, whether it is a minor addition or one of the foods the product mainly consists of.

Given:
- \`description\`: the food product.
- \`country\`: the place whose food nomenclature \`description\` uses. Read \`description\` as understood there.
- \`foods\`: some of the foods named in \`description\`.

Reply with JSON only, one entry per food in \`foods\`:
{"foods":[{"name":"<name>","minor":true|false}]}

${catalogueSenses()}
`;
}

/** Each asked food with the reply's judgement; null when the reply leaves it out. */
export function parseMinorAdditions(
  content: unknown,
  foods: readonly string[]
): { name: string; minor: boolean | null }[] {
  const list =
    content !== null && typeof content === "object" && Array.isArray((content as { foods?: unknown }).foods)
      ? ((content as { foods: unknown[] }).foods as { name?: unknown; minor?: unknown }[])
      : [];
  return foods.map((name) => {
    const entry = list.find((item) => item !== null && typeof item === "object" && item.name === name);
    return { name, minor: typeof entry?.minor === "boolean" ? entry.minor : null };
  });
}

function descendantsInSet(
  cat: Catalogue,
  code: string,
  codes: Set<string>
): string[] {
  const out: string[] = [];
  for (const other of codes) {
    if (other !== code && cat.isAncestor(code, other, DEFAULT_HIERARCHY)) {
      out.push(other);
    }
  }
  return out;
}

/** The terms in `pool` that contain no other term in `pool`. */
export function narrowestTerms(
  cat: Catalogue,
  pool: readonly BaseTermCandidate[]
): BaseTermCandidate[] {
  const codes = new Set(pool.map((c) => c.code));
  return pool.filter((c) => descendantsInSet(cat, c.code, codes).length === 0);
}

export interface Shelves {
  /** The terms the base is chosen from. */
  shelves: BaseTermCandidate[];
  /**
   * The fit class of each term, as the choice uses it: the membership pass's
   * answer, and broad for a term a stated process was applied to that the
   * pass did not accept. Such a term with the process as a facet describes
   * the food, so the term contains it.
   */
  fits: Map<string, CandidateFit>;
  /** Accepted hierarchy terms left out because another term was accepted too. */
  hierarchyHeldBack: string[];
  /** What each process rule that dropped a term kept and dropped. */
  processSteps: ProcessRuleStep[];
}

/**
 * The shelves: exact and broad candidates and the candidates a stated process
 * was applied to, without held-back hierarchy terms; then the terms that
 * remain under the process rules; then without a term that contains another.
 */
export function shelfCandidates(
  cat: Catalogue,
  pool: readonly BaseTermCandidate[],
  byCode: ReadonlyMap<string, CandidateFit>,
  applied: readonly AppliedProcess[] = []
): Shelves {
  const fits = new Map(byCode);
  const isShelf = (code: string) => (SELECTABLE_FITS as CandidateFit[]).includes(fits.get(code) ?? "none");
  const inPool = new Set(pool.map((candidate) => candidate.code));
  for (const process of applied) {
    const target = process.appliedTo;
    if (target !== null && inPool.has(target) && !isShelf(target)) fits.set(target, "broad");
  }
  const hierarchyHeldBack = hierarchyTermsHeldBack(cat, fits, [...pool]);
  const held = new Set(hierarchyHeldBack);
  const accepted = pool.filter((candidate) => isShelf(candidate.code) && !held.has(candidate.code));
  const ruled = applyProcessRules(cat, accepted, applied);
  return {
    shelves: narrowestTerms(cat, ruled.candidates),
    fits,
    hierarchyHeldBack,
    processSteps: ruled.steps,
  };
}

/** Prefer exact, else broad. Empty if neither present. */
export function selectableFitTier(
  byCode: Map<string, CandidateFit>,
  pool: BaseTermCandidate[]
): { fit: SelectFit; codes: Set<string> } | null {
  for (const fit of SELECTABLE_FITS) {
    const codes = new Set(
      pool.filter((c) => (byCode.get(c.code) ?? "none") === fit).map((c) => c.code)
    );
    if (codes.size > 0) return { fit, codes };
  }
  return null;
}

/**
 * Accepted hierarchy terms (detail level H) to leave out because a term of any
 * other detail level was accepted too. Empty when only hierarchy terms fit.
 */
export function hierarchyTermsHeldBack(
  cat: Catalogue,
  byCode: Map<string, CandidateFit>,
  pool: BaseTermCandidate[]
): string[] {
  const accepted = pool.filter((c) =>
    (SELECTABLE_FITS as CandidateFit[]).includes(byCode.get(c.code) ?? "none")
  );
  const isHierarchy = (code: string) => cat.term(code)?.detailLevel === "H";
  if (accepted.every((c) => isHierarchy(c.code))) return [];
  return accepted.filter((c) => isHierarchy(c.code)).map((c) => c.code);
}

/** Lower rank is better. Compared only among score-tied candidates. */
export function tieBreakRank(
  cat: Catalogue,
  candidate: BaseTermCandidate,
  shortlistCodes: Set<string>
): {
  rank: [number, number, number, string];
  moreSpecific: boolean;
  nonSpecific: boolean;
  coreOrExtended: boolean;
} {
  const term = cat.term(candidate.code);
  const detailLevel = term?.detailLevel ?? null;
  const moreSpecific =
    descendantsInSet(cat, candidate.code, shortlistCodes).length === 0;
  const nonSpecific = detailLevel === "P";
  const coreOrExtended = isCoreOrExtended(detailLevel);
  return {
    rank: [
      moreSpecific ? 0 : 1,
      nonSpecific ? 0 : 1,
      coreOrExtended ? 0 : 1,
      candidate.code,
    ],
    moreSpecific,
    nonSpecific,
    coreOrExtended,
  };
}

function compareTieBreak(
  a: [number, number, number, string],
  b: [number, number, number, string]
): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  if (a[2] !== b[2]) return a[2] - b[2];
  return a[3].localeCompare(b[3]);
}

function toScored(
  cat: Catalogue,
  candidate: BaseTermCandidate,
  fit: CandidateFit | null,
  shortlisted: boolean,
  shortlistCodes: Set<string>,
  scoreParts: {
    score: number;
    fitPoints: number;
    detailLevelBonus: number;
    processBonus?: number;
  }
): ScoredCandidate {
  const term = cat.term(candidate.code);
  const detailLevel = term?.detailLevel ?? null;
  const tb = tieBreakRank(cat, candidate, shortlistCodes);
  return {
    code: candidate.code,
    name: candidate.name,
    match: candidate.match,
    detailLevel,
    fit,
    score: scoreParts.score,
    fitPoints: scoreParts.fitPoints,
    detailLevelBonus: scoreParts.detailLevelBonus,
    ...(scoreParts.processBonus !== undefined ? { processBonus: scoreParts.processBonus } : {}),
    shortlisted,
    ...(shortlisted
      ? {
          tieBreak: {
            moreSpecific: tb.moreSpecific,
            nonSpecific: tb.nonSpecific,
            coreOrExtended: tb.coreOrExtended,
          },
        }
      : {}),
  };
}

export async function scoreTraversalCandidates(
  input: string,
  candidates: BaseTermCandidate[],
  options: SelectOptions = {}
): Promise<SelectResult> {
  const cat = Catalogue.load();
  const audit: AuditEntry[] = [];

  audit.push({
    step: "select_start",
    detail: {
      input,
      candidateCount: candidates.length,
    },
  });

  const pool = candidates;

  if (pool.length === 0) {
    return {
      pool,
      scored: [],
      pick: null,
      pickKind: null,
      sameNature: false,
      audit,
    };
  }

  // The applied-to question reads the description in its country's food
  // nomenclature. Without a country it is not asked and the process rules
  // drop nothing.
  const country = options.country?.trim() ?? "";
  const stated = country === "" ? [] : (options.statedProcesses ?? []);
  const [assessed, applied] = await Promise.all([
    assessSelectClassify(input, pool, options),
    appliedProcesses(input, country, stated, pool, options.model?.trim() || undefined),
  ]);
  audit.push(...assessed.audit);
  const byCode = assessed.byCode;
  if (applied.length > 0) {
    audit.push({
      step: "select_applied_to",
      detail: {
        processes: applied.map((process, index) => ({
          code: process.code,
          name: cat.term(process.code)?.name ?? process.code,
          phrase: stated[index]?.phrase ?? null,
          appliedTo: process.appliedTo,
          appliedToName: process.appliedTo === null ? null : (cat.term(process.appliedTo)?.name ?? null),
        })),
      },
    });
  }

  const scores = new Map(
    pool.map((c) => {
      const fit = byCode.get(c.code) ?? "none";
      return [c.code, selectScore(cat, c.code, fit)] as const;
    })
  );

  const { shelves, fits, hierarchyHeldBack, processSteps } = shelfCandidates(cat, pool, byCode, applied);
  if (processSteps.length > 0) {
    audit.push({ step: "select_process_rules", detail: { steps: processSteps } });
  }
  if (shelves.length === 0) {
    const scored = pool
      .map((candidate) =>
        toScored(
          cat,
          candidate,
          byCode.get(candidate.code) ?? "none",
          false,
          new Set(),
          scores.get(candidate.code)!
        )
      )
      .sort((a, b) => {
        const af = a.fitPoints ?? 0;
        const bf = b.fitPoints ?? 0;
        if (bf !== af) return bf - af;
        return a.code.localeCompare(b.code);
      });
    audit.push({
      step: "select_pick",
      detail: {
        reason: "no_exact_or_broad",
        scoring: SCORING_AUDIT,
        pick: null,
        scored,
      },
    });
    return { pool, scored, pick: null, pickKind: null, sameNature: false, audit };
  }

  let shortlistCodes = new Set<string>();
  let shortlist: BaseTermCandidate[] = [];
  let maxScore = 0;
  let parentPickVia: "model" | "tie_break" | "narrowest" | "same_nature" | "over_composite" | null = null;
  let shelfPool: BaseTermCandidate[] | null = null;
  let minorFoods: string[] | undefined;
  let winningFit: SelectFit = (fits.get(shelves[0]!.code) ?? "broad") as SelectFit;

  const sameNature =
    sameNatureMayApply(cat, shelves, fits)
      ? sameNatureGroup(
          cat,
          input,
          pool.map((candidate) => ({
            code: candidate.code,
            name: candidate.name,
            fit: byCode.get(candidate.code) ?? null,
          })),
          new Set(
            pool.filter((candidate) => candidate.match === "broad").map((candidate) => candidate.code)
          )
        )
      : null;
  let sameNaturePick: BaseTermCandidate | null = null;
  if (sameNature !== null) {
    const group = pool.find((candidate) => candidate.code === sameNature.group) ?? null;
    const outside = sameNature.outside.flatMap((code) => {
      const name = pool.find((candidate) => candidate.code === code)?.name;
      return name === undefined ? [] : [name];
    });
    if (group !== null && outside.length === 0) {
      sameNaturePick = group;
    } else if (group !== null && outside.length > 0) {
      const country = options.country?.trim() ?? "";
      const answered = await chatJson({
        model: options.model?.trim() || defaultModel(),
        system: systemMinorAddition(),
        user: JSON.stringify(
          { description: input, ...(country !== "" ? { country } : {}), foods: outside },
          null,
          2
        ),
      });
      const judged = parseMinorAdditions(answered.content, outside);
      const minor = judged.every((food) => food.minor === true);
      audit.push({
        step: "select_minor_addition",
        detail: {
          group: group.code,
          name: group.name,
          foods: judged,
          minor,
          model: answered.model,
        },
      });
      if (minor) {
        sameNaturePick = group;
        minorFoods = outside;
      }
    }
  }

  function take(candidate: BaseTermCandidate, via: typeof parentPickVia): void {
    shortlistCodes = new Set([candidate.code]);
    shortlist = [candidate];
    maxScore = scores.get(candidate.code)!.score;
    shelfPool = shelves;
    parentPickVia = via;
    winningFit = (fits.get(candidate.code) ?? "broad") as SelectFit;
  }

  if (sameNaturePick !== null) {
    take(sameNaturePick, "same_nature");
    audit.push({
      step: "select_same_nature",
      detail: {
        group: sameNaturePick.code,
        name: sameNaturePick.name,
        ...(minorFoods !== undefined ? { minorFoods } : {}),
      },
    });
  } else if (shelves.length === 1) {
    take(shelves[0]!, null);
  } else {
    shelfPool = shelves;
    const kindShelves = foodShelvesOverComposite(cat, shelves, fits);
    if (kindShelves.length < shelves.length) {
      audit.push({
        step: "select_over_composite",
        detail: {
          kept: kindShelves.map((c) => c.code),
          dropped: shelves.filter((c) => !kindShelves.includes(c)).map((c) => c.code),
        },
      });
    }
    const kindPick =
      kindShelves.length === 1 ? null : await pickProductKind(input, kindShelves, options);
    if (kindPick !== null) audit.push(...kindPick.audit);
    const chosen =
      kindPick === null
        ? kindShelves[0]!
        : kindPick.code !== null
          ? kindShelves.find((c) => c.code === kindPick.code) ?? null
          : null;
    if (chosen !== null) {
      take(chosen, kindPick === null ? "over_composite" : "model");
    } else {
      const kindCodes = new Set(kindShelves.map((c) => c.code));
      const ranked = [...kindShelves].sort((a, b) => {
        const delta = (scores.get(b.code)?.score ?? 0) - (scores.get(a.code)?.score ?? 0);
        if (delta !== 0) return delta;
        return compareTieBreak(tieBreakRank(cat, a, kindCodes).rank, tieBreakRank(cat, b, kindCodes).rank);
      });
      const top = ranked[0]!;
      shortlistCodes = new Set(
        ranked.filter((c) => scores.get(c.code)!.score === scores.get(top.code)!.score).map((c) => c.code)
      );
      shortlist = ranked.filter((c) => shortlistCodes.has(c.code));
      maxScore = scores.get(top.code)!.score;
      parentPickVia = "tie_break";
      winningFit = (fits.get(shortlist[0]!.code) ?? "broad") as SelectFit;
    }
  }

  const pickCandidate = shortlist[0] ?? null;

  const scored = pool
    .map((candidate) =>
      toScored(
        cat,
        candidate,
        byCode.get(candidate.code) ?? "none",
        shortlistCodes.has(candidate.code),
        shortlistCodes,
        scores.get(candidate.code)!
      )
    )
    .sort((a, b) => {
      const af = a.fitPoints ?? 0;
      const bf = b.fitPoints ?? 0;
      if (bf !== af) return bf - af;
      const ds = (b.score ?? 0) - (a.score ?? 0);
      if (ds !== 0) return ds;
      return a.code.localeCompare(b.code);
    });

  const pick =
    pickCandidate === null
      ? null
      : { code: pickCandidate.code, name: pickCandidate.name };

  audit.push({
    step: "select_pick",
    detail: {
      scoring: SCORING_AUDIT,
      winningFit,
      ...(hierarchyHeldBack.length > 0 ? { hierarchyHeldBack } : {}),
      maxScore,
      tierSize: shelves.length,
      ...(shelfPool !== null
        ? {
            shelfPickPool: shelfPool.map((c) => ({
              code: c.code,
              name: c.name,
              detailLevel: cat.term(c.code)?.detailLevel ?? null,
            })),
          }
        : {}),
      ...(parentPickVia !== null ? { parentPickVia } : {}),
      shortlist: shortlist.map((c) => ({ code: c.code, name: c.name })),
      tieBreakOrder: [
        "more_specific",
        "non_specific",
        "core_or_extended",
        "code",
      ],
      pick,
      scored,
    },
  });

  return {
    pool,
    scored,
    pick,
    pickKind: pick === null ? null : winningFit,
    sameNature: sameNaturePick !== null,
    ...(minorFoods !== undefined ? { minorFoods } : {}),
    audit,
  };
}

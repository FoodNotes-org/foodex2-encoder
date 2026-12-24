/**
 * Source facet (F01) as a walk of the natural-source tree.
 *
 * Name search only chooses where the walk enters. An exact child is the
 * source. When no child is exact, a broad child is opened. When no child is
 * exact or broad, the broad group we are standing in is the source.
 */

import { chatJson } from "../llm.js";
import { Catalogue } from "../catalogue.js";
import { impliedRelation } from "../rules/index.js";
import { catalogueLookup } from "../rules/catalogue-lookup.js";
import { searchTerms } from "../search/lexical.js";
import { vectorIndexAvailable, vectorSearchBase } from "../search/vector.js";
import { parseClassifications } from "./answers.js";
import { LADDER_LABELS } from "./classify-ladder.js";
import { consumptionSource } from "./consumption-domain.js";
import { catalogueSenses } from "./definition.js";
import { genusScope } from "./scope-note.js";
import type { FacetDescriptorRef } from "./types.js";
import type { LadderLabel } from "./types.js";

const SOURCE = "source";
const F01 = "F01";
const BATCH = 40;
const CLIMB_LIMIT = 6;

export type SourceVisit = "root" | "seed" | "broad";

/**
 * What one level of the source walk does with the ladder.
 * `nodeIsBroad` is true when this group was reached because it is a hypernym
 * of the organism, including a name-search entry that was judged broad.
 */
export function chooseSourceLevel(
  visit: SourceVisit,
  nodeIsBroad: boolean,
  children: ReadonlyArray<{ code: string; match: LadderLabel }>
): { exact: string[]; descend: string[]; useNode: boolean } {
  const exact = children.filter((child) => child.match === "exact").map((child) => child.code);
  if (exact.length > 0) return { exact, descend: [], useNode: false };
  const descend = children.filter((child) => child.match === "broad").map((child) => child.code);
  if (descend.length > 0) return { exact: [], descend, useNode: false };
  return { exact: [], descend: [], useNode: visit !== "root" && nodeIsBroad };
}

/**
 * With a genus, `lookingFor` is read within the class already chosen for the
 * food: it names a source narrower than that class's own only where it states
 * what distinguishes it.
 */
export function systemSourceMatch(withGenus = false): string {
  return `You are an expert in food classification.

Your task is to match the food source that a food description names against source terms in a food catalogue, for use in dietary exposure assessment.

You are given:
- \`lookingFor\`: words from a food description that may name a food source, possibly as part of the food's name.
- \`description\`: the food description that contains \`lookingFor\`.
- \`country\`: the country from which the food description is reported.${
    withGenus
      ? "\n- `genus`: the class already chosen for the described food, with its `name`, its `scope` note and its `source`, the source the catalogue gives for the whole class."
      : ""
  }
- \`terms\`: the source terms to judge. Each has a \`code\` and a \`name\`. A term that has children also has \`directSubcategories\`. A term that has a scope note also has \`note\`.
- \`parent\`: the source group these terms sit under.

Compare the source that \`lookingFor\` names with the class the term denotes. Use the term's name and, when present, its \`directSubcategories\` and its \`note\`.
${
  withGenus
    ? "\n`lookingFor` names a source narrower than the genus's `source` only where it states what distinguishes that source within it. Otherwise the source it names is the genus's `source`.\n"
    : ""
}
For each term, assign one match.
- exact: in the nomenclature of \`country\`, the source \`lookingFor\` names is this term and no source outside it
- broad: in that nomenclature, this term contains every source \`lookingFor\` can name, and it contains other sources too
- narrow: in that nomenclature, \`lookingFor\` can name this term, and it can also name a source outside this term
- related: associated, and neither is a hypernym or a hyponym of the other
- none: none of the above

Reply with JSON only:
{"classifications":[{"code":"<code>","match":"exact|broad|narrow|related|none"}, ...]}

${catalogueSenses()}
`;
}

function sourceChildren(cat: Catalogue, parent: string): string[] {
  return cat.children(parent, SOURCE).filter((code) => !cat.isDeprecated(code));
}

/** The kinds below a source that can be the source of a food. */
function foodSourceChildren(cat: Catalogue, parent: string): string[] {
  return sourceChildren(cat, parent).filter((code) => consumptionSource(cat.impliedFacets(code)));
}

type ChildrenOf = (cat: Catalogue, parent: string) => string[];

function termView(
  cat: Catalogue,
  code: string,
  childrenOf: ChildrenOf = sourceChildren
): Record<string, unknown> {
  const term = cat.term(code);
  const children = childrenOf(cat, code).map((child) => cat.term(child)?.name ?? child);
  const note = term?.scopeNote?.trim() ?? "";
  return {
    code,
    name: term?.name ?? code,
    ...(children.length > 0 ? { directSubcategories: children.slice(0, 40) } : {}),
    ...(note !== "" ? { note } : {}),
  };
}

function lexicalSourceHits(phrase: string): string[] {
  const text = phrase.trim().toLowerCase();
  if (text === "") return [];
  return searchTerms(text, { limit: 20, descriptorsOnly: true, facetCategory: F01 }).map(
    (hit) => hit.code
  );
}

async function embeddingSourceHits(cat: Catalogue, phrase: string): Promise<string[]> {
  if (!vectorIndexAvailable("base")) return [];
  const hits = await vectorSearchBase(phrase, 8);
  return hits.map((hit) => hit.code).filter((code) => cat.belongsTo(code, SOURCE));
}

function recordable(cat: Catalogue, code: string, implied: Set<string>): boolean {
  if (!cat.belongsTo(code, SOURCE) || !cat.isReportable(code, SOURCE) || cat.isDeprecated(code)) {
    return false;
  }
  const relation = impliedRelation(catalogueLookup(cat), F01, code, [...implied]);
  return relation === "none" || relation === "narrower";
}

/** The class already chosen for the food, as the match prompt is given it. */
interface SourceGenus {
  name: string;
  scope: string;
  /** The source the catalogue implies for the whole class. */
  source: string;
}

async function matchSourceTerms(
  cat: Catalogue,
  model: string,
  system: string,
  lookingFor: string,
  description: string,
  parentName: string,
  codes: string[],
  country: string | null,
  within?: { genus?: SourceGenus; childrenOf: ChildrenOf }
): Promise<Map<string, LadderLabel>> {
  const out = new Map<string, LadderLabel>();
  const batches: string[][] = [];
  for (let i = 0; i < codes.length; i += BATCH) batches.push(codes.slice(i, i + BATCH));
  const parts = await Promise.all(
    batches.map(async (batch) => {
      const allowed = new Set(batch);
      const replied = await chatJson({
        model,
        system,
        user: JSON.stringify(
          {
            lookingFor,
            description,
            ...(country !== null && country !== "" ? { country } : {}),
            ...(within?.genus !== undefined ? { genus: within.genus } : {}),
            parent: parentName,
            terms: batch.map((code) => termView(cat, code, within?.childrenOf)),
          },
          null,
          2
        ),
      });
      return parseClassifications(replied.content, allowed, "match", LADDER_LABELS);
    })
  );
  for (const part of parts) {
    if (part === null) continue;
    for (const [code, match] of part) out.set(code, match);
  }
  return out;
}

function facetOf(cat: Catalogue, code: string): FacetDescriptorRef {
  return { header: F01, code, name: cat.term(code)?.name ?? code };
}

/**
 * Walk the source tree for the organism `phrase` names.
 * Name and embedding hits are entries into the tree, not the choice.
 */
export async function resolveSourceWalk(
  cat: Catalogue,
  phrase: string,
  options: {
    model: string;
    country: string | null;
    implied: Set<string>;
    /** The food description `phrase` comes from. */
    description: string;
  }
): Promise<{
  facet: FacetDescriptorRef | null;
  /** exact: the walk found the organism; broad: it stopped on a group that contains it. */
  match: "exact" | "broad" | null;
  /** Some term was judged to contain or be the organism. */
  branchEntered: boolean;
  detail: Record<string, unknown>;
}> {
  const steps: Record<string, unknown>[] = [];
  const recall = [
    ...new Set([...lexicalSourceHits(phrase), ...(await embeddingSourceHits(cat, phrase))]),
  ].filter((code) => cat.belongsTo(code, SOURCE));
  const system = systemSourceMatch();
  const visited = new Set<string>();
  let exact: string | null = null;
  let ambiguous = false;
  const fallbacks: string[] = [];

  const queue: Array<{ code: string; visit: SourceVisit }> = [];
  let current: string | null = null;
  for (const hit of recall) {
    current = cat.parent(hit, SOURCE) ?? hit;
    for (let step = 0; step < CLIMB_LIMIT && current !== null && exact === null && !ambiguous; step++) {
      if (visited.has(current)) break;
      visited.add(current);
      const match = (await matchSourceTerms(
        cat,
        options.model,
        system,
        phrase,
        options.description,
        cat.parent(current, SOURCE) === null
          ? "Natural sources"
          : (cat.term(cat.parent(current, SOURCE)!)?.name ?? "Natural sources"),
        [current],
        options.country
      )).get(current) ?? "none";
      steps.push({ via: "seed", code: current, name: cat.term(current)?.name ?? current, match });
      if (match === "exact" && recordable(cat, current, options.implied)) {
        exact = current;
        break;
      }
      if (match === "broad") {
        queue.push({ code: current, visit: "broad" });
        break;
      }
      if (match !== "narrow") break;
      current = cat.parent(current, SOURCE);
    }
  }

  if (exact === null && !ambiguous && queue.length === 0) {
    for (const root of sourceChildren(cat, "root")) queue.push({ code: root, visit: "root" });
  }

  while (queue.length > 0 && exact === null && !ambiguous) {
    const wave = queue.splice(0, 4);
    const judged = await Promise.all(
      wave.map(async (node) => {
        if (visited.has(node.code) && node.visit !== "broad") return null;
        visited.add(node.code);
        const children = sourceChildren(cat, node.code);
        const labels = await matchSourceTerms(
          cat,
          options.model,
          system,
          phrase,
          options.description,
          cat.term(node.code)?.name ?? node.code,
          children,
          options.country
        );
        steps.push({
          via: "children",
          parent: node.code,
          name: cat.term(node.code)?.name ?? node.code,
          classifications: children.map((code) => ({
            code,
            name: cat.term(code)?.name ?? code,
            match: labels.get(code) ?? "none",
          })),
        });
        return {
          node,
          choice: chooseSourceLevel(
            node.visit,
            node.visit === "broad",
            children.map((code) => ({ code, match: labels.get(code) ?? "none" }))
          ),
        };
      })
    );
    const next: Array<{ code: string; visit: SourceVisit }> = [];
    for (const item of judged) {
      if (item === null) continue;
      const { exact: exacts, descend, useNode } = item.choice;
      if (exacts.length === 1 && recordable(cat, exacts[0]!, options.implied)) exact = exacts[0]!;
      else if (exacts.length > 1) ambiguous = true;
      else if (useNode && recordable(cat, item.node.code, options.implied)) fallbacks.push(item.node.code);
      else for (const child of descend) next.push({ code: child, visit: "broad" });
    }
    if (exact !== null || ambiguous) break;
    queue.push(...next);
  }

  const chosen = exact ?? (ambiguous ? null : deepest(cat, fallbacks));
  const facet = chosen !== null && recordable(cat, chosen, options.implied) ? facetOf(cat, chosen) : null;
  const match = facet === null ? null : facet.code === exact ? "exact" : "broad";
  const branchEntered = steps.some(
    (step) =>
      step.match === "exact" ||
      step.match === "broad" ||
      (Array.isArray(step.classifications) &&
        (step.classifications as Array<{ match?: unknown }>).some(
          (c) => c.match === "exact" || c.match === "broad"
        ))
  );
  return {
    facet,
    match,
    branchEntered,
    detail: {
      phrase,
      via: "source_walk",
      header: F01,
      recall,
      resolved: facet?.code ?? null,
      ...(facet !== null ? { name: facet.name, match } : {}),
      ...(ambiguous ? { ambiguousExact: true } : {}),
      branchEntered,
      steps,
    },
  };
}

/**
 * Among the children of a commodity's implied source: one exact organism is
 * the source. Several exact matches are no choice. Broad children are opened,
 * not taken in list order.
 */
export function chooseCommoditySourceLevel(
  children: ReadonlyArray<{ code: string; match: LadderLabel }>
): { exact: string | null; descend: string[]; ambiguous: boolean } {
  const exact = children.filter((child) => child.match === "exact").map((child) => child.code);
  if (exact.length === 1) return { exact: exact[0]!, descend: [], ambiguous: false };
  if (exact.length > 1) return { exact: null, descend: [], ambiguous: true };
  return {
    exact: null,
    descend: children.filter((child) => child.match === "broad").map((child) => child.code),
    ambiguous: false,
  };
}

export function systemCommoditySource(): string {
  return `You are an expert in food classification.

Your task is to match an organism or other source against source terms in a food catalogue.

You are given:
- \`lookingFor\`: a food.
- \`country\`: the place whose food nomenclature \`lookingFor\` uses. Read \`lookingFor\` as understood there.
- \`parent\`: the source group these terms sit under.
- \`terms\`: the source terms to judge. Each has a \`code\` and a \`name\`. A term that has children also has \`directSubcategories\`. A term that has a scope note also has \`note\`.

Compare the organism \`lookingFor\` is from with the class the term denotes. Use the term's name and, when present, its \`directSubcategories\` and its \`note\`.

For each term, assign one match:
- exact: the term is that organism
- broad: the term is a broader class than that organism
- narrow: the term is a narrower class than that organism
- related: associated, and neither is a broader or a narrower class
- none: none of the above

Reply with JSON only:
{"classifications":[{"code":"<code>","match":"exact|broad|narrow|related|none"}, ...]}

${catalogueSenses()}
`;
}

const COMMODITY_SOURCE_DEPTH = 4;

/**
 * The organism a single source commodity is from, when a child of the animal
 * or plant that commodity implies matches more tightly. The implied source
 * itself is not returned.
 */
export async function matchCommoditySource(
  cat: Catalogue,
  phrase: string,
  impliedSource: string,
  options: { model: string; country: string | null }
): Promise<{ facet: FacetDescriptorRef | null; detail: Record<string, unknown> }> {
  const steps: Record<string, unknown>[] = [];
  const system = systemCommoditySource();
  const visited = new Set<string>();
  const broadNodes: string[] = [];
  let exact: string | null = null;
  let ambiguous = false;
  let queue = [impliedSource];

  for (let depth = 0; depth < COMMODITY_SOURCE_DEPTH && queue.length > 0 && exact === null && !ambiguous; depth++) {
    const wave = queue;
    queue = [];
    for (const parent of wave) {
      if (visited.has(parent) || exact !== null || ambiguous) continue;
      visited.add(parent);
      const kids = sourceChildren(cat, parent);
      if (kids.length === 0) continue;
      const allowed = new Set(kids);
      const replied = await chatJson({
        model: options.model,
        system,
        user: JSON.stringify(
          {
            lookingFor: phrase,
            ...(options.country !== null ? { country: options.country } : {}),
            parent: cat.term(parent)?.name ?? parent,
            terms: kids.map((code) => termView(cat, code)),
          },
          null,
          2
        ),
      });
      const labels = parseClassifications(replied.content, allowed, "match", LADDER_LABELS);
      const judged = kids.map((code) => ({
        code,
        match: labels?.get(code) ?? "none",
      }));
      steps.push({
        parent,
        name: cat.term(parent)?.name ?? parent,
        classifications: judged.map((child) => ({
          ...child,
          name: cat.term(child.code)?.name ?? child.code,
        })),
      });
      const choice = chooseCommoditySourceLevel(judged);
      if (choice.ambiguous) ambiguous = true;
      else if (choice.exact !== null) exact = choice.exact;
      else {
        broadNodes.push(...choice.descend);
        queue.push(...choice.descend);
      }
    }
  }

  const chosen = exact ?? (ambiguous ? null : deepest(cat, broadNodes));
  const facet = chosen !== null ? facetOf(cat, chosen) : null;
  return {
    facet,
    detail: {
      phrase,
      impliedSource,
      via: "commodity_source",
      resolved: facet?.code ?? null,
      ...(facet !== null ? { name: facet.name } : {}),
      ...(ambiguous ? { ambiguousExact: true } : {}),
      steps,
    },
  };
}

/**
 * True when `kind` is the source the base term implies plus descriptors the
 * base term implies too, so it says nothing the base term does not. Sheep
 * under 1 year is Sheep with the age class that Lamb fresh meat implies.
 */
export function kindSaidByBase(cat: Catalogue, kind: string, baseCode: string): boolean {
  const base = new Set(cat.impliedFacets(baseCode));
  const own = cat.impliedFacets(kind).filter((key) => !key.startsWith("F02."));
  const sources = own.filter((key) => key.startsWith(`${F01}.`));
  const added = own.filter((key) => !key.startsWith(`${F01}.`));
  return (
    sources.length > 0 &&
    sources.every((key) => base.has(key)) &&
    added.length > 0 &&
    added.every((key) => base.has(key))
  );
}

/**
 * The source a raw commodity's description names below the source its base
 * term implies (EFSA 2015, 5.11: a restriction of the implicit source). The
 * whole description is judged once, within the base term. A kind that is the
 * source of no food is not offered. One exact kind is the source; when none is
 * exact, the deepest kind that contains it. Null when the description names
 * nothing narrower, or only what the base term already says.
 */
export async function narrowImpliedSource(
  cat: Catalogue,
  description: string,
  baseCode: string,
  impliedSource: string,
  options: { model: string; country: string | null }
): Promise<{
  facet: FacetDescriptorRef | null;
  match: "exact" | "broad" | null;
  detail: Record<string, unknown>;
}> {
  const steps: Record<string, unknown>[] = [];
  const system = systemSourceMatch(true);
  const within = {
    genus: {
      name: cat.term(baseCode)?.name ?? baseCode,
      scope: genusScope(cat.term(baseCode)?.scopeNote),
      source: cat.term(impliedSource)?.name ?? impliedSource,
    },
    childrenOf: foodSourceChildren,
  };
  const implied = new Set(cat.impliedFacets(baseCode));
  const visited = new Set<string>();
  const broadNodes: string[] = [];
  let exact: string | null = null;
  let ambiguous = false;
  let queue = [impliedSource];

  for (let depth = 0; depth < COMMODITY_SOURCE_DEPTH && queue.length > 0 && exact === null && !ambiguous; depth++) {
    const wave = queue;
    queue = [];
    for (const parent of wave) {
      if (visited.has(parent) || exact !== null || ambiguous) continue;
      visited.add(parent);
      const kids = foodSourceChildren(cat, parent);
      if (kids.length === 0) continue;
      const labels = await matchSourceTerms(
        cat,
        options.model,
        system,
        description,
        description,
        cat.term(parent)?.name ?? parent,
        kids,
        options.country,
        within
      );
      const judged = kids.map((code) => ({ code, match: labels.get(code) ?? "none" }));
      steps.push({
        parent,
        name: cat.term(parent)?.name ?? parent,
        classifications: judged.map((child) => ({
          ...child,
          name: cat.term(child.code)?.name ?? child.code,
        })),
      });
      const choice = chooseCommoditySourceLevel(judged);
      if (choice.ambiguous) ambiguous = true;
      else if (choice.exact !== null) exact = choice.exact;
      else {
        broadNodes.push(...choice.descend);
        queue.push(...choice.descend);
      }
    }
  }

  const found = exact ?? (ambiguous ? null : deepest(cat, broadNodes));
  const saidByBase = found !== null && kindSaidByBase(cat, found, baseCode);
  const facet =
    found !== null && !saidByBase && recordable(cat, found, implied) ? facetOf(cat, found) : null;
  const match = facet === null ? null : facet.code === exact ? "exact" : "broad";
  return {
    facet,
    match,
    detail: {
      description,
      impliedSource,
      via: "implied_source_walk",
      header: F01,
      resolved: facet?.code ?? null,
      ...(facet !== null ? { name: facet.name, match } : {}),
      ...(found !== null && facet === null ? { found, ...(saidByBase ? { saidByBase: true } : {}) } : {}),
      ...(ambiguous ? { ambiguousExact: true } : {}),
      steps,
    },
  };
}

/**
 * Whether the source `phrase` names is the source the base term implies and
 * nothing narrower, so the phrase adds no source to what the base term says.
 */
export async function namesImpliedSource(
  cat: Catalogue,
  phrase: string,
  description: string,
  impliedSource: string,
  options: { model: string; country: string | null }
): Promise<{ names: boolean; detail: Record<string, unknown> }> {
  const parent = cat.parent(impliedSource, SOURCE);
  const labels = await matchSourceTerms(
    cat,
    options.model,
    systemSourceMatch(),
    phrase,
    description,
    parent === null ? "" : cat.term(parent)?.name ?? parent,
    [impliedSource],
    options.country,
    { childrenOf: foodSourceChildren }
  );
  const match = labels.get(impliedSource) ?? "none";
  return {
    names: match === "exact",
    detail: {
      via: "implied_source_named",
      phrase,
      impliedSource,
      name: cat.term(impliedSource)?.name ?? impliedSource,
      match,
    },
  };
}

function deepest(cat: Catalogue, codes: string[]): string | null {
  let best: string | null = null;
  let depth = -1;
  const seen = new Set<string>();
  for (const code of codes) {
    if (seen.has(code)) continue;
    seen.add(code);
    let current: string | null = code;
    let n = 0;
    const walked = new Set<string>();
    while (current !== null && !walked.has(current)) {
      walked.add(current);
      n += 1;
      current = cat.parent(current, SOURCE);
    }
    if (n > depth) {
      depth = n;
      best = code;
    }
  }
  return best;
}

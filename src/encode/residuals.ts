/**
 * Residuals after the base term: fortification and numeric claims first, then
 * either the composite-dish route or foodstuff name meaning + input vs base.
 *
 * 1a. Composite dish — when route said dish/dish_type, after 1c and 1d: the
 *     principal characterising ingredients (F04 walk), one descriptor choice
 *     per facet in DISH_FACETS, then a gate over the whole code that drops the
 *     chosen descriptors an expert would infer from the rest. Then step 3 and
 *     the cleanup; foodstuff name meaning and input-vs-base do not run
 *     (dish-route.ts).
 * 1b. Foodstuff name meaning — when route said foodstuff and fit is broad:
 *     what the common name conventionally means that the locked base does not
 *     capture → same property shape, miss → drop (no not_in_input filter).
 * 1c. Fortification — before any ingredient/source placement: does the input
 *     claim fortification/enrichment/supplementation? Bare → F10 Fortified;
 *     named agents → F09 via the fortification-agent shortlist (A0EVE tree).
 *     Recorded in `covered` so input-vs-base does not re-list those as ingredient.
 * 1d. Numeric content — fat % (F07) / alcohol % v/v (F11): model reports values;
 *     code snaps to the nearest catalogue bucket. Soft claims without a number
 *     are left for later residual passes.
 * 2. Input vs base — non-dish only: what the input still expresses; covered
 *    includes step 1. A foodstuff also receives `called`, the name already
 *    resolved. Leftovers are unsorted: one facet pick per phrase over the Facets
 *    dimensions (excl. F07/F09/F11/F26) plus origin. A leftover is asked first
 *    whether it names something put into the food (`added` → F04); only if not
 *    does `made_from` run (F01/F27; F04 on a composite). That order stops a
 *    flavouring (fruit in yoghurt) being locked as the food's source commodity.
 *    F04 is also a top-down walk of `ingred`. Mix skips F26.
 * 3. F26 Generic-term — its own step after cleanup (chooseF26): Other when an
 *    origin facet is broader than the description or an origin has no term,
 *    else Unspecified on an H/M/P base that no origin facet narrows.
 * 4. Included characteristics — after the deterministic cleanup, when two or
 *    more descriptors remain besides generic-term: drop a descriptor whose
 *    characteristic another recorded descriptor already includes. Other and
 *    Unspecified stay out of that judgement.
 */

import type { LabelLookup } from "../label/lookup.js";
import { searchTerms, type SearchCandidate } from "../search/lexical.js";
import { pickAllowedCode, type OriginMatch } from "./answers.js";
import { genusScope } from "./scope-note.js";
import {
  openFacetDimensions,
  pickFacets,
  hierarchyDescriptorsHeldBack,
  resolveFacetWalk,
  selectStatedFacet,
  type StatedFacetTerm,
  type FacetPickExtra,
  type FacetWalkFood,
} from "./facet-walk.js";
import {
  dishFacetInfo,
  dishFacets,
  dishFacetTerms,
  dishDifferentia,
  dishSelectionGenus,
  parseByDefault,
  systemDefaultDifferentia,
  parseDescriptorWords,
  parseDishIngredients,
  parseAdds,
  parseOfferedCodes,
  systemDescriptorWords,
  systemDishRecall,
  systemDishSelection,
  systemDishIngredients,
  systemDescriptorAdds,
  systemPhraseAdds,
} from "./dish-route.js";
import {
  dropNumericRestatements,
  nearestAlcoholFacet,
  nearestFatFacet,
  numericContentCovered,
  parseNumericContent,
  type NumericContentClaim,
} from "./numeric-facets.js";
import { removePhrases, type NamedFacets, type StatedProcess } from "./base-compare.js";
import { namePhraseFacets } from "./phrases.js";
import { catalogueSenses } from "./definition.js";
import { consumptionDescriptor, consumptionFacet } from "./consumption-domain.js";
import type {
  AuditEntry,
  BaseTermRef,
  DescriptionKind,
  FacetDescriptorRef,
  FreeTextEntry,
  SelectFit,
} from "./types.js";
import { Catalogue, DEFAULT_HIERARCHY } from "../catalogue.js";
import { countryParagraph } from "../country.js";
import { cardinalityKey, facetCardinality, impliedRelation } from "../rules/index.js";
import { catalogueLookup } from "../rules/catalogue-lookup.js";
import { chatJson, defaultModel } from "../llm.js";
import { contentTokens, FUNCTION_WORDS, sameContentTokenSet } from "../search/content-match.js";
import { formatFoodEx2Code, sortFacets } from "./foodex2-code.js";
import {
  matchCommoditySource,
  narrowImpliedSource,
  resolveSourceWalk,
} from "./source-walk.js";
const INGRED_HIERARCHY = "ingred";
const F01 = "F01";
const F04 = "F04";
const F26 = "F26";
const F27 = "F27";
const F28 = "F28";
const F20 = "F20";
/** Process facet "Raw, no heat treatment". Redundant on a raw primary commodity. */
const RAW_NO_HEAT = "A07HS";
const F24 = "F24";
/** Intended uses that also say raw, mapped to the same use without it. */
const RAW_INTENDED_USE = new Map([
  ["A07VV", "A07VS"],
  ["A07VT", "A07VR"],
]);
const F21 = "F21";
const F09 = "F09";
const F10 = "F10";
/** Qualitative-info leaf: fortifying agents have been added, none named. */
const F10_FORTIFIED = "A0F6C";
/** Processes that say foods were combined: Mixing, Blending. */
const COMBINING_PROCESSES = new Set(["A0CRL", "A0CRJ"]);
/** Raw commodity and derivative term types. */
const SAME_NATURE_MIX_TERM_TYPES = new Set(["r", "d"]);

const F26_UNSPECIFIED = "A07XD";
const F26_OTHER = "A07XE";

/** MTX Facets root — closed attribute dimensions (not Source / Ingredient / F27). */
const FACETS_ROOT = "A0B8V";
/** Generic-term under Facets — F26 only via the dedicated base-generic path. */
const FACETS_GENERIC_TERM = "A0B9F";
const MTX_HIERARCHY = "MTX";

/** How a named organism relates to the food: it is one (F01), made from one (F27), or contains one (F04). */
export type OriginRole = "organism" | "made_from" | "contains";

/**
 * The base term's type fixes which origin facet its components take (guidance
 * Table 8): raw commodity → source (F01), derivative → source-commodities (F27),
 * composite → ingredients (F04). Same-nature mixes (§3.1.10 / §5.4.3) override:
 * components of an RPC or derivative mix are source-commodities (F27), not live
 * sources (F01). Returned in try-order.
 *
 * On a raw commodity or derivative, F04 is only for minor ingredients
 * (§3.1.9, §5.14.9), so it follows the prescribed origin as a fallback for an
 * `ingredient` property only. A `source` property states what the food is or
 * comes from; F04 for it is the error §5.14.9 lists ("to specify a source not
 * implicitly included in a specific base term"), so it gets the prescribed
 * origin alone and a miss goes to free text. Composites keep F04: there it is
 * the prescribed origin. Null when the type does not settle it (broad, natural
 * source, unknown) and the model must be asked.
 *
 * `made_from` behaves like `source`. An `added` property is something put into
 * the food, never its origin, so it is an ingredient (F04): characterising on a
 * composite, minor on a raw commodity or derivative (§3.1.9, §5.13). In a
 * same-nature mix, what is put in is a component (almonds in mixed nuts), so it
 * tries F27 first and keeps F04 as the fallback for a true minor ingredient.
 */
export function originRolesForBaseType(
  baseTermType: string | null,
  descriptionKind: DescriptionKind | null = null,
  propertyKind: GapPropertyKind | null = null
): OriginRole[] | null {
  const withFallback = (prescribed: OriginRole): OriginRole[] =>
    propertyKind === "source" || propertyKind === "made_from"
      ? [prescribed]
      : [prescribed, "contains"];
  if (
    descriptionKind === "mix" &&
    (baseTermType === "r" || baseTermType === "d")
  ) {
    return withFallback("made_from");
  }
  if (propertyKind === "added") return ["contains"];
  switch (baseTermType) {
    case "r":
      return withFallback("organism");
    case "d":
      return withFallback("made_from");
    case "s":
    case "c":
      return ["contains"];
    default:
      return null;
  }
}

/**
 * A category is an aggregate term. Wording that says which foods it includes
 * (*peas*, *lentils* in *dry peas and lentils*; *fresh and frozen*) holds for
 * some members, not all. FoodEx2 has no code for "one of these": F01 holds one
 * organism, several F27 read as a mixture, and F04 is not for raw commodities
 * (§5.14.9). Members therefore go to free text, with no lookup.
 */
export function isCategoryMember(
  descriptionKind: DescriptionKind | null,
  propertyKind: GapPropertyKind
): boolean {
  return (
    propertyKind === "member" ||
    (descriptionKind === "category" &&
      (propertyKind === "source" || propertyKind === "made_from"))
  );
}

/**
 * Term types a descriptor may have to specify the members of a `category`.
 * A category of raw commodities (*Pulses*) names raw commodities (*dry peas*,
 * *lentils*), so an organism (*Garden pea (as plant)*, type `n`) cannot specify
 * a member. Null: no constraint (every other kind, and bases whose members'
 * type is not settled).
 */
export function memberTermTypes(
  descriptionKind: DescriptionKind | null,
  baseTermType: string | null
): ReadonlySet<string> | null {
  if (descriptionKind === "category" && baseTermType === "r") return new Set(["r"]);
  return null;
}

/**
 * Fallback when the base type leaves the origin facet open:
 * organism → F01, made-from → F27, contains → F04.
 */
function systemOriginRole(withCountry: boolean): string {
  return `You are an expert in food classification.

Relative to the locked food, does this property point to:
(1) which organism the food comes from
(2) what raw foodstuff it was made from
(3) what it contains as a characterising inclusion

Use (1) when specifying the live plant or animal (species on fish/meat, plant on a raw commodity).
Use (2) when the locked food is made from a raw foodstuff (milk for cheese, grain for flour, seed for oil) — even if the property only names the animal or plant.
Use (3) when the property is an inclusion in a composite or mixed food.
If unclear, return null.
${countryBlock(withCountry)}
Reply with JSON only:
{"role":"organism"|"made_from"|"contains"|null}

${catalogueSenses(withCountry)}
`;
}

/**
 * Origin options offered to the facet picker beside the Facets dimensions; each
 * code is the property kind whose origin route places it.
 */
const SOURCE_PICK: FacetPickExtra = {
  code: "made_from",
  name: "Source",
  covers: "the plant, animal or commodity this food is, or is made from",
};

const ORIGIN_PICKS: FacetPickExtra[] = [
  SOURCE_PICK,
  { code: "added", name: "Ingredient", covers: "a food or substance added to this food" },
];

/**
 * Differentiae of a foodstuff within the chosen genus. Each phrase is looked
 * up across the facet lists. A phrase that matches nothing is dropped.
 */
export function systemDifferentiae(withCountry: boolean): string {
  const description = withCountry
    ? "- `description`: a food description, as understood in the food nomenclature of: `country`."
    : "- `description`: a food description.";
  const country = withCountry ? "- `country`: the country of the food description.\n" : "";
  return `You are an expert in food classification.

You are given:
${description}
${country}- \`genus\`: the catalogue term chosen for \`description\`, defined by its \`name\`, its \`descriptors\`, and its \`scope\`. In \`scope\`, "the group" is this genus.

Task: name the differentiae, if any, of \`description\` within \`genus\`. Each is a short phrase for one characteristic \`description\` expresses and \`genus\` does not. A characteristic that only follows from a kind \`description\` names is not a differentia. "Any type of" this genus does not name a particular kind. A kind \`description\` names is a differentia when \`scope\` does not name it.

Reply with JSON only:
{"differentiae":["<phrase>"]}

${catalogueSenses(withCountry)}
`;
}

/** The facets a name's defining contents may fill, and the property kind each places as. */
const DEFINING_LISTS: ReadonlyArray<{ header: string; kind: "ingredient" | "process" }> = [
  { header: "F04", kind: "ingredient" },
  { header: "F28", kind: "process" },
];

/** Each list the defining-contents step offers, with its role: the first sentence of the facet's note. */
export function definingLists(cat: Catalogue): Array<{ name: string; role: string }> {
  return DEFINING_LISTS.map(({ header }) => {
    const category = cat.facetCategory(header);
    return { name: category?.label ?? header, role: firstSentence(category?.scopeNote) };
  });
}

/**
 * Candidate contents of the named food that the ingredient or process list
 * records, each judged on four tests. Code keeps those that pass all four
 * (see parseDefiningContents).
 */
export function systemDefiningContents(): string {
  return `You are an expert in food classification.

Context: a food description from \`country\` is being expressed as a definition in the terms of a food catalogue, for use in dietary exposure assessment: a genus, which is a class of foods in the catalogue, and differentiae, which make the described food the kind of food in that class that it is.

Given:
- \`description\`: the food description: the name of a food, possibly with what was done to it or added to it.
- \`country\`: the country whose food nomenclature the description uses.
- \`lists\`: the two catalogue lists a candidate can belong to, each with its \`name\` and its \`role\`.
- \`genus\`: the class the food has been placed in, with its \`name\`, its \`scope\` note, and \`implied\`, the descriptors every food in the class has.

Task: list candidate differentiae of the described food that one of \`lists\` records, and judge each candidate against the four tests below. Use your knowledge of what the food is.

Tests:
1. Defining: a food without the candidate could not be called by that name without a qualifier.
2. Distinguishing: a \`genus\` is not expected to have the candidate.
3. Unstated: \`description\` does not state the candidate, either by name or as part of a process it names.
4. Single: the candidate names one differentia, without alternatives.

Reply with JSON only:
{"candidates":[{"phrase":"<phrase>","list":"<list name>","reasoning":"<how the candidate fares on each test>","defining":true|false,"distinguishing":true|false,"unstated":true|false,"single":true|false},...]}

${catalogueSenses()}`;
}

export interface DefiningCandidate {
  phrase: string;
  kind: "ingredient" | "process";
  reasoning?: string;
  defining: boolean;
  distinguishing: boolean;
  unstated: boolean;
  single: boolean;
}

/** Every well-formed candidate, and those that pass all four tests. A candidate on no offered list is dropped. */
export function parseDefiningContents(
  content: unknown,
  cat: Catalogue
): { candidates: DefiningCandidate[]; kept: DefiningCandidate[] } {
  const kindOf = new Map(
    DEFINING_LISTS.map(({ header, kind }) => [(cat.facetCategory(header)?.label ?? header).toLowerCase(), kind])
  );
  const body = content !== null && typeof content === "object" ? (content as Record<string, unknown>) : {};
  const raw = Array.isArray(body.candidates) ? body.candidates : [];
  const candidates: DefiningCandidate[] = [];
  for (const entry of raw) {
    if (entry === null || typeof entry !== "object") continue;
    const c = entry as Record<string, unknown>;
    const phrase = typeof c.phrase === "string" ? c.phrase.trim() : "";
    const kind = typeof c.list === "string" ? kindOf.get(c.list.trim().toLowerCase()) : undefined;
    if (phrase === "" || kind === undefined) continue;
    const reasoning = typeof c.reasoning === "string" ? c.reasoning.trim() : "";
    candidates.push({
      phrase,
      kind,
      ...(reasoning !== "" ? { reasoning } : {}),
      defining: c.defining === true,
      distinguishing: c.distinguishing === true,
      unstated: c.unstated === true,
      single: c.single === true,
    });
  }
  return {
    candidates,
    kept: candidates.filter((c) => c.defining && c.distinguishing && c.unstated && c.single),
  };
}

export { genusScope };

function stringList(raw: unknown): string[] {
  return Array.isArray(raw)
    ? raw.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter((x) => x !== "")
    : [];
}

/** Phrases from a differentiae answer. */
export function parseDifferentiae(content: unknown): string[] {
  const body = content !== null && typeof content === "object" ? (content as Record<string, unknown>) : {};
  return stringList(body.differentiae);
}

/** `from` entries of an origin or group-origin answer, plus the definition when given. */
export function parseOriginAnswer(content: unknown): { definition: string | null; from: string[] } {
  const body = content !== null && typeof content === "object" ? (content as Record<string, unknown>) : {};
  const definition = typeof body.definition === "string" && body.definition.trim() !== "" ? body.definition.trim() : null;
  return { definition, from: stringList(body.from) };
}

/** The answered name, or null when it is empty or not found in `description`. */
export function parseFoodName(content: unknown, description: string): string | null {
  const raw =
    content !== null && typeof content === "object" ? (content as { name?: unknown }).name : null;
  if (typeof raw !== "string") return null;
  const name = raw.trim();
  if (name === "" || !description.toLowerCase().includes(name.toLowerCase())) return null;
  return name;
}

/**
 * Fortification / enrichment / supplementation — asked before ingredient/source
 * placement so those routes do not claim the same wording as F04.
 */
function systemFortification(withCountry: boolean): string {
  return `You are an expert in food classification.

Task: say what \`text\` says the food is fortified with.

Given:
- \`text\`: words that describe a food.${withCountry ? "\n- `country`: the country whose food nomenclature the text uses." : ""}

Reply with JSON only:
{"fortification":null|"bare"|{"agents":["<agent>",...]}}
- null: \`text\` does not say the food is fortified.
- "bare": \`text\` says the food is fortified, but not with what.
- agents: each thing the food is fortified with, worded as in \`text\`.

${catalogueSenses(withCountry)}
`;
}

/**
 * Stated fat % / alcohol % v/v — asked early so later residual passes do not
 * place the same wording via F10 soft claims or a facet walk of F07/F11.
 * Soft labels without a number (low fat, alcohol free) stay null here.
 */
function systemNumericContent(withCountry: boolean): string {
  return `You are an expert in food classification.

Task: say what fat percentage and what alcohol percentage \`text\` gives as a number for the food.

Given:
- \`text\`: words that describe a food.${withCountry ? "\n- `country`: the country whose food nomenclature the text uses." : ""}

Reply with JSON only:
{"fatPercent":<number>|null,"alcoholPercent":<number>|null}
- fatPercent: the fat percentage \`text\` gives; for a range, its midpoint; null when it gives none.
- alcoholPercent: the alcohol percentage by volume \`text\` gives; for a range, its midpoint; null when it gives none.

${catalogueSenses(withCountry)}
`;
}

/** Detected fortification claim; facet placement comes in a later step. */
export type FortificationClaim =
  | { status: "none" }
  | { status: "bare" }
  | { status: "agents"; agents: string[] };

function countryBlock(withCountry: boolean, textField = "input"): string {
  return countryParagraph(withCountry, textField);
}

/**
 * Leftovers for anything but a dish. The facet picker decides which facets
 * each phrase speaks to, so one phrase can carry several (in sunflower oil →
 * surrounding medium and ingredient). A foodstuff is asked which characterising
 * descriptors remain once `called` denotes the food.
 */
export function systemInputRelations(
  descriptionKind: DescriptionKind | null = null,
  withCountry = false
): string {
  if (descriptionKind === "foodstuff") return systemFoodstuffInput(withCountry);
  const aggregate = descriptionKind === "category";
  const group = aggregate
    ? "\n`input` is an aggregate term: it names a group of foods, not one food. A property is something every food in the group has; mark wording that says which foods the group includes with `\"kind\":\"member\"`.\n"
    : "";
  const shape = aggregate
    ? '{"phrase":"<text>","name":"<text>","kind":"member"?}'
    : '{"phrase":"<text>","name":"<text>"}';
  return `You are an expert in food classification.

You are given a food description (\`input\`) and what is already captured (\`baseTerm\`, \`implicits\`, \`covered\`).
${countryBlock(withCountry)}${group}
First, list the descriptors in the input that are not already expressed by \`baseTerm\`, \`implicits\` or \`covered\`. Put any other wording in \`omitted\`, with a short \`reason\`.

Then, state each as a property of this food: the \`phrase\` from the input and, as \`name\`, a short catalogue-style name of the food, organism, substance, treatment or attribute it states.

Give more than one property for a phrase only when the phrase itself states more than one.

If nothing is left to keep, return an empty properties list.

Reply with JSON only:
{"properties":[${shape},...],"omitted":[{"phrase":"<text>","reason":"<text>"},...]}

${catalogueSenses(withCountry)}
`;
}

/** Foodstuff leftovers. `called` denotes the food; words inside it can still be further descriptors. */
function systemFoodstuffInput(withCountry: boolean): string {
  return `You are an expert in food classification.

Which characterising descriptors does this food description still assert, so each one can be recorded?

Given:
- \`input\`: the food description, in full. Read every phrase in this context.
- \`called\`: the part of \`input\` that denotes the food. This denotation has already been resolved.
- \`baseTerm\`: the food group already chosen for it.
- \`implicits\`: the descriptors that group already carries.
- \`covered\`: the descriptors already recorded.
${countryBlock(withCountry)}
\`called\` denotes the food. A phrase that denotes that same food is not a further descriptor. A phrase that states a further descriptor is one, including when it is written inside \`called\`, unless \`baseTerm\`, \`implicits\`, or \`covered\` already record it.

Omit wording that does not change the food. Put each omission in \`omitted\` with a short reason.

For each descriptor kept, give \`phrase\` as written in \`input\`, and \`name\` as a short catalogue-style name of the food, organism, substance, treatment, or attribute it states.

Give more than one property for a phrase only when that phrase states more than one descriptor.

If none remain, \`properties\` is empty.

Reply with JSON only:
{"properties":[{"phrase":"<text>","name":"<text>"},...],"omitted":[{"phrase":"<text>","reason":"<text>"},...]}

${catalogueSenses(withCountry)}
`;
}

/**
 * One job: the attributes the description still states about the food, once
 * the base term is chosen. A qualification of an attribute stays inside it.
 */
export function systemAttributeSlots(withCountry: boolean): string {
  return `You are an expert in food classification.

A food is coded as a base term plus descriptors. The base term for this food is already chosen. List the attributes in the description that carry information the base term and its implicits do not.

Given:
- \`description\`: the food description.
- \`baseTerm\`: the term already chosen.
- \`implicits\`: the descriptors that term already carries.
${countryBlock(withCountry)}
A detail that qualifies an attribute is part of that attribute. In "potatoes, fried in oil", "fried in oil" is one attribute: the oil qualifies the frying. "in oil" alone would make the oil belong to the potatoes.

Return each attribute as \`phrase\`, the words from the description. Put wording you do not list in \`omitted\`, with a short \`reason\`.

If none remain, \`attributes\` is empty.

Reply with JSON only:
{"attributes":[{"phrase":"<text>"},...],"omitted":[{"phrase":"<text>","reason":"<text>"},...]}

${catalogueSenses(withCountry)}
`;
}

export interface AttributeSlots {
  attributes: string[];
  omitted: GapOmitted[];
}

/** Parse the attribute-slot reply. Phrases are the words from the description. */
export function parseAttributeSlots(content: unknown): AttributeSlots {
  const omitted = parseGapOmitted(content);
  if (content === null || typeof content !== "object") return { attributes: [], omitted };
  const raw = (content as { attributes?: unknown }).attributes;
  if (!Array.isArray(raw)) return { attributes: [], omitted };
  const attributes: string[] = [];
  for (const item of raw) {
    const phrase =
      typeof item === "string"
        ? item.trim()
        : item !== null && typeof item === "object" && typeof (item as { phrase?: unknown }).phrase === "string"
          ? (item as { phrase: string }).phrase.trim()
          : "";
    if (phrase === "") continue;
    if (attributes.some((a) => a.toLowerCase() === phrase.toLowerCase())) continue;
    attributes.push(phrase);
  }
  return { attributes, omitted };
}

export function isDishKind(descriptionKind: DescriptionKind | null): boolean {
  return descriptionKind === "dish" || descriptionKind === "dish_type";
}

/** Residual property kinds; each has exactly one placement route (see placeByKind). */
export type GapPropertyKind =
  | "ingredient"
  | "source"
  | "made_from"
  | "added"
  | "process"
  | "side"
  | "member"
  | "other"
  /** Not sorted by the listing model; the facet picker decides (non-dish channels). */
  | "unsorted";

export interface GapProperty {
  /** Wording from the input (or the name's meaning) the property comes from. */
  phrase: string;
  kind: GapPropertyKind;
  /** Catalogue-style name to look up; the phrase when the model gave none. */
  name?: string;
}

const GAP_KINDS = new Set<GapPropertyKind>([
  "ingredient",
  "source",
  "made_from",
  "added",
  "process",
  "side",
  "member",
  "other",
]);

/** Closed-facet pick (F01/F27/F09/…): same thing as a candidate, or null. */
function systemClosedPick(withCountry: boolean): string {
  return `You are an expert in food classification.

Does the phrase mean the same thing as one of the candidates?

Candidates may include codingGuidance: catalogue instructions for when to use or not use that descriptor, and sometimes how it trades off against other facets. It is not a definition of the phrase or of the food. Use it only to decide whether that candidate is the right code for the phrase.

If yes, return that candidate's code. Prefer a more specific candidate when the phrase still means the same thing; do not pick a candidate that adds detail the phrase does not support.
If none, return null.
${countryBlock(withCountry, "phrase")}
Reply with JSON only:
{"code":"<CODE>"|null}

${catalogueSenses(withCountry)}
`;
}

export interface AssignResidualsOptions {
  model?: string;
  /** How the base was selected relative to the input (from traversal/lexical). */
  fit?: SelectFit | null;
  /**
   * Phrase residuals treat as the food name (usually the full input). Used as the
   * grounded dish name when essence runs (route said dish / dish_type).
   */
  food?: string;
  /**
   * From the traversal route. Dish essence runs for `dish` / `dish_type`.
   * Foodstuff name meaning runs for `foodstuff` when fit is `broad`.
   * `mix` places components as F27 on an RPC/derivative base and skips F26.
   * Lexical auto-accept and missing route → skip dish / foodstuff essence.
   */
  descriptionKind?: DescriptionKind | null;
  /**
   * Foods outside a mix's shared generic group that are a minor share of the
   * product. Recorded as ingredients, not as source commodities.
   */
  minorFoods?: string[];
  /** English name of the country the description comes from. */
  country?: string | null;
  /**
   * Attribute slots: one split, every route may propose, one gate chooses.
   * False keeps the legacy residual path, which dishes always take. Default true on this branch.
   */
  facetSlots?: boolean;
  /**
   * A foodstuff's stated processes (F28) and parts (F20), already named from
   * the full lists. They are placed as given; attributes do not search those
   * facets again.
   */
  named?: NamedFacets;
  /**
   * The processes the whole description states, each with the words that state
   * it. They place nothing: a phrase within the words of one the base term
   * already says is not looked up. Defaults to the processes of `named`.
   */
  statedProcesses?: StatedProcess[];
  /** Attribute phrases already split from the description; skips listing them. */
  attributeSlots?: string[];
  /**
   * Every food, dishes included, takes the attribute-slot route, and the
   * ingredients and processes its name stands for come from the
   * defining-contents step. Under test against the dish route.
   */
  oneRoute?: boolean;
  /** A label lookup started with the encode; its agents are used when the description names none. */
  label?: Promise<LabelLookup>;
}

export interface AssignResidualsOk {
  status: "ok";
  facets: FacetDescriptorRef[];
  freeText: FreeTextEntry[] | null;
  code: string;
  audit: AuditEntry[];
}

export interface AssignResidualsRejected {
  status: "rejected";
  reason: string;
  message: string;
  audit: AuditEntry[];
}

export type AssignResidualsResult = AssignResidualsOk | AssignResidualsRejected;

type LexHit = Pick<SearchCandidate, "code" | "name" | "score">;

interface PlaceContext {
  cat: Catalogue;
  baseCode: string;
  baseName: string;
  /** MTX termType of the locked base (r/d/c/…). */
  baseTermType: string | null;
  /** From the traversal route; drives mix → F27 and dish essence. */
  descriptionKind: DescriptionKind | null;
  /** Term types an origin descriptor may have (category members); null = any. */
  memberTypes: ReadonlySet<string> | null;
  implied: Set<string>;
  impliedF04: string[];
  facets: FacetDescriptorRef[];
  freeText: FreeTextEntry[];
  seenCodes: Set<string>;
  /** Cardinality keys already filled (see rules `cardinalityKey`). */
  limitedSlots: Set<string>;
  model: string;
  input: string;
  /** Input with stated attribute phrases cut out; falls back to `input`. */
  food: string;
  /** English country name, when the caller passed one. */
  country: string | null;
  fit: SelectFit | null;
  /** Step 0 claim; later leftover phrases that restate it are not placed again. */
  fortificationClaim: FortificationClaim;
  /** Step 0b claim; quantitative fat/alcohol % restatements are not placed again. */
  numericClaim: NumericContentClaim;
  /**
   * Raw commodity or natural source already placed for a derivative. A later
   * attribute whose words sit inside one of these is that same fact.
   */
  originCovered: string[];
  /** Minor-share foods in a mix. An attribute that names one is an ingredient. */
  minorFoods: readonly string[];
  /** Facet keys kept beside a more precise source. Inclusion may not drop them. */
  protectedFacets: Set<string>;
  /** Stated processes and parts named before placement; null when not given. */
  named: NamedFacets | null;
  /** The processes the whole description states, with their words; see `statedCoversPhrase`. */
  stated: readonly StatedProcess[];
  /** Each phrase's processes and parts are named from the catalogue lists, not walked. */
  namePhraseParts: boolean;
  /**
   * How each origin term found matched its phrase, keyed `F04.A00JL`. An exact
   * match for any phrase wins. No entry, or null: no label (treated as exact).
   */
  originMatches: Map<string, OriginMatch | null>;
  /** Phrases an origin search placed in the tree but found no term for. */
  originGaps: Set<string>;
  /**
   * The source the description names below the one a raw commodity's base term
   * implies: one walk per food, started by the first phrase that asks.
   */
  narrowedSource: ReturnType<typeof narrowImpliedSource> | null;
  /** Phrases that ended with no facet (free text, or dropped as having none). */
  unplaced: Set<string>;
  label: Promise<LabelLookup> | null;
}

/** Record how an origin search ended, for F26 Other. */
function noteOrigin(
  ctx: PlaceContext,
  phrase: string,
  facets: readonly FacetDescriptorRef[],
  matches: Readonly<Record<string, OriginMatch | null>>,
  branchEntered: boolean
): void {
  if (facets.length === 0) {
    if (branchEntered) ctx.originGaps.add(phrase.trim().toLowerCase());
    return;
  }
  for (const facet of facets) {
    const key = `${facet.header}.${facet.code}`;
    const match = matches[facet.code] ?? null;
    const prior = ctx.originMatches.get(key);
    if (prior === undefined || match === "exact" || (prior === null && match !== null)) {
      ctx.originMatches.set(key, match);
    }
  }
}

function markUnplaced(ctx: PlaceContext, phrase: string): void {
  ctx.unplaced.add(phrase.trim().toLowerCase());
}

function walkFood(ctx: PlaceContext): FacetWalkFood {
  return {
    input: ctx.input,
    food: ctx.food,
    baseTerm: ctx.baseName,
    baseScope: ctx.cat.term(ctx.baseCode)?.scopeNote?.trim() ?? "",
  };
}

/** Longest phrases first so a compound attribute is cut before a word inside it. */
export function stripAttributePhrases(
  description: string,
  phrases: readonly string[]
): string {
  const ordered = [...new Set(phrases.map((phrase) => phrase.trim()).filter(Boolean))].sort(
    (a, b) => b.length - a.length
  );
  return removePhrases(description, ordered).text;
}

function altNames(code: string): string[] {
  return Catalogue.load().altNames(code);
}

function impliedKeys(cat: Catalogue, baseCode: string): Set<string> {
  return new Set(cat.impliedFacets(baseCode));
}

function impliedF04Codes(cat: Catalogue, baseCode: string): string[] {
  return [...impliedKeys(cat, baseCode)]
    .filter((f) => f.startsWith(`${F04}.`))
    .map((f) => f.slice(4));
}

function isIngredientDescriptor(cat: Catalogue, code: string): boolean {
  return cat.belongsTo(code, INGRED_HIERARCHY) && !cat.isDeprecated(code);
}

export function parseOriginRole(content: unknown): OriginRole | null {
  if (content === null || typeof content !== "object") return null;
  const raw = (content as { role?: unknown }).role;
  if (typeof raw !== "string") return null;
  const role = raw.trim().toLowerCase();
  if (role === "organism" || role === "made_from" || role === "contains") {
    return role;
  }
  return null;
}

/**
 * Roles to try for an ingredient/source phrase, in order. The base type decides
 * when it can; otherwise the model is asked once.
 */
function matchesMinorFood(phrase: string, minorFoods: readonly string[]): boolean {
  return minorFoods.some((food) => wordsWithin(phrase, food) || wordsWithin(food, phrase));
}

async function originRolesFor(
  ctx: PlaceContext,
  phrase: string,
  kind: GapPropertyKind
): Promise<{ roles: OriginRole[]; detail: Record<string, unknown> }> {
  if (matchesMinorFood(phrase, ctx.minorFoods)) {
    return {
      roles: ["contains"],
      detail: {
        via: "origin_role",
        phrase,
        kind,
        food: ctx.baseName,
        roles: ["contains"],
        decidedBy: "minor_share",
      },
    };
  }
  const fixed = originRolesForBaseType(ctx.baseTermType, ctx.descriptionKind, kind);
  if (fixed !== null) {
    return {
      roles: fixed,
      detail: {
        via: "origin_role",
        phrase,
        kind,
        food: ctx.baseName,
        baseTermType: ctx.baseTermType,
        descriptionKind: ctx.descriptionKind,
        roles: fixed,
        decidedBy:
          ctx.descriptionKind === "mix" &&
          (ctx.baseTermType === "r" || ctx.baseTermType === "d")
            ? "mix"
            : "base_term_type",
      },
    };
  }

  const answered = await chatJson({
    model: ctx.model,
    system: systemOriginRole(ctx.country !== null),
    user: JSON.stringify(
      {
        food: ctx.baseName,
        property: phrase,
        input: ctx.input,
        ...(ctx.country !== null ? { country: ctx.country } : {}),
      },
      null,
      2
    ),
  });
  const role = parseOriginRole(answered.content);
  return {
    roles: role === null ? [] : [role],
    detail: {
      via: "origin_role",
      model: answered.model,
      phrase,
      food: ctx.baseName,
      baseTermType: ctx.baseTermType,
      role,
      decidedBy: "model",
    },
  };
}

function freeTextLabelForOriginRole(
  role: OriginRole | null,
  kind: GapPropertyKind,
  otherLabel?: string | null
): string {
  if (role === "contains") return "ingredient";
  if (role === "organism") return "source";
  if (role === "made_from") return "source-commodity";
  if (kind === "ingredient" || kind === "added") return "ingredient";
  if (kind === "source" || kind === "made_from") return "source";
  if (kind === "process") return "process";
  if (
    (kind === "other" || kind === "unsorted") &&
    otherLabel !== undefined &&
    otherLabel !== null &&
    otherLabel.trim() !== ""
  ) {
    return otherLabel.trim().toLowerCase();
  }
  if (kind === "other") return "note";
  return "note";
}

export interface FacetDimension {
  code: string;
  name: string;
  /** Facet header (Fxx) whose descriptors live under this dimension. */
  header: string;
  /** MTX scope note on the dimension root — coder guidance, not a food definition. */
  codingGuidance: string | null;
}

/**
 * Map a Facets-tree dimension root to its Fxx via the hierarchyCode on descendants
 * (catalogue-driven — not a hand-written role→header table).
 */
export function headerForFacetDimension(
  cat: Catalogue,
  dimensionCode: string
): string | null {
  const queue = [...cat.children(dimensionCode, MTX_HIERARCHY)];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const code = queue.shift()!;
    if (seen.has(code)) continue;
    seen.add(code);
    const term = cat.term(code);
    if (term === undefined) continue;
    for (const hierarchy of Object.keys(term.hierarchies)) {
      if (hierarchy === MTX_HIERARCHY) continue;
      for (const [header, def] of Object.entries(cat.data.facetCategories)) {
        if (def.hierarchyCode === hierarchy) return header;
      }
    }
    for (const child of cat.children(code, MTX_HIERARCHY)) {
      queue.push(child);
    }
  }
  return null;
}

/** Direct children of Facets (A0B8V), excluding Generic-term (F26 path) and other domains' facets. */
export function facetDimensions(cat: Catalogue): FacetDimension[] {
  const out: FacetDimension[] = [];
  for (const code of cat.children(FACETS_ROOT, MTX_HIERARCHY)) {
    if (code === FACETS_GENERIC_TERM) continue;
    if (cat.isDeprecated(code)) continue;
    const header = headerForFacetDimension(cat, code);
    if (header === null || header === F26 || !consumptionFacet(header)) continue;
    const term = cat.term(code);
    const name = term?.name ?? code;
    const guidance = term?.scopeNote?.trim() || null;
    out.push({ code, name, header, codingGuidance: guidance });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.code.localeCompare(b.code));
}

/**
 * Walk MTX parents to the Facets (A0B8V) dimension root that owns this term.
 * Returns null when the term is not under Facets.
 */
export function facetDimensionCodeForTerm(
  cat: Catalogue,
  termCode: string
): string | null {
  let current: string | null = termCode;
  const seen = new Set<string>();
  while (current !== null && !seen.has(current)) {
    seen.add(current);
    const parent = cat.parent(current, MTX_HIERARCHY);
    if (parent === FACETS_ROOT) return current;
    current = parent;
  }
  return null;
}

export type AcceptFacetOptions = {
  baseCode?: string;
  baseTermType?: string | null;
  /**
   * Essence channel: a descriptor under an implied F04 is still eligible. The
   * walk decides which child; a word match is not required.
   */
  rejectUnderImplied?: boolean;
  /** Passed through for callers. The F04 accept no longer matches it to the term name. */
  phrase?: string;
};

export function acceptF04Descriptor(
  cat: Catalogue,
  descriptorCode: string,
  impliedF04: string[],
  options: AcceptFacetOptions = {}
):
  | "keep"
  | "restate"
  | "broader"
  | "kind_of_base"
  | "already_implied"
  | "not_ingredient"
  | "composite_on_composite" {
  if (!isIngredientDescriptor(cat, descriptorCode)) return "not_ingredient";

  const descType = cat.term(descriptorCode)?.termType ?? null;
  if (options.baseTermType === "c" && descType === "c") {
    return "composite_on_composite";
  }
  if (options.baseCode !== undefined) {
    if (descriptorCode === options.baseCode) return "restate";
    // A parent of the base restates it more vaguely. A child is a narrower kind
    // of the same food (low-fat salad dressing), not an ingredient of it.
    if (cat.isAncestor(descriptorCode, options.baseCode, INGRED_HIERARCHY)) {
      return "broader";
    }
    if (cat.isAncestor(options.baseCode, descriptorCode, INGRED_HIERARCHY)) {
      return "kind_of_base";
    }
  }

  // An implied source commodity (F27) is the food the base is made from, so an
  // ingredient that names it restates the base as much as an implied F04 does.
  const impliedSources =
    options.baseCode === undefined
      ? []
      : cat
          .impliedFacets(options.baseCode)
          .filter((key) => key.startsWith(`${F27}.`))
          .map((key) => key.slice(F27.length + 1));

  for (const implied of [...impliedF04, ...impliedSources]) {
    if (descriptorCode === implied) return "restate";
    if (cat.isAncestor(descriptorCode, implied, INGRED_HIERARCHY)) return "broader";
  }
  return "keep";
}

function acceptClosedDescriptor(
  cat: Catalogue,
  header: string,
  code: string,
  implied: Set<string>,
  options: Pick<AcceptFacetOptions, "rejectUnderImplied"> = {}
):
  | "keep"
  | "restate"
  | "broader"
  | "already_implied"
  | "contradicts_implied"
  | "not_descriptor"
  | "other_domain" {
  if (!consumptionDescriptor(header, code)) return "other_domain";
  const relation = impliedRelation(catalogueLookup(cat), header, code, [...implied]);
  if (relation === "repeats") return "restate";

  const hierarchy = cat.facetCategory(header)?.hierarchyCode;
  if (hierarchy === undefined || !cat.belongsTo(code, hierarchy) || cat.isDeprecated(code)) {
    return "not_descriptor";
  }

  if (relation === "broader") return "broader";
  if (relation === "contradicts") return "contradicts_implied";
  if (options.rejectUnderImplied === true && relation === "narrower") return "already_implied";
  return "keep";
}

/** True when code is a proper descendant of an implied descriptor of the same header. */
export function narrowerThanImplied(
  cat: Catalogue,
  header: string,
  code: string,
  implied: ReadonlySet<string> | readonly string[]
): boolean {
  return impliedRelation(catalogueLookup(cat), header, code, [...implied]) === "narrower";
}

export function parseGapProperties(content: unknown): GapProperty[] {
  if (content === null || typeof content !== "object") return [];
  const raw = (content as { properties?: unknown }).properties;
  if (!Array.isArray(raw)) return [];
  const out: GapProperty[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      const phrase = item.trim();
      if (phrase !== "") out.push({ phrase, kind: "other" });
      continue;
    }
    if (item === null || typeof item !== "object") continue;
    const body = item as { phrase?: unknown; kind?: unknown; name?: unknown };
    const phrase = typeof body.phrase === "string" ? body.phrase.trim() : "";
    if (phrase === "") continue;
    const kindRaw = typeof body.kind === "string" ? body.kind.trim().toLowerCase() : "";
    const kind = GAP_KINDS.has(kindRaw as GapPropertyKind)
      ? (kindRaw as GapPropertyKind)
      : "other";
    const name = typeof body.name === "string" ? body.name.trim() : "";
    out.push(name !== "" && name !== phrase ? { phrase, kind, name } : { phrase, kind });
  }
  return out;
}

/** Non-dish channels: every property but a category member goes to the facet picker. */
export function asUnsorted(properties: GapProperty[]): GapProperty[] {
  return properties.map((p) => (p.kind === "member" ? p : { ...p, kind: "unsorted" }));
}

/** Parse the fortification detection reply. Unknown shapes → none. */
export function parseFortification(content: unknown): FortificationClaim {
  if (content === null || typeof content !== "object") return { status: "none" };
  const raw = (content as { fortification?: unknown }).fortification;
  if (raw === null || raw === undefined) return { status: "none" };
  if (typeof raw === "string") {
    const s = raw.trim().toLowerCase();
    if (s === "bare") return { status: "bare" };
    if (s === "" || s === "null" || s === "none") return { status: "none" };
    // Single agent returned as a plain string.
    return { status: "agents", agents: [raw.trim()] };
  }
  if (typeof raw !== "object") return { status: "none" };
  const agentsRaw = (raw as { agents?: unknown }).agents;
  if (!Array.isArray(agentsRaw)) return { status: "none" };
  const agents: string[] = [];
  for (const item of agentsRaw) {
    if (typeof item !== "string") continue;
    const phrase = item.trim();
    if (phrase === "") continue;
    if (!agents.some((a) => a.toLowerCase() === phrase.toLowerCase())) {
      agents.push(phrase);
    }
  }
  if (agents.length === 0) return { status: "bare" };
  return { status: "agents", agents };
}

function normalizeFortificationPhrase(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[-]/g, " ")
    .replace(/\s+/g, " ");
}

const FORTIFICATION_CLAIM_RE =
  /\b(fortif(?:y|ied|ication|ying)?|enrich(?:ed|ment)?|supplement(?:ed|s|ation)?)\b/;

/**
 * True when a leftover phrase restates a fortification claim already placed
 * (named agent and/or generic fortified/enriched/supplemented wording).
 */
export function phraseCoveredByFortification(
  phrase: string,
  claim: FortificationClaim
): boolean {
  if (claim.status === "none") return false;
  const p = normalizeFortificationPhrase(phrase);
  if (p === "") return false;
  if (claim.status === "agents") {
    for (const agent of claim.agents) {
      const a = normalizeFortificationPhrase(agent);
      if (a !== "" && p.includes(a)) return true;
    }
  }
  return FORTIFICATION_CLAIM_RE.test(p);
}

export function dropFortificationRestatements(
  properties: GapProperty[],
  claim: FortificationClaim
): { kept: GapProperty[]; dropped: GapProperty[] } {
  const kept: GapProperty[] = [];
  const dropped: GapProperty[] = [];
  for (const property of properties) {
    if (phraseCoveredByFortification(property.phrase, claim)) dropped.push(property);
    else kept.push(property);
  }
  return { kept, dropped };
}

async function askFortification(
  ctx: PlaceContext,
  foodDescription: string
): Promise<{ claim: FortificationClaim; detail: Record<string, unknown> }> {
  const answered = await chatJson({
    model: ctx.model,
    system: systemFortification(ctx.country !== null),
    user: JSON.stringify(
      {
        text: foodDescription,
        ...(ctx.country !== null ? { country: ctx.country } : {}),
      },
      null,
      2
    ),
  });
  const claim = parseFortification(answered.content);
  return {
    claim,
    detail: {
      via: "fortification",
      model: answered.model,
      claim,
    },
  };
}

/** F10 Fortified when the claim names no agent. Null if implied or not a descriptor. */
export function bareFortifiedFacet(
  cat: Catalogue,
  implied: Set<string>
): FacetDescriptorRef | null {
  if (acceptClosedDescriptor(cat, F10, F10_FORTIFIED, implied) !== "keep") return null;
  return {
    header: F10,
    code: F10_FORTIFIED,
    name: cat.term(F10_FORTIFIED)?.name ?? "Fortified",
  };
}

async function applyFortification(
  ctx: PlaceContext,
  claim: FortificationClaim
): Promise<Record<string, unknown>> {
  if (claim.status === "none") {
    return { placement: "none" };
  }

  if (claim.status === "bare") {
    const facet = bareFortifiedFacet(ctx.cat, ctx.implied);
    const added = facet !== null && addFacet(ctx, facet);
    return {
      placement: "bare",
      facet,
      added,
    };
  }

  const f09Label =
    ctx.cat.facetCategory(F09)?.label?.trim().toLowerCase() || "fortification-agent";
  const placed: Array<{ agent: string; facet: FacetDescriptorRef }> = [];
  const missed: Array<{ agent: string; detail: Record<string, unknown> }> = [];

  for (const agent of claim.agents) {
    const resolved = await resolveClosedFacetPhrase(ctx.cat, agent, F09, ctx.implied, {
      model: ctx.model,
      allowRootFallback: false,
      country: ctx.country,
    });
    if (resolved.facet !== null && addFacet(ctx, resolved.facet)) {
      placed.push({ agent, facet: resolved.facet });
    } else {
      missed.push({ agent, detail: resolved.detail });
      pushFreeText(ctx.freeText, f09Label, agent);
    }
  }

  return {
    placement: "agents",
    placed,
    missed,
  };
}

/** Shape stored on `covered` so input-vs-base does not re-emit fortification. */
function fortificationCovered(claim: FortificationClaim): Record<string, unknown> | null {
  if (claim.status === "none") return null;
  if (claim.status === "bare") {
    return { status: "bare", facet: `${F10}.${F10_FORTIFIED}` };
  }
  return { status: "agents", agents: claim.agents, header: F09 };
}

async function askNumericContent(
  ctx: PlaceContext,
  foodDescription: string
): Promise<{ claim: NumericContentClaim; detail: Record<string, unknown> }> {
  const answered = await chatJson({
    model: ctx.model,
    system: systemNumericContent(ctx.country !== null),
    user: JSON.stringify(
      {
        text: foodDescription,
        ...(ctx.country !== null ? { country: ctx.country } : {}),
      },
      null,
      2
    ),
  });
  const claim = parseNumericContent(answered.content);
  return {
    claim,
    detail: {
      via: "numeric_content",
      model: answered.model,
      claim,
    },
  };
}

async function applyNumericContent(
  ctx: PlaceContext,
  claim: NumericContentClaim
): Promise<Record<string, unknown>> {
  const placed: FacetDescriptorRef[] = [];
  const missed: Array<{ kind: "fat" | "alcohol"; value: number; reason: string }> = [];

  if (claim.fatPercent !== null) {
    const facet = nearestFatFacet(ctx.cat, claim.fatPercent);
    if (
      facet !== null &&
      acceptClosedDescriptor(ctx.cat, facet.header, facet.code, ctx.implied) === "keep" &&
      addFacet(ctx, facet)
    ) {
      placed.push(facet);
    } else {
      missed.push({
        kind: "fat",
        value: claim.fatPercent,
        reason: facet === null ? "no_bucket" : "not_accepted",
      });
      pushFreeText(ctx.freeText, "fat-content", `${claim.fatPercent}% fat`);
    }
  }

  if (claim.alcoholPercent !== null) {
    const facet = nearestAlcoholFacet(ctx.cat, claim.alcoholPercent);
    if (
      facet !== null &&
      acceptClosedDescriptor(ctx.cat, facet.header, facet.code, ctx.implied) === "keep" &&
      addFacet(ctx, facet)
    ) {
      placed.push(facet);
    } else {
      missed.push({
        kind: "alcohol",
        value: claim.alcoholPercent,
        reason: facet === null ? "no_bucket" : "not_accepted",
      });
      pushFreeText(ctx.freeText, "alcohol-content", `${claim.alcoholPercent}% alcohol`);
    }
  }

  return {
    placement: placed.length > 0 || missed.length > 0 ? "numeric" : "none",
    placed,
    missed,
  };
}

/** Drop leftovers already owned by fortification or numeric early placement. */
function dropEarlyClaimRestatements(
  properties: GapProperty[],
  fortification: FortificationClaim,
  numeric: NumericContentClaim
): { kept: GapProperty[]; dropped: GapProperty[] } {
  const fort = dropFortificationRestatements(properties, fortification);
  const num = dropNumericRestatements(fort.kept, numeric);
  return { kept: num.kept, dropped: [...fort.dropped, ...num.dropped] };
}

export interface GapOmitted {
  phrase: string;
  reason: string | null;
}

/** Phrases the input-gap model considered but chose not to keep. */
export function parseGapOmitted(content: unknown): GapOmitted[] {
  if (content === null || typeof content !== "object") return [];
  const raw = (content as { omitted?: unknown }).omitted;
  if (!Array.isArray(raw)) return [];
  const out: GapOmitted[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      const phrase = item.trim();
      if (phrase !== "") out.push({ phrase, reason: null });
      continue;
    }
    if (item === null || typeof item !== "object") continue;
    const body = item as { phrase?: unknown; reason?: unknown };
    const phrase = typeof body.phrase === "string" ? body.phrase.trim() : "";
    if (phrase === "") continue;
    const reason =
      typeof body.reason === "string" && body.reason.trim() !== ""
        ? body.reason.trim()
        : null;
    out.push({ phrase, reason });
  }
  return out;
}

/** True when the description and base already share identical content words (name or alt). */
function foodMatchesBaseTerm(food: string, baseCode: string, baseName: string): boolean {
  if (sameContentTokenSet(food, baseName)) return true;
  return altNames(baseCode).some((alt) => sameContentTokenSet(food, alt));
}

/**
 * Locate `name` as a contiguous case-insensitive substring of `input`.
 * Returns the span using the input's own characters. No fuzzy recovery.
 */
export function findDishSpan(
  input: string,
  name: string
): { start: number; end: number; span: string } | null {
  const needle = name.trim();
  if (needle === "") return null;
  const hay = input.toLowerCase();
  const idx = hay.indexOf(needle.toLowerCase());
  if (idx < 0) return null;
  const end = idx + needle.length;
  return { start: idx, end, span: input.slice(idx, end) };
}

/** Input-vs-base may only keep phrases whose content words appear in the input. */
function filterPropertiesToInput(
  properties: GapProperty[],
  input: string
): { kept: GapProperty[]; dropped: Array<{ phrase: string; kind: string; reason: string }> } {
  const kept: GapProperty[] = [];
  const dropped: Array<{ phrase: string; kind: string; reason: string }> = [];
  for (const property of properties) {
    if (input === "" || !queryTokensInText(property.phrase, input)) {
      dropped.push({ ...property, reason: "not_in_input" });
      continue;
    }
    kept.push(property);
  }
  return { kept, dropped };
}

function termTypeRank(termType: string | null | undefined): number {
  switch (termType) {
    case "r":
      return 0;
    case "d":
      return 1;
    case "s":
      return 2;
    case "c":
      return 3;
    default:
      return 4;
  }
}

/** Prefer core, then extended, over hierarchy/generic detail levels. */
function detailLevelRank(detailLevel: string | null | undefined): number {
  switch (detailLevel) {
    case "C":
      return 0;
    case "E":
      return 1;
    case "P":
      return 2;
    case "M":
      return 3;
    default:
      return 4;
  }
}

function queryTokensInText(query: string, text: string): boolean {
  const q = contentTokens(query);
  const n = contentTokens(text);
  if (q.size === 0) return false;
  for (const t of q) if (!n.has(t)) return false;
  return true;
}

/**
 * Content tokens of an F04 phrase (no curated process/link/form stripping —
 * claims should already be clean food words from gap/stated listing).
 */
function foodTokensForF04(phrase: string): Set<string> {
  return contentTokens(phrase);
}

function foodPhraseForF04(phrase: string): string {
  return [...foodTokensForF04(phrase)].join(" ");
}

/**
 * F04 alignment against an `ingred` term: identical content tokens, or every
 * content token of the phrase appears in the term name / alt.
 */
export function alignsComponentToFoodTerm(
  phrase: string,
  code: string,
  termName: string
): boolean {
  const foodPhrase = foodPhraseForF04(phrase);
  if (foodPhrase === "") return false;
  if (sameContentTokenSet(foodPhrase, termName)) return true;
  if (queryTokensInText(foodPhrase, termName)) return true;
  for (const alt of altNames(code)) {
    if (sameContentTokenSet(foodPhrase, alt)) return true;
    if (queryTokensInText(foodPhrase, alt)) return true;
  }
  return false;
}

function phraseMatchesTerm(phrase: string, code: string, termName: string): boolean {
  return alignsComponentToFoodTerm(phrase, code, termName);
}

function termExactFood(foodPhrase: string, code: string, termName: string): boolean {
  if (foodPhrase === "") return false;
  if (sameContentTokenSet(foodPhrase, termName)) return true;
  return altNames(code).some((alt) => sameContentTokenSet(foodPhrase, alt));
}

interface IngredHit {
  code: string;
  name: string;
  exact: boolean;
}

/**
 * Literal seeds on `ingred`: exact name/alt content-set first; else terms whose
 * name/alt covers every food token of the phrase (*chicken* ⊂ *Chicken fresh meat*).
 * Candidates come from lexical recall plus alias rows — preferred names alone are
 * often absent from search-names.json.
 */
function findLiteralIngredSeeds(cat: Catalogue, phrase: string): IngredHit[] {
  const foodPhrase = foodPhraseForF04(phrase);
  if (foodPhrase === "") return [];

  const exact: IngredHit[] = [];
  const partial: IngredHit[] = [];
  const seen = new Set<string>();

  const consider = (code: string, name: string): void => {
    if (seen.has(code) || !isIngredientDescriptor(cat, code)) return;
    seen.add(code);
    if (termExactFood(foodPhrase, code, name)) {
      exact.push({ code, name, exact: true });
      return;
    }
    const alts = altNames(code);
    if (
      queryTokensInText(foodPhrase, name) ||
      alts.some((alt) => queryTokensInText(foodPhrase, alt))
    ) {
      partial.push({ code, name, exact: false });
    }
  };

  for (const hit of searchTerms(foodPhrase, { limit: 40, underFood: true })) {
    consider(hit.code, cat.term(hit.code)?.name ?? hit.name);
  }
  for (const [code, alts] of cat.altNameEntries()) {
    if (seen.has(code) || !isIngredientDescriptor(cat, code)) continue;
    const name = cat.term(code)?.name ?? code;
    if (
      termExactFood(foodPhrase, code, name) ||
      queryTokensInText(foodPhrase, name) ||
      alts.some(
        (alt) =>
          sameContentTokenSet(foodPhrase, alt) || queryTokensInText(foodPhrase, alt)
      )
    ) {
      consider(code, name);
    }
  }

  return exact.length > 0 ? exact : partial;
}

/**
 * Walk down `ingred` from literal seeds: keep descendants that still cover the
 * food tokens (*chicken* → also *Chicken, minced meat*, then rank prefers muscle).
 */
function expandIngredDescendants(
  cat: Catalogue,
  phrase: string,
  seeds: IngredHit[]
): IngredHit[] {
  const foodPhrase = foodPhraseForF04(phrase);
  const byCode = new Map<string, IngredHit>();
  for (const seed of seeds) byCode.set(seed.code, seed);

  const queue = seeds.map((s) => s.code);
  const seen = new Set(queue);

  while (queue.length > 0) {
    const parent = queue.shift() as string;
    for (const child of cat.children(parent, INGRED_HIERARCHY)) {
      if (seen.has(child) || cat.isDeprecated(child)) continue;
      seen.add(child);
      if (!isIngredientDescriptor(cat, child)) continue;
      const term = cat.term(child);
      if (term === undefined) continue;
      const name = term.name ?? child;
      if (!alignsComponentToFoodTerm(phrase, child, name)) continue;
      const hit: IngredHit = {
        code: child,
        name,
        exact: termExactFood(foodPhrase, child, name),
      };
      byCode.set(child, hit);
      queue.push(child);
    }
  }

  return [...byCode.values()];
}

function underImpliedF04(cat: Catalogue, code: string, impliedF04: string[]): boolean {
  return impliedF04.some(
    (implied) => code === implied || cat.isAncestor(implied, code, INGRED_HIERARCHY)
  );
}

function rankIngredHits(
  cat: Catalogue,
  phrase: string,
  hits: IngredHit[],
  impliedF04: string[]
): IngredHit[] {
  return [...hits].sort((a, b) => {
    if (a.exact !== b.exact) return a.exact ? -1 : 1;

    const aMatch = phraseMatchesTerm(phrase, a.code, a.name) ? 0 : 1;
    const bMatch = phraseMatchesTerm(phrase, b.code, b.name) ? 0 : 1;
    if (aMatch !== bMatch) return aMatch - bMatch;

    const aUnder = underImpliedF04(cat, a.code, impliedF04) ? 0 : 1;
    const bUnder = underImpliedF04(cat, b.code, impliedF04) ? 0 : 1;
    if (aUnder !== bUnder) return aUnder - bUnder;

    const aType = termTypeRank(cat.term(a.code)?.termType);
    const bType = termTypeRank(cat.term(b.code)?.termType);
    if (aType !== bType) return aType - bType;

    const aDetail = detailLevelRank(cat.term(a.code)?.detailLevel);
    const bDetail = detailLevelRank(cat.term(b.code)?.detailLevel);
    if (aDetail !== bDetail) return aDetail - bDetail;

    return a.name.length - b.name.length;
  });
}

const F04_PICK_LIMIT = 8;

/**
 * Search phrases for F04 recall: the full leftover, plus its last food token when
 * multi-word (*amarena cherries* also searches *cherries*) so cultivar names can
 * still reach the commodity branch the model may pick.
 */
/**
 * The foods a phrase puts on either side of "or".
 * "stir-fried in vegetable oil or butter" → vegetable oil, butter.
 * Null when the phrase is not a choice.
 */
export function orAlternatives(phrase: string): string[] | null {
  const parts = phrase
    .split(/\s+or\s+/i)
    .map((part) => part.trim())
    .filter((part) => part !== "");
  if (parts.length < 2) return null;
  const sides = parts.map(foodAfterLink);
  if (sides.some((side) => side === "")) return null;
  return sides;
}

/** The food after the last "in" or "with"; the whole part when there is none. */
function foodAfterLink(part: string): string {
  const match = part.match(/^(?:.*\b(?:in|with)\s+)(.+)$/i);
  return (match?.[1] ?? part).trim();
}

function f04RecallQueries(phrase: string): string[] {
  const foodPhrase = foodPhraseForF04(phrase);
  if (foodPhrase === "") return [];
  const tokens = [...foodTokensForF04(phrase)];
  const out = [foodPhrase];
  if (tokens.length >= 2) {
    const last = tokens[tokens.length - 1]!;
    if (last.length >= 3 && last !== foodPhrase) out.push(last);
  }
  for (const side of orAlternatives(phrase) ?? []) {
    const query = foodPhraseForF04(side);
    if (query !== "" && !out.includes(query)) out.push(query);
  }
  return out;
}

function alignsToAnyF04Query(phrase: string, code: string, name: string): boolean {
  for (const query of f04RecallQueries(phrase)) {
    if (alignsComponentToFoodTerm(query, code, name)) return true;
  }
  return false;
}

/**
 * Add one level of `ingred` children that still align to a recall query so the
 * model can specify a parent (*Sour cherries* → light/dark red).
 */
function enrichWithIngredChildren(
  cat: Catalogue,
  phrase: string,
  hits: IngredHit[]
): IngredHit[] {
  const foodPhrase = foodPhraseForF04(phrase);
  const byCode = new Map(hits.map((h) => [h.code, h]));
  for (const hit of hits) {
    for (const child of cat.children(hit.code, INGRED_HIERARCHY)) {
      if (byCode.has(child) || cat.isDeprecated(child)) continue;
      if (!isIngredientDescriptor(cat, child)) continue;
      const term = cat.term(child);
      if (term === undefined) continue;
      const name = term.name ?? child;
      if (!alignsToAnyF04Query(phrase, child, name)) continue;
      byCode.set(child, {
        code: child,
        name,
        exact: termExactFood(foodPhrase, child, name),
      });
    }
  }
  return [...byCode.values()];
}

function recallIngredF04Once(
  cat: Catalogue,
  phrase: string,
  impliedF04: string[],
  options: AcceptFacetOptions
): IngredHit[] {
  const seeds = findLiteralIngredSeeds(cat, phrase);
  const pool = expandIngredDescendants(cat, phrase, seeds);
  return rankIngredHits(cat, phrase, pool, impliedF04).filter(
    (hit) => acceptF04Descriptor(cat, hit.code, impliedF04, options) === "keep"
  );
}

/**
 * F04 recall: literal hit on `ingred` (name/alt), walk descendants that still
 * cover the food tokens, accept-filter and rank. Multi-word leftovers also
 * recall from the head food token; top hits keep aligning children so the model
 * can specify. Does not choose — selection is `resolveF04Phrase`.
 */
export function recallIngredF04(
  cat: Catalogue,
  phrase: string,
  impliedF04: string[] = [],
  options: AcceptFacetOptions = {}
): IngredHit[] {
  const foodPhrase = foodPhraseForF04(phrase);
  const byCode = new Map<string, IngredHit>();
  for (const query of f04RecallQueries(phrase)) {
    for (const hit of recallIngredF04Once(cat, query, impliedF04, options)) {
      const name = cat.term(hit.code)?.name ?? hit.name;
      const exact = termExactFood(foodPhrase, hit.code, name);
      const prev = byCode.get(hit.code);
      if (prev === undefined || (exact && !prev.exact)) {
        byCode.set(hit.code, { code: hit.code, name, exact });
      }
    }
  }
  const top = rankIngredHits(cat, phrase, [...byCode.values()], impliedF04).slice(
    0,
    F04_PICK_LIMIT
  );
  const enriched = enrichWithIngredChildren(cat, phrase, top).filter(
    (hit) => acceptF04Descriptor(cat, hit.code, impliedF04, options) === "keep"
  );
  const topCodes = new Set(top.map((h) => h.code));
  const extras = rankIngredHits(
    cat,
    phrase,
    enriched.filter((h) => !topCodes.has(h.code)),
    impliedF04
  );
  return [...top, ...extras];
}

async function resolveF04Phrase(
  ctx: PlaceContext,
  phrase: string,
  options: AcceptFacetOptions = {}
): Promise<ClosedResolution> {
  const acceptOpts: AcceptFacetOptions = {
    baseCode: ctx.baseCode,
    baseTermType: ctx.baseTermType,
    phrase,
    ...options,
  };
  const accept = (_header: string, code: string): boolean =>
    acceptF04Descriptor(ctx.cat, code, ctx.impliedF04, acceptOpts) === "keep" &&
    (ctx.memberTypes === null || ctx.memberTypes.has(ctx.cat.term(code)?.termType ?? ""));
  const seeds = recallIngredF04(ctx.cat, phrase, ctx.impliedF04, acceptOpts)
    .slice(0, F04_PICK_LIMIT)
    .map((hit) => ({ header: F04, code: hit.code }));
  const walked = await resolveFacetWalk(ctx.cat, phrase, [F04], {
    model: ctx.model,
    accept,
    food: walkFood(ctx),
    country: ctx.country,
    seeds,
    originRole: "ingredient",
  });
  noteOrigin(ctx, phrase, walked.facets, walked.matches, walked.branchEntered);
  return {
    facet: walked.facet,
    facets: walked.facets,
    detail: {
      ...walked.detail,
      ...(options.rejectUnderImplied === true ? { rejectUnderImplied: true } : {}),
    },
  };
}

/**
 * Source commodities: walk the raw-commodity tree from its root. Word-search
 * hits are extra names, so a term the walk misses can still be chosen.
 */
async function resolveF27Phrase(
  ctx: PlaceContext,
  phrase: string,
  options: AcceptFacetOptions & { roots?: string[] } = {}
): Promise<ClosedResolution> {
  const acceptOpts = { rejectUnderImplied: options.rejectUnderImplied };
  const accept = (_header: string, code: string): boolean =>
    acceptClosedDescriptor(ctx.cat, F27, code, ctx.implied, acceptOpts) === "keep" &&
    (ctx.memberTypes === null || ctx.memberTypes.has(ctx.cat.term(code)?.termType ?? ""));
  const hierarchy = ctx.cat.facetCategory(F27)?.hierarchyCode;
  const { roots } = options;
  const pool = buildClosedPickPool(ctx.cat, phrase, F27, ctx.implied, {
    allowRootFallback: false,
    rejectUnderImplied: options.rejectUnderImplied,
    termTypes: ctx.memberTypes,
  }).pool.filter(
    (hit) =>
      roots === undefined ||
      (hierarchy !== undefined && roots.some((root) => ctx.cat.isAncestor(root, hit.code, hierarchy)))
  );
  const walked = await resolveFacetWalk(ctx.cat, phrase, [F27], {
    model: ctx.model,
    accept,
    food: walkFood(ctx),
    country: ctx.country,
    seeds: pool.map((hit) => ({ header: F27, code: hit.code })),
    originRole: "made_from",
    ...(roots !== undefined ? { roots } : {}),
  });
  noteOrigin(ctx, phrase, walked.facets, walked.matches, walked.branchEntered);
  return { facet: walked.facet, facets: walked.facets, detail: walked.detail };
}

/** Surface forms to search: canned ↔ canning, dried ↔ drying. */
function searchVariants(phrase: string): string[] {
  const p = phrase.trim().toLowerCase();
  if (p === "") return [];
  const out = new Set<string>([p]);
  if (p.endsWith("ed") && p.length > 3) out.add(`${p.slice(0, -2)}ing`);
  if (p.endsWith("ing") && p.length > 4) out.add(`${p.slice(0, -3)}ed`);
  return [...out];
}

function gatherClosedHits(phrase: string, header: string): LexHit[] {
  const byCode = new Map<string, LexHit>();
  for (const variant of searchVariants(phrase)) {
    for (const hit of searchTerms(variant, {
      limit: 20,
      descriptorsOnly: true,
      facetCategory: header,
    })) {
      const prev = byCode.get(hit.code);
      if (prev === undefined || hit.score > prev.score) {
        byCode.set(hit.code, hit);
      }
    }
  }
  return [...byCode.values()];
}

/** Phrase tokens equal name tokens, ignoring order ("Juice, orange"). */
function closedExactName(phrase: string, code: string, termName: string): boolean {
  if (sameContentTokenSet(phrase, termName)) return true;
  return altNames(code).some((alt) => sameContentTokenSet(phrase, alt));
}

/** Phrase tokens all appear in the name ("organic" ⊂ "Organic production"). */
function closedNameContainsPhrase(phrase: string, code: string, termName: string): boolean {
  if (queryTokensInText(phrase, termName)) return true;
  return altNames(code).some((alt) => queryTokensInText(phrase, alt));
}

/**
 * Extra name tokens that only qualify an origin label ("Camel (as animal)"),
 * not a different head noun ("Butter nut"). Function words in the label
 * ("as") are scaffolding, not a second head.
 */
function originQualifierOnly(phrase: string, termName: string): boolean {
  if (!queryTokensInText(phrase, termName)) return false;
  const q = contentTokens(phrase);
  const extras = [...contentTokens(termName)].filter((t) => !q.has(t));
  if (extras.length === 0) return true;
  const qualifiers = new Set(["animal", "plant", "spp"]);
  return extras.every((t) => qualifiers.has(t) || FUNCTION_WORDS.has(t));
}

/**
 * Closed-facet alignment. Non-origin closed headers allow a phrase inside the
 * descriptor name (*organic* ⊂ *Organic production*). F01/F27 require an exact
 * name, a specify-the-generic narrowing of an implied descriptor, or an origin
 * qualifier form — not "butter" ⊂ "Butter nut".
 */
function closedAligned(
  phrase: string,
  hit: LexHit,
  cat: Catalogue,
  header: string,
  implied: Set<string>
): boolean {
  for (const variant of searchVariants(phrase)) {
    if (closedExactName(variant, hit.code, hit.name)) return true;
    if (!closedNameContainsPhrase(variant, hit.code, hit.name)) continue;
    if (header !== F01 && header !== F27) return true;
    if (narrowerThanImplied(cat, header, hit.code, implied)) return true;
    if (originQualifierOnly(variant, hit.name)) return true;
    if (altNames(hit.code).some((alt) => originQualifierOnly(variant, alt))) return true;
  }
  return false;
}

function rankClosedHits(
  cat: Catalogue,
  phrase: string,
  header: string,
  implied: Set<string>,
  hits: LexHit[]
): LexHit[] {
  return [...hits].sort((a, b) => {
    const aExact = searchVariants(phrase).some((v) => sameContentTokenSet(v, a.name)) ? 0 : 1;
    const bExact = searchVariants(phrase).some((v) => sameContentTokenSet(v, b.name)) ? 0 : 1;
    if (aExact !== bExact) return aExact - bExact;

    const aNarrow = narrowerThanImplied(cat, header, a.code, implied) ? 0 : 1;
    const bNarrow = narrowerThanImplied(cat, header, b.code, implied) ? 0 : 1;
    if (aNarrow !== bNarrow) return aNarrow - bNarrow;

    const aIn = closedAligned(phrase, a, cat, header, implied) ? 0 : 1;
    const bIn = closedAligned(phrase, b, cat, header, implied) ? 0 : 1;
    if (aIn !== bIn) return aIn - bIn;
    if (b.score !== a.score) return b.score - a.score;
    return a.name.length - b.name.length;
  });
}

function facetRootChildren(cat: Catalogue, header: string): LexHit[] {
  const hierarchy = cat.facetCategory(header)?.hierarchyCode;
  if (hierarchy === undefined) return [];
  const out: LexHit[] = [];
  for (const code of cat.children("root", hierarchy)) {
    if (cat.isDeprecated(code)) continue;
    if (!cat.belongsTo(code, hierarchy)) continue;
    const name = cat.term(code)?.name ?? code;
    out.push({ code, name, score: 0 });
  }
  return out;
}

/**
 * Candidate pool for closed-tree model pick when lexical alignment is absent or ambiguous.
 * Prefer accepted aligned hits; otherwise the accepted lexical hits, so the model can
 * refuse a term that only shares a word ("butter" against "Butter nut").
 * Root-children fallback is F28/F21 only.
 */
export function buildClosedPickPool(
  cat: Catalogue,
  phrase: string,
  header: string,
  implied: Set<string>,
  options: {
    allowRootFallback?: boolean;
    limit?: number;
    /** Extra candidates (e.g. embedding tips) merged into the shortlist. */
    seedHits?: LexHit[];
    rejectUnderImplied?: boolean;
    /** Only descriptors of these term types (category members); undefined = any. */
    termTypes?: ReadonlySet<string> | null;
  } = {}
): { alignedAccepted: LexHit[]; pool: LexHit[]; ranked: LexHit[] } {
  const limit = options.limit ?? 8;
  const acceptOpts = { rejectUnderImplied: options.rejectUnderImplied };
  const typeOk = (h: LexHit): boolean =>
    options.termTypes == null || options.termTypes.has(cat.term(h.code)?.termType ?? "");
  const ranked = rankClosedHits(
    cat,
    phrase,
    header,
    implied,
    gatherClosedHits(phrase, header)
  ).filter(typeOk);
  const seedHits = (options.seedHits ?? []).filter(typeOk);
  const alignedAccepted = ranked.filter(
    (h) =>
      closedAligned(phrase, h, cat, header, implied) &&
      acceptClosedDescriptor(cat, header, h.code, implied, acceptOpts) === "keep"
  );
  if (alignedAccepted.length > 0) {
    const seedAccepted = seedHits.filter(
      (h) => acceptClosedDescriptor(cat, header, h.code, implied, acceptOpts) === "keep"
    );
    const merged: LexHit[] = [];
    const seen = new Set<string>();
    for (const hit of [...alignedAccepted, ...seedAccepted]) {
      if (seen.has(hit.code)) continue;
      seen.add(hit.code);
      merged.push(hit);
    }
    return { alignedAccepted, pool: merged.slice(0, limit), ranked };
  }

  const lexicalAccepted = ranked.filter(
    (h) => acceptClosedDescriptor(cat, header, h.code, implied, acceptOpts) === "keep"
  );
  const seedAccepted = seedHits.filter(
    (h) => acceptClosedDescriptor(cat, header, h.code, implied, acceptOpts) === "keep"
  );
  const merged: LexHit[] = [];
  const seen = new Set<string>();
  for (const hit of [...seedAccepted, ...lexicalAccepted]) {
    if (seen.has(hit.code)) continue;
    seen.add(hit.code);
    merged.push(hit);
  }
  if (merged.length > 0) {
    return { alignedAccepted, pool: merged.slice(0, limit), ranked };
  }

  if (options.allowRootFallback) {
    const roots = facetRootChildren(cat, header).filter(
      (h) => acceptClosedDescriptor(cat, header, h.code, implied, acceptOpts) === "keep"
    );
    return { alignedAccepted, pool: roots.slice(0, limit), ranked };
  }

  return { alignedAccepted, pool: [], ranked };
}

async function modelPickClosedDescriptor(
  cat: Catalogue,
  phrase: string,
  header: string,
  candidates: LexHit[],
  model: string,
  country: string | null = null
): Promise<{ codes: string[]; model: string; detail: Record<string, unknown> }> {
  const allowed = new Set(candidates.map((c) => c.code));
  const withCountry = country !== null;
  const payload = {
    phrase,
    candidates: candidates.map((c) => {
      const term = cat.term(c.code);
      const alts = altNames(c.code);
      return {
        code: c.code,
        name: term?.name ?? c.name,
        ...(alts.length > 0 ? { alts } : {}),
        ...(term?.scopeNote?.trim()
          ? { codingGuidance: term.scopeNote.trim() }
          : {}),
      };
    }),
  };
  const picked = await chatJson({
    model,
    system: systemClosedPick(withCountry),
    user: JSON.stringify(
      { ...payload, ...(withCountry ? { country } : {}) },
      null,
      2
    ),
  });
  const code = pickAllowedCode(picked.content, allowed);
  return {
    codes: code === null ? [] : [code],
    model: picked.model,
    detail: {
      phrase,
      header,
      via: "closed_model_pick",
      candidates: candidates.map((c) => ({ code: c.code, name: c.name })),
      picked: code,
    },
  };
}

type ClosedResolution = {
  facet: FacetDescriptorRef | null;
  facets: FacetDescriptorRef[];
  detail: Record<string, unknown>;
};

function closedFacetResult(
  cat: Catalogue,
  header: string,
  phrase: string,
  hit: LexHit,
  extra: Record<string, unknown> = {}
): ClosedResolution {
  const name = cat.term(hit.code)?.name ?? hit.name;
  const facet = { header, code: hit.code, name };
  return {
    facet,
    facets: [facet],
    detail: { phrase, header, resolved: hit.code, name, verdict: "keep", ...extra },
  };
}

function facetsForCodes(
  cat: Catalogue,
  header: string,
  codes: string[],
  pool: LexHit[]
): FacetDescriptorRef[] {
  return codes.map((code) => {
    const hit = pool.find((candidate) => candidate.code === code);
    return {
      header,
      code,
      name: cat.term(code)?.name ?? hit?.name ?? code,
    };
  });
}

/**
 * Closed facet place: lexical first; model pick among the shortlist when aligned is
 * empty or ambiguous. Root-children fallback only for F28/F21.
 */
async function resolveClosedFacetPhrase(
  cat: Catalogue,
  phrase: string,
  header: string,
  implied: Set<string>,
  options: {
    model?: string;
    allowRootFallback?: boolean;
    seedHits?: LexHit[];
    rejectUnderImplied?: boolean;
    termTypes?: ReadonlySet<string> | null;
    /** English country name, when the caller passed one. */
    country?: string | null;
  } = {}
): Promise<ClosedResolution> {
  const allowRootFallback =
    options.allowRootFallback ?? (header === F28 || header === F21);
  const built = buildClosedPickPool(cat, phrase, header, implied, {
    allowRootFallback,
    seedHits: options.seedHits,
    rejectUnderImplied: options.rejectUnderImplied,
    termTypes: options.termTypes,
  });
  const ranked = built.ranked;
  // §5.2: a hierarchy descriptor loses to any other detail level in the same choice.
  const choice = built.pool.length > 0 ? built.pool : built.alignedAccepted;
  const heldBack = hierarchyDescriptorsHeldBack(cat, choice);
  const drop = new Set(heldBack.map((hit) => hit.code));
  const alignedAccepted =
    drop.size === 0
      ? built.alignedAccepted
      : built.alignedAccepted.filter((hit) => !drop.has(hit.code));
  const pool = drop.size === 0 ? built.pool : built.pool.filter((hit) => !drop.has(hit.code));

  // Unique exact lexical hit — no model call. Partial name containment
  // (*chocolate* ⊂ *Chocolate coating*) still needs a model refuse/accept.
  if (alignedAccepted.length === 1) {
    const only = alignedAccepted[0]!;
    const exact = searchVariants(phrase).some((v) =>
      closedExactName(v, only.code, only.name)
    );
    if (exact) {
      return closedFacetResult(cat, header, phrase, only);
    }
  }

  // Ambiguous aligned set, unique partial, or weak/no alignment — model pick.
  const pickPool = pool.length > 0 ? pool : alignedAccepted;
  if (pickPool.length > 0 && options.model !== undefined && options.model.trim() !== "") {
    const picked = await modelPickClosedDescriptor(
      cat,
      phrase,
      header,
      pickPool,
      options.model,
      options.country ?? null
    );
    const facets = facetsForCodes(cat, header, picked.codes, pickPool);
    if (facets.length > 0) {
      const facet = facets[0]!;
      return {
        facet,
        facets,
        detail: {
          ...picked.detail,
          resolved: facets.length === 1 ? facet.code : facets.map((item) => item.code),
          ...(facets.length === 1 ? { name: facet.name } : {}),
          verdict: "keep",
        },
      };
    }
    return {
      facet: null,
      facets: [],
      detail: {
        ...picked.detail,
        resolved: null,
        ranked: ranked.slice(0, 5).map((h) => ({ code: h.code, name: h.name })),
      },
    };
  }

  if (alignedAccepted.length > 0) {
    const only = alignedAccepted[0]!;
    const exact = searchVariants(phrase).some((v) =>
      closedExactName(v, only.code, only.name)
    );
    if (exact || alignedAccepted.length > 1) {
      return closedFacetResult(cat, header, phrase, only);
    }
  }

  return {
    facet: null,
    facets: [],
    detail: {
      phrase,
      header,
      resolved: null,
      hits: ranked.slice(0, 5).map((h) => ({ code: h.code, name: h.name })),
    },
  };
}

function hierarchyDepth(cat: Catalogue, header: string, code: string): number {
  const hierarchy = cat.facetCategory(header)?.hierarchyCode;
  if (hierarchy === undefined) return 0;
  let depth = 0;
  let current: string | null = code;
  const seen = new Set<string>();
  while (current !== null && !seen.has(current)) {
    seen.add(current);
    current = cat.parent(current, hierarchy);
    if (current !== null) depth += 1;
  }
  return depth;
}

/** Higher = keep when a single-cardinality header has several candidates. */
function compareFacetInformativeness(
  cat: Catalogue,
  header: string,
  a: FacetDescriptorRef,
  b: FacetDescriptorRef,
  implied: Set<string>
): number {
  const aNarrow = narrowerThanImplied(cat, header, a.code, implied) ? 1 : 0;
  const bNarrow = narrowerThanImplied(cat, header, b.code, implied) ? 1 : 0;
  if (aNarrow !== bNarrow) return bNarrow - aNarrow;
  const aDepth = hierarchyDepth(cat, header, a.code);
  const bDepth = hierarchyDepth(cat, header, b.code);
  if (aDepth !== bDepth) return bDepth - aDepth;
  return a.name.length - b.name.length;
}

function acceptPlacedFacet(
  cat: Catalogue,
  facet: FacetDescriptorRef,
  implied: Set<string>,
  impliedF04: string[],
  options: AcceptFacetOptions
): "keep" | string {
  if (facet.header === F04) {
    return acceptF04Descriptor(cat, facet.code, impliedF04, options);
  }
  return acceptClosedDescriptor(cat, facet.header, facet.code, implied, options);
}

export interface CleanupDrop {
  facet: FacetDescriptorRef;
  reason: string;
}

/**
 * The fortification-agent already names the substance and the use.
 * The same term as an ingredient restates the substance, and Fortified
 * only says an agent was added. Both go when the agent is recorded.
 * An ingredient with no agent, and a bare Fortified, stay.
 */
function dropRepeatedFortification(
  facets: FacetDescriptorRef[],
  dropped: CleanupDrop[]
): FacetDescriptorRef[] {
  const agentCodes = new Set(
    facets.filter((facet) => facet.header === F09).map((facet) => facet.code)
  );
  let kept = facets.filter((facet) => {
    if (facet.header === F04 && agentCodes.has(facet.code)) {
      dropped.push({ facet, reason: "same_as_fortification_agent" });
      return false;
    }
    return true;
  });
  if (!kept.some((facet) => facet.header === F09)) return kept;
  return kept.filter((facet) => {
    if (facet.header === F10 && facet.code === F10_FORTIFIED) {
      dropped.push({ facet, reason: "fortified_when_agent_named" });
      return false;
    }
    return true;
  });
}

/**
 * A generic raw commodity or derivative with several source commodities is
 * EFSA's code for a mixture of the same nature (guidance 2015, 5.4.3 and
 * 5.7.1), so the code already says the foods were combined.
 */
function dropCombiningInSameNatureMix(
  cat: Catalogue,
  facets: FacetDescriptorRef[],
  baseCode: string | undefined,
  dropped: CleanupDrop[]
): FacetDescriptorRef[] {
  const base = baseCode !== undefined ? cat.term(baseCode) : undefined;
  if (base === undefined) return facets;
  if (!SAME_NATURE_MIX_TERM_TYPES.has(base.termType ?? "") || base.detailLevel !== "M") return facets;
  if (facets.filter((facet) => facet.header === F27).length < 2) return facets;
  return facets.filter((facet) => {
    if (facet.header === F28 && COMBINING_PROCESSES.has(facet.code)) {
      dropped.push({ facet, reason: "same_nature_mix" });
      return false;
    }
    return true;
  });
}

/** Split off each descriptor that is a group above another one of the same facet. */
export function dropBroaderInFacet(
  cat: Catalogue,
  facets: readonly FacetDescriptorRef[]
): { kept: FacetDescriptorRef[]; broader: FacetDescriptorRef[] } {
  const kept: FacetDescriptorRef[] = [];
  const broader: FacetDescriptorRef[] = [];
  for (const facet of facets) {
    const hierarchy = cat.facetCategory(facet.header)?.hierarchyCode;
    const isBroader =
      hierarchy !== undefined &&
      facets.some(
        (other) =>
          other.header === facet.header &&
          other.code !== facet.code &&
          cat.isAncestor(facet.code, other.code, hierarchy)
      );
    (isBroader ? broader : kept).push(facet);
  }
  return { kept, broader };
}

/**
 * Post-place cleanup: implicits rule, drop broader-than-sibling within a header,
 * and for single-cardinality headers keep the most informative descriptor.
 * Then drop an ingredient that repeats a fortification-agent, Fortified when a
 * named agent remains, and Mixing or Blending in a same-nature mixture.
 */
export function cleanupFacets(
  cat: Catalogue,
  facets: FacetDescriptorRef[],
  implied: Set<string>,
  options: AcceptFacetOptions = {}
): { facets: FacetDescriptorRef[]; dropped: CleanupDrop[] } {
  const impliedF04 = [...implied]
    .filter((key) => key.startsWith(`${F04}.`))
    .map((key) => key.slice(F04.length + 1));
  const dropped: CleanupDrop[] = [];

  let kept: FacetDescriptorRef[] = [];
  for (const placed of facets) {
    const facet = rawIntendedUseOnRawCommodity(cat, options.baseTermType ?? null, placed);
    if (facet !== placed) {
      dropped.push({ facet: placed, reason: "raw_on_rpc" });
      if (kept.some((other) => other.header === facet.header && other.code === facet.code)) continue;
    }
    const verdict = acceptPlacedFacet(cat, facet, implied, impliedF04, options);
    if (verdict !== "keep") {
      dropped.push({ facet, reason: verdict });
      continue;
    }
    kept.push(facet);
  }

  const narrowest = dropBroaderInFacet(cat, kept);
  for (const facet of narrowest.broader) dropped.push({ facet, reason: "broader_than_added" });
  kept = narrowest.kept;

  const lookup = catalogueLookup(cat);
  const bySlot = new Map<string, FacetDescriptorRef[]>();
  for (const facet of kept) {
    const slot =
      cardinalityKey(lookup, facet.header, facet.code) ?? `${facet.header}.${facet.code}`;
    const group = bySlot.get(slot) ?? [];
    group.push(facet);
    bySlot.set(slot, group);
  }

  const out: FacetDescriptorRef[] = [];
  for (const group of bySlot.values()) {
    if (group.length > 1) {
      const header = group[0]!.header;
      const ranked = [...group].sort((a, b) =>
        compareFacetInformativeness(cat, header, a, b, implied)
      );
      const winner = ranked[0]!;
      out.push(winner);
      for (const extra of ranked.slice(1)) {
        dropped.push({ facet: extra, reason: "cardinality_single" });
      }
    } else {
      out.push(...group);
    }
  }

  const fortification = dropRepeatedFortification(out, dropped);
  return {
    facets: dropCombiningInSameNatureMix(cat, fortification, options.baseCode, dropped),
    dropped,
  };
}

function recordedKey(facet: { header: string; code: string }): string {
  return `${facet.header}.${facet.code}`;
}

export interface BaseTermPayload {
  name: string;
  note: string;
  implied: Array<{ name: string; note?: string }>;
}

/** The base term as the adds question sees it: name, note and implied descriptors. */
export function baseTermPayload(cat: Catalogue, baseCode: string, baseName: string): BaseTermPayload {
  const implied = cat.impliedFacets(baseCode).map((key) => {
    const [header, code] = key.split(".");
    const note = (cat.term(code!)?.scopeNote ?? "").trim();
    return {
      name: `${cat.facetCategory(header!)?.label ?? header}: ${cat.term(code!)?.name ?? code}`,
      ...(note ? { note } : {}),
    };
  });
  return { name: baseName, note: (cat.term(baseCode)?.scopeNote ?? "").trim(), implied };
}

/** A chosen descriptor as the adds question sees it, with its list's role. */
export function descriptorPayload(
  cat: Catalogue,
  facet: FacetDescriptorRef
): { name: string; note?: string; list: { name: string; role: string } } {
  const note = cat.term(facet.code)?.scopeNote?.trim();
  const category = cat.facetCategory(facet.header);
  return {
    name: facet.name,
    ...(note ? { note } : {}),
    list: { name: category?.label ?? facet.header, role: firstSentence(category?.scopeNote) },
  };
}

/**
 * Drop the descriptors the reply named, when they were offered. Generic-term
 * is never offered, so a reply that names it changes nothing.
 */
export function dropIncludedDescriptors(
  facets: readonly FacetDescriptorRef[],
  dropCodes: readonly string[]
): { facets: FacetDescriptorRef[]; dropped: FacetDescriptorRef[] } {
  const offered = new Set(facets.filter((facet) => facet.header !== F26).map(recordedKey));
  const drop = new Set(dropCodes.filter((code) => offered.has(code)));
  const kept: FacetDescriptorRef[] = [];
  const dropped: FacetDescriptorRef[] = [];
  for (const facet of facets) {
    if (drop.has(recordedKey(facet))) dropped.push(facet);
    else kept.push(facet);
  }
  return { facets: kept, dropped };
}

/**
 * Drop each descriptor that says nothing the base term does not already say.
 * Redundancy between descriptors of one facet is cleanup's job; descriptors of
 * different facets each answer their own question, so neither is asked about
 * the other. Generic-term is never asked, and a descriptor kept beside a more
 * precise source stays whatever the reply says.
 */
async function askDescriptorsAdd(
  ctx: PlaceContext,
  facets: FacetDescriptorRef[]
): Promise<{ facets: FacetDescriptorRef[]; detail: Record<string, unknown> } | null> {
  const eligible = facets.filter(
    (facet) => facet.header !== F26 && !ctx.protectedFacets.has(recordedKey(facet))
  );
  // Narrower than an implied descriptor already adds detail; the gate must not drop it.
  const heldBack: FacetDescriptorRef[] = [];
  const offered: FacetDescriptorRef[] = [];
  for (const facet of eligible) {
    if (narrowerThanImplied(ctx.cat, facet.header, facet.code, ctx.implied)) heldBack.push(facet);
    else offered.push(facet);
  }
  if (offered.length === 0) {
    if (heldBack.length === 0) return null;
    return {
      facets,
      detail: {
        asked: [],
        heldBack: heldBack.map((facet) => ({
          header: facet.header,
          code: facet.code,
          name: facet.name,
          reason: "narrower_than_implied",
        })),
        keep: facets.filter((facet) => facet.header !== F26).map(recordedKey),
        drop: [],
      },
    };
  }
  const baseTerm = baseTermPayload(ctx.cat, ctx.baseCode, ctx.baseName);
  const asked = await Promise.all(
    offered.map(async (facet) => {
      const reply = await chatJson({
        model: ctx.model,
        system: systemDescriptorAdds(),
        user: JSON.stringify({ baseTerm, descriptor: descriptorPayload(ctx.cat, facet) }, null, 2),
      });
      return { key: recordedKey(facet), model: reply.model, adds: parseAdds(reply.content) };
    })
  );
  const applied = dropIncludedDescriptors(
    facets,
    asked.filter((a) => a.adds === false).map((a) => a.key)
  );
  for (const facet of applied.dropped) ctx.seenCodes.delete(recordedKey(facet));
  ctx.facets = applied.facets;
  return {
    facets: applied.facets,
    detail: {
      model: asked[0]!.model,
      asked: asked.map(({ key, adds }) => ({ key, adds })),
      ...(heldBack.length > 0
        ? {
            heldBack: heldBack.map((facet) => ({
              header: facet.header,
              code: facet.code,
              name: facet.name,
              reason: "narrower_than_implied",
            })),
          }
        : {}),
      keep: applied.facets.filter((facet) => facet.header !== F26).map(recordedKey),
      drop: applied.dropped.map((facet) => ({ header: facet.header, code: facet.code, name: facet.name })),
    },
  };
}

/**
 * A raw primary commodity is already unheated. The walk may still choose
 * Raw, no heat treatment; it is not recorded on that base.
 */
export function rawNoHeatOnRawCommodity(
  baseTermType: string | null,
  facet: { header: string; code: string }
): boolean {
  return baseTermType === "r" && facet.header === F28 && facet.code === RAW_NO_HEAT;
}

/**
 * An intended use that also says raw, on a raw primary commodity, which is
 * raw already: the same use without raw. Any other descriptor is returned as is.
 */
export function rawIntendedUseOnRawCommodity(
  cat: Catalogue,
  baseTermType: string | null,
  facet: FacetDescriptorRef
): FacetDescriptorRef {
  const code = baseTermType === "r" && facet.header === F24 ? RAW_INTENDED_USE.get(facet.code) : undefined;
  if (code === undefined) return facet;
  return { header: F24, code, name: cat.term(code)?.name ?? code };
}

/** Why `addFacet` would not record this descriptor, or null when it would. */
function facetRefusal(ctx: PlaceContext, facet: FacetDescriptorRef): string | null {
  if (rawNoHeatOnRawCommodity(ctx.baseTermType, facet)) return "raw_on_rpc";
  if (redundantCommoditySource(ctx, facet)) return "commodity_source";
  if (ctx.seenCodes.has(`${facet.header}.${facet.code}`)) return "already_added";
  const slot = cardinalityKey(catalogueLookup(ctx.cat), facet.header, facet.code);
  if (slot !== null && ctx.limitedSlots.has(slot)) return "slot_taken";
  return null;
}

function addFacet(ctx: PlaceContext, facet: FacetDescriptorRef): boolean {
  if (facetRefusal(ctx, facet) !== null) return false;
  const key = `${facet.header}.${facet.code}`;
  const slot = cardinalityKey(catalogueLookup(ctx.cat), facet.header, facet.code);
  ctx.seenCodes.add(key);
  if (slot !== null) ctx.limitedSlots.add(slot);
  ctx.facets.push(facet);
  return true;
}

function removeFacet(ctx: PlaceContext, facet: FacetDescriptorRef): void {
  const key = `${facet.header}.${facet.code}`;
  ctx.seenCodes.delete(key);
  const slot = cardinalityKey(catalogueLookup(ctx.cat), facet.header, facet.code);
  if (slot !== null) ctx.limitedSlots.delete(slot);
  const index = ctx.facets.findIndex(
    (item) => item.header === facet.header && item.code === facet.code
  );
  if (index !== -1) ctx.facets.splice(index, 1);
}

function facetDetail(ctx: PlaceContext, facet: FacetDescriptorRef): string | null {
  return ctx.cat.term(facet.code)?.detailLevel ?? null;
}

function pushFreeText(entries: FreeTextEntry[], label: string, value: string): void {
  const lab = label.trim() || "note";
  const val = value.trim();
  if (val === "") return;
  const valNorm = val.toLowerCase();
  if (entries.some((e) => e.value.trim().toLowerCase() === valNorm)) return;
  if (entries.some((e) => e.label === lab && e.value === val)) return;
  entries.push({ label: lab, value: val });
}

/**
 * Groups that contain every code, nearest first.
 * A choice among goat milk, sheep milk, and camel milk shares Milk.
 */
export function sharedGroups(
  cat: Catalogue,
  header: string,
  codes: string[]
): FacetDescriptorRef[] {
  return sharedGroupsRead(cat, header, codes).groups;
}

/**
 * Shared groups, and the raw commodity each derivative was read as when only
 * that reading gives the codes a shared group (empty otherwise).
 */
export function sharedGroupsRead(
  cat: Catalogue,
  header: string,
  codes: string[]
): { groups: FacetDescriptorRef[]; asRaw: Map<string, string> } {
  const asRaw = new Map<string, string>();
  const hierarchy = cat.facetCategory(header)?.hierarchyCode;
  if (hierarchy === undefined || codes.length < 2) return { groups: [], asRaw };
  const ancestors = (code: string): string[] => {
    const chain: string[] = [];
    let current = cat.parent(code, hierarchy);
    while (current !== null && !chain.includes(current)) {
      chain.push(current);
      current = cat.parent(current, hierarchy);
    }
    return chain;
  };
  const groupsOf = (chains: string[][]): FacetDescriptorRef[] => {
    const [first, ...rest] = chains;
    if (first === undefined) return [];
    const out: FacetDescriptorRef[] = [];
    for (const code of first) {
      if (!rest.every((chain) => chain.includes(code))) continue;
      if (!cat.isReportable(code, hierarchy)) continue;
      if (acceptClosedDescriptor(cat, header, code, new Set()) !== "keep") continue;
      out.push({ header, code, name: cat.term(code)?.name ?? code });
    }
    return out;
  };
  const shared = groupsOf(codes.map(ancestors));
  if (shared.length > 0) return { groups: shared, asRaw };
  // A flavouring ingredient counts as its raw commodity even when added dried
  // or prepared (EFSA guidance 5.13), so a derivative also stands for its
  // source commodity and that commodity's groups. Read that way, a named code
  // can itself cover the others.
  const groups = groupsOf(
    codes.map((code) => {
      const chain = [code, ...ancestors(code)];
      for (const key of cat.impliedFacets(code)) {
        const [h, source] = key.split(".");
        if (h !== "F27" || source === undefined || source === code) continue;
        asRaw.set(code, source);
        for (const item of [source, ...ancestors(source)]) if (!chain.includes(item)) chain.push(item);
      }
      return chain;
    })
  );
  if (groups.length === 0) asRaw.clear();
  return { groups, asRaw };
}

export type PhrasePresence = "each" | "one";

/** `{"presence":"each"|"one"}`. */
export function parsePhrasePresence(content: unknown): PhrasePresence | null {
  if (content === null || typeof content !== "object") return null;
  const raw = (content as { presence?: unknown }).presence;
  return raw === "each" || raw === "one" ? raw : null;
}

function systemPhrasePresence(withCountry: boolean): string {
  return `You are an expert in food classification.

Given:
- \`food\`: the food as described.
- \`phrase\`: the words that name the terms.
- \`terms\`: the named terms, each with a \`code\` and a \`name\`.
${countryBlock(withCountry, "food")}
Does the phrase state that each of them is present, or that one of them is present?

Reply with JSON only:
{"presence":"each"|"one"}

${catalogueSenses(withCountry)}
`;
}

function systemSharedGroup(withCountry: boolean): string {
  return `You are an expert in food classification.

Given:
- \`food\`: the food as described.
- \`phrase\`: the words that name the choice.
- \`named\`: the foods the phrase chooses among, each with a \`code\` and a \`name\`.
- \`groups\`: groups that contain all of them, nearest first. Each has a \`code\` and a \`name\`.
${countryBlock(withCountry, "food")}
Which nearest group, if any, stays true whichever of those foods it was?

Reply with JSON only:
{"code":"<code>"|null}

${catalogueSenses(withCountry)}
`;
}

/**
 * On a category, several sources for one phrase are a choice: each food in the
 * group comes from one of them. They are replaced by the nearest group above
 * them all in that facet's hierarchy, unless the base term already carries it,
 * and the words go to free text, since a shared group loses their detail.
 */
async function settleCategorySources(
  ctx: PlaceContext,
  phrase: string,
  facets: FacetDescriptorRef[],
  attempts: Record<string, unknown>[]
): Promise<FacetDescriptorRef[]> {
  if (ctx.descriptionKind !== "category") return facets;
  const out: FacetDescriptorRef[] = [];
  for (const header of [...new Set(facets.map((facet) => facet.header))]) {
    const group = facets.filter((facet) => facet.header === header);
    if (group.length < 2 || (header !== F27 && header !== F01)) {
      out.push(...group);
      continue;
    }
    const nearest = sharedGroups(ctx.cat, header, group.map((facet) => facet.code))[0] ?? null;
    const kept =
      nearest !== null &&
      acceptClosedDescriptor(ctx.cat, nearest.header, nearest.code, ctx.implied) === "keep";
    attempts.push({
      via: "category_sources",
      phrase,
      header,
      named: group.map((facet) => facet.code),
      nearest: nearest?.code ?? null,
      kept,
    });
    if (kept) out.push(nearest);
    pushFreeText(ctx.freeText, "member", phrase);
  }
  return out;
}

/**
 * Several terms of one facet: each is recorded, or the phrase is a choice and
 * they are replaced by one shared group (or by nothing).
 */
async function settlePhraseChoice(
  ctx: PlaceContext,
  phrase: string,
  facets: FacetDescriptorRef[],
  attempts: Record<string, unknown>[],
  /** This list is already known to be a choice, so skip the each-or-one question. */
  choiceHeader: string | null = null
): Promise<FacetDescriptorRef[]> {
  const withCountry = ctx.country !== null && ctx.country !== "";
  const out: FacetDescriptorRef[] = [];
  facets = await settleCategorySources(ctx, phrase, facets, attempts);
  const headers: string[] = [];
  for (const facet of facets) {
    if (!headers.includes(facet.header)) headers.push(facet.header);
  }
  for (const header of headers) {
    let group = facets.filter((facet) => facet.header === header);
    if (group.length < 2) {
      out.push(...group);
      continue;
    }
    if (header === choiceHeader) {
      const climbed = await climbChoice(ctx, phrase, header, group, attempts);
      out.push(...climbed);
      continue;
    }
    const narrowest = dropBroaderInFacet(ctx.cat, group);
    if (narrowest.broader.length > 0) {
      attempts.push({
        via: "broader_in_phrase",
        phrase,
        header,
        dropped: narrowest.broader.map((facet) => facet.code),
      });
      group = narrowest.kept;
      if (group.length < 2) {
        out.push(...group);
        continue;
      }
    }
    const asked = await chatJson({
      model: ctx.model,
      system: systemPhrasePresence(withCountry),
      user: JSON.stringify(
        {
          food: ctx.input,
          ...(withCountry ? { country: ctx.country } : {}),
          phrase,
          terms: group.map((facet) => ({ code: facet.code, name: facet.name })),
        },
        null,
        2
      ),
    });
    const presence = parsePhrasePresence(asked.content);
    attempts.push({
      via: "phrase_presence",
      phrase,
      header,
      terms: group.map((facet) => facet.code),
      presence,
      model: asked.model,
    });
    if (presence !== "one") {
      out.push(...group);
      continue;
    }
    out.push(...(await climbChoice(ctx, phrase, header, group, attempts)));
  }
  return out;
}

/** Replace a choice with the nearest shared group, or with nothing. */
async function climbChoice(
  ctx: PlaceContext,
  phrase: string,
  header: string,
  group: FacetDescriptorRef[],
  attempts: Record<string, unknown>[]
): Promise<FacetDescriptorRef[]> {
  const withCountry = ctx.country !== null && ctx.country !== "";
  const { groups, asRaw } = sharedGroupsRead(ctx.cat, header, group.map((facet) => facet.code));
  const named = group.map((facet) => {
    const raw = asRaw.get(facet.code);
    return raw === undefined
      ? { code: facet.code, name: facet.name }
      : { code: raw, name: ctx.cat.term(raw)?.name ?? raw };
  });
  if (groups.length === 0) {
    attempts.push({ via: "choice_climb", phrase, header, groups: [], picked: null });
    return [];
  }
  const allowed = new Set(groups.map((facet) => facet.code));
  const climbed = await chatJson({
    model: ctx.model,
    system: systemSharedGroup(withCountry),
    user: JSON.stringify(
      {
        food: ctx.input,
        ...(withCountry ? { country: ctx.country } : {}),
        phrase,
        named,
        groups: groups.map((facet) => ({ code: facet.code, name: facet.name })),
      },
      null,
      2
    ),
  });
  const code = pickAllowedCode(climbed.content, allowed);
  const facet = code === null ? null : (groups.find((item) => item.code === code) ?? null);
  attempts.push({
    via: "choice_climb",
    phrase,
    header,
    groups: groups.map((item) => ({ code: item.code, name: item.name })),
    ...(asRaw.size > 0 ? { asRaw: Object.fromEntries(asRaw) } : {}),
    picked: code,
    model: climbed.model,
  });
  return facet === null ? [] : [facet];
}

/**
 * Ingredients named on either side of "or".
 * Empty when a side has no ingredient, so one side is not recorded as the fat.
 */
function orChoiceFacets(
  ctx: PlaceContext,
  phrase: string
): { facets: FacetDescriptorRef[]; detail: Record<string, unknown> } | null {
  const sides = orAlternatives(phrase);
  if (sides === null) return null;
  const facets: FacetDescriptorRef[] = [];
  const resolved: Array<{ side: string; code: string | null; name?: string }> = [];
  for (const side of sides) {
    const hit = recallIngredF04(ctx.cat, side, ctx.impliedF04, {
      baseCode: ctx.baseCode,
      baseTermType: ctx.baseTermType,
      phrase: side,
    })[0];
    resolved.push({
      side,
      code: hit?.code ?? null,
      ...(hit !== undefined ? { name: hit.name } : {}),
    });
    if (hit !== undefined && !facets.some((facet) => facet.code === hit.code)) {
      facets.push({ header: F04, code: hit.code, name: hit.name });
    }
  }
  const complete = resolved.every((side) => side.code !== null) && facets.length >= 2;
  return {
    facets: complete ? facets : [],
    detail: { via: "or_alternatives", sides, resolved, complete },
  };
}

/**
 * Source facet. A raw commodity whose base term implies a source can only be
 * narrowed below that source, so the whole description is walked down from it
 * once and each phrase is offered the result. Otherwise the natural-source
 * tree is walked for the phrase; name search only finds the entry.
 */
async function resolveSourcePhrase(ctx: PlaceContext, lookup: string): Promise<ClosedResolution> {
  const impliedSource = ctx.baseTermType === "r" ? impliedSourceOf(ctx.cat, ctx.baseCode) : null;
  if (impliedSource !== null) {
    const first = ctx.narrowedSource === null;
    ctx.narrowedSource ??= narrowImpliedSource(ctx.cat, ctx.input, ctx.baseCode, impliedSource, {
      model: ctx.model,
      country: ctx.country,
    });
    const narrowed = await ctx.narrowedSource;
    const facets = narrowed.facet === null ? [] : [narrowed.facet];
    noteOrigin(
      ctx,
      lookup,
      facets,
      narrowed.facet === null ? {} : { [narrowed.facet.code]: narrowed.match },
      false
    );
    return {
      facet: narrowed.facet,
      facets,
      detail: first
        ? narrowed.detail
        : { via: "implied_source_walk", phrase: lookup, resolved: narrowed.facet?.code ?? null, shared: true },
    };
  }
  const walked = await resolveSourceWalk(ctx.cat, lookup, {
    model: ctx.model,
    country: ctx.country,
    implied: ctx.implied,
    description: ctx.input,
  });
  const facets = walked.facet === null ? [] : [walked.facet];
  noteOrigin(
    ctx,
    lookup,
    facets,
    walked.facet === null ? {} : { [walked.facet.code]: walked.match },
    walked.branchEntered
  );
  return { facet: walked.facet, facets, detail: walked.detail };
}

/**
 * Origin route: base type (or the model) orders F01 / F27 / F04; the first role
 * that places wins. A repeatable list may place several terms. When committing,
 * a choice among them is recorded as one shared group, or as nothing.
 */
async function placeOrigin(
  ctx: PlaceContext,
  lookup: string,
  kind: GapPropertyKind,
  rejectUnderImplied: boolean,
  attempts: Record<string, unknown>[],
  commit = true
): Promise<{ facets: FacetDescriptorRef[]; role: OriginRole | null }> {
  const routed = await originRolesFor(ctx, lookup, kind);
  const roles = routed.roles;
  attempts.push(routed.detail);
  for (const role of roles) {
    const resolved =
      role === "contains"
        ? await resolveF04Phrase(ctx, lookup, { rejectUnderImplied })
        : role === "made_from"
          ? await resolveF27Phrase(ctx, lookup, { rejectUnderImplied })
          : await resolveSourcePhrase(ctx, lookup);
    attempts.push(resolved.detail);
    if (resolved.facets.length === 0) continue;
    const facets = commit
      ? await settlePhraseChoice(ctx, lookup, resolved.facets, attempts)
      : resolved.facets;
    if (commit) {
      for (const facet of facets) addFacet(ctx, facet);
    }
    return { facets, role };
  }
  return { facets: [], role: roles[0] ?? null };
}

/**
 * Place a kind-tagged property (no cross-kind fall-through).
 * unsorted: facet picker → every picked facet placed (origin picks via the
 * origin route with the catalogue-style `name`; Facets dimensions walked with
 * the input phrase).
 * ingredient/source/made_from: origin role → F01 / F27 / F04.
 * added: F04 only.
 * Lookups use the property's catalogue-style `name` when the model gave one.
 * process: F28 Facets walk.
 * side: free text only (no plate-companion facet in MTX).
 * other: Facets dimension open → walk selected headers (excl. F07/F09/F11/F26).
 * onMiss: essence drops; input vs base → free text.
 *
 * Runs as two passes (placeFacetsPass, then finishPlacement) so a caller can
 * place every property's Facets dimensions before any origin facet.
 */
async function placeByKind(
  ctx: PlaceContext,
  property: GapProperty,
  onMiss: "freeText" | "drop" = "freeText"
): Promise<Record<string, unknown>> {
  return finishPlacement(ctx, await placeFacetsPass(ctx, property, onMiss));
}

/**
 * Facets whose descriptor names a food in a role (packed in it).
 * The role is the more specific statement, so it replaces F04 for that food.
 */
const ROLE_FACET_HEADERS = new Set(["F06"]);

/** A property after its Facets pass; origin placement and fallbacks are still to come. */
interface FacetsPass {
  property: GapProperty;
  onMiss: "freeText" | "drop";
  /** Essence / name meaning: F04 uses specify-vs-restate under an implied parent.
   * Origin trees (F01/F27) must still allow naming a child organism/commodity
   * under a broad implied source (deer under mammals-as-animal). */
  rejectUnderImplied: boolean;
  attempts: Record<string, unknown>[];
  placed: FacetDescriptorRef[];
  /** Origin routes still to try: picker extras, or the property's own kind. */
  originKinds: GapPropertyKind[];
  walkedHeaders: string[];
  member: boolean;
  otherLabel: string | null;
  /** Set when the Facets pass already settled the property. */
  result: Record<string, unknown> | null;
}

function claimedByRole(pass: FacetsPass): boolean {
  return pass.placed.some((f) => ROLE_FACET_HEADERS.has(f.header));
}

function contentWords(text: string): Set<string> {
  return new Set([...contentTokens(text)].filter((t) => !FUNCTION_WORDS.has(t)));
}

/** Every content word of `inner` appears in `outer` ("brine" in "in brine"). */
export function wordsWithin(inner: string, outer: string): boolean {
  const words = contentWords(inner);
  if (words.size === 0) return false;
  const outerWords = contentWords(outer);
  for (const w of words) if (!outerWords.has(w)) return false;
  return true;
}

export type OriginSlotMatch =
  | { match: "role"; phrase: string }
  | { match: "slot"; phrase: string }
  | { match: "alone" };

/**
 * Where a name's origin entry goes among the collected attributes.
 * A role claim (packed in it, risky in it) keeps the entry out. The same
 * words join that attribute. Anything else is the name's own differentia.
 */
export function matchOriginEntry(
  entry: string,
  slots: Array<{ phrase: string; roleClaim: boolean }>
): OriginSlotMatch {
  const overlaps = (phrase: string) => wordsWithin(entry, phrase) || wordsWithin(phrase, entry);
  const role = slots.find((slot) => slot.roleClaim && overlaps(slot.phrase));
  if (role !== undefined) return { match: "role", phrase: role.phrase };
  const slot = slots.find((slot) => overlaps(slot.phrase));
  if (slot !== undefined) return { match: "slot", phrase: slot.phrase };
  return { match: "alone" };
}

async function placeFacetsPass(
  ctx: PlaceContext,
  property: GapProperty,
  onMiss: "freeText" | "drop"
): Promise<FacetsPass> {
  const { phrase, kind } = property;
  const lookup = property.name ?? phrase;
  const food = walkFood(ctx);
  const attempts: Record<string, unknown>[] = [];
  const rejectUnderImplied = onMiss === "drop";
  // Implied descriptors stay on offer, so a property the base term already says
  // can be matched to them and dropped rather than to a neighbouring descriptor.
  const walkAccept = (header: string, code: string): boolean => {
    const verdict = acceptClosedDescriptor(ctx.cat, header, code, ctx.implied, { rejectUnderImplied });
    return verdict === "keep" || verdict === "restate";
  };
  const restatesImplied = (facet: FacetDescriptorRef): boolean =>
    acceptClosedDescriptor(ctx.cat, facet.header, facet.code, ctx.implied) === "restate";
  const pass: FacetsPass = {
    property,
    onMiss,
    rejectUnderImplied,
    attempts,
    placed: [],
    originKinds: [],
    walkedHeaders: [],
    member: false,
    otherLabel: null,
    result: null,
  };
  const settle = (result: Record<string, unknown>): FacetsPass => ({ ...pass, result });

  if (kind === "side") {
    if (onMiss === "drop") {
      return settle({ phrase, kind, placed: "dropped", attempts });
    }
    const value = phrase.replace(/^(with|and)\s+/i, "").trim() || phrase;
    pushFreeText(ctx.freeText, "side", value);
    return settle({
      phrase,
      kind,
      placed: "freeText",
      freeText: { label: "side", value },
      attempts,
    });
  }

  if (isCategoryMember(ctx.descriptionKind, kind)) {
    if (onMiss === "drop") {
      return settle({ phrase, kind, placed: "dropped", reason: "category_member", attempts });
    }
    pushFreeText(ctx.freeText, "member", phrase);
    return settle({
      phrase,
      kind,
      placed: "freeText",
      reason: "category_member",
      freeText: { label: "member", value: phrase },
      attempts,
    });
  }

  if (kind === "unsorted") {
    const picked = await pickFacets(ctx.cat, phrase, facetDimensions(ctx.cat), ORIGIN_PICKS, {
      model: ctx.model,
      accept: walkAccept,
      food,
      country: ctx.country,
    });
    attempts.push(picked.detail);
    let droppedRaw = false;
    const implied: FacetDescriptorRef[] = [];
    for (const code of picked.codes) {
      if (code === "made_from" || code === "added") {
        if (isCategoryMember(ctx.descriptionKind, code)) pass.member = true;
        else pass.originKinds.push(code);
        continue;
      }
      pass.walkedHeaders.push(code);
      const walked = await resolveFacetWalk(ctx.cat, phrase, [code], {
        model: ctx.model,
        accept: walkAccept,
        food,
        country: ctx.country,
      });
      attempts.push(walked.detail);
      for (const facet of walked.facets) {
        if (rawNoHeatOnRawCommodity(ctx.baseTermType, facet)) {
          droppedRaw = true;
          continue;
        }
        if (restatesImplied(facet)) {
          implied.push(facet);
          continue;
        }
        if (addFacet(ctx, facet)) pass.placed.push(facet);
      }
    }
    if (claimedByRole(pass) && pass.originKinds.length > 0) {
      attempts.push({ via: "origin_skipped", reason: "role_facet", originKinds: pass.originKinds });
      pass.originKinds = [];
    }
    const unplaced = pass.placed.length === 0 && pass.originKinds.length === 0 && !pass.member;
    if (implied.length > 0 && unplaced) {
      return settle({ phrase, kind, placed: "dropped", reason: "already_implied", implied, attempts });
    }
    if (droppedRaw && unplaced) {
      return settle({ phrase, kind, placed: "none", reason: "raw_on_rpc", attempts });
    }
    return pass;
  }

  if (kind === "ingredient" || kind === "source" || kind === "made_from" || kind === "added") {
    pass.originKinds.push(kind);
    return pass;
  }

  if (kind === "process") {
    const process = await resolveFacetWalk(ctx.cat, lookup, [F28], {
      model: ctx.model,
      accept: walkAccept,
      food,
      country: ctx.country,
    });
    attempts.push(process.detail);
    const impliedProcess = process.facets.filter(restatesImplied);
    const recordedProcess = process.facets
      .filter((facet) => !restatesImplied(facet))
      .filter((facet) => addFacet(ctx, facet));
    if (recordedProcess.length > 0) {
      return settle({
        phrase,
        kind,
        placed: "facet",
        facet: recordedProcess[0],
        ...(recordedProcess.length > 1 ? { facets: recordedProcess } : {}),
        attempts,
      });
    }
    if (impliedProcess.length > 0) {
      return settle({ phrase, kind, placed: "dropped", reason: "already_implied", implied: impliedProcess, attempts });
    }
    if (process.facets.some((facet) => rawNoHeatOnRawCommodity(ctx.baseTermType, facet))) {
      return settle({ phrase, kind, placed: "none", reason: "raw_on_rpc", attempts });
    }
  } else if (kind === "other") {
    const dimensions = facetDimensions(ctx.cat);
    const opened = await openFacetDimensions(ctx.cat, lookup, dimensions, {
      model: ctx.model,
      accept: walkAccept,
      food,
      country: ctx.country,
    });
    attempts.push(opened.detail);
    const walked = await resolveFacetWalk(ctx.cat, lookup, opened.headers, {
      model: ctx.model,
      accept: walkAccept,
      food,
      country: ctx.country,
    });
    attempts.push(walked.detail);
    const impliedOther = walked.facets.filter(restatesImplied);
    const recorded = walked.facets
      .filter((facet) => !restatesImplied(facet))
      .filter((facet) => addFacet(ctx, facet));
    if (recorded.length > 0) {
      return settle({
        phrase,
        kind,
        header: recorded[0]!.header,
        placed: "facet",
        facet: recorded[0],
        ...(recorded.length > 1 ? { facets: recorded } : {}),
        attempts,
      });
    }
    if (impliedOther.length > 0) {
      return settle({ phrase, kind, placed: "dropped", reason: "already_implied", implied: impliedOther, attempts });
    }
    if (walked.facets.some((facet) => rawNoHeatOnRawCommodity(ctx.baseTermType, facet))) {
      return settle({ phrase, kind, placed: "none", reason: "raw_on_rpc", attempts });
    }
    if (opened.headers.length === 1) {
      pass.otherLabel =
        ctx.cat.facetCategory(opened.headers[0]!)?.label ?? opened.headers[0]!;
    }
  }
  return pass;
}

/**
 * Origin facets for a property after its Facets pass, then the miss path.
 * `skipOrigin`: the origin question or essence already placed this food, so
 * the input's own origin wording is not placed again.
 */
async function finishPlacement(
  ctx: PlaceContext,
  pass: FacetsPass,
  skipOrigin = false
): Promise<Record<string, unknown>> {
  if (pass.result !== null) return pass.result;
  const { property, onMiss, attempts, placed } = pass;
  const { phrase, kind } = property;
  const lookup = property.name ?? phrase;
  let originRole: OriginRole | null = null;
  let otherLabel = pass.otherLabel;
  const skipped = skipOrigin && pass.originKinds.length > 0;

  if (skipped) {
    attempts.push({ via: "origin_skipped", reason: "origin_already_placed", phrase: lookup });
  } else {
    for (const originKind of pass.originKinds) {
      const origin = await placeOrigin(ctx, lookup, originKind, pass.rejectUnderImplied, attempts);
      originRole ??= origin.role;
      placed.push(...origin.facets);
    }
  }

  if (kind === "unsorted") {
    if (placed.length > 0) {
      return { phrase, kind, placed: "facet", facet: placed[0], facets: placed, attempts };
    }
    if (pass.member) {
      if (onMiss === "drop") {
        return { phrase, kind, placed: "dropped", reason: "category_member", attempts };
      }
      pushFreeText(ctx.freeText, "member", phrase);
      return {
        phrase,
        kind,
        placed: "freeText",
        reason: "category_member",
        freeText: { label: "member", value: phrase },
        attempts,
      };
    }
    if (originRole === null && pass.walkedHeaders.length === 1) {
      const header = pass.walkedHeaders[0]!;
      otherLabel = ctx.cat.facetCategory(header)?.label ?? header;
    }
  } else if (placed.length > 0) {
    return {
      phrase,
      kind,
      originRole,
      placed: "facet",
      facet: placed[0],
      ...(placed.length > 1 ? { facets: placed } : {}),
      attempts,
    };
  }

  if (skipped) {
    return { phrase, kind, placed: "dropped", reason: "origin_already_placed", attempts };
  }
  if (onMiss === "drop") {
    return { phrase, kind, ...(originRole !== null ? { originRole } : {}), placed: "dropped", attempts };
  }

  const label = freeTextLabelForOriginRole(originRole, kind, otherLabel);
  pushFreeText(ctx.freeText, label, lookup);
  markUnplaced(ctx, lookup);
  return {
    phrase,
    kind,
    ...(property.name !== undefined ? { name: property.name } : {}),
    ...(originRole !== null ? { originRole } : {}),
    ...(otherLabel !== null ? { dimensionLabel: otherLabel } : {}),
    placed: "freeText",
    freeText: { label, value: lookup },
    attempts,
  };
}

/**
 * Direct expo children of a base (sibling candidates for F26 Other).
 */
export function siblingChildrenForF26(
  cat: Catalogue,
  baseCode: string
): Array<{ code: string; name: string }> {
  const out: Array<{ code: string; name: string }> = [];
  for (const code of cat.children(baseCode, DEFAULT_HIERARCHY)) {
    if (cat.isDeprecated(code)) continue;
    const name = cat.term(code)?.name ?? code;
    out.push({ code, name });
  }
  return out;
}

/** Detail levels above core/extended: the base itself is a broad group. */
const F26_BROAD_LEVELS = new Set(["H", "M", "P"]);

/**
 * A group for the kinds its siblings do not list ("Other cucurbits with edible
 * peel", "Eggs from other not listed eggs producer birds"). Not "and other"
 * (= and similar) or "other than" (= excluding).
 */
const REMAINDER_NAME =
  /^Other\b|\bnot (elsewhere |separately )?(listed|mentioned)\b|\bnon-listed\b|\bfrom other\b/i;

export function isRemainderName(name: string | null | undefined): boolean {
  return name !== null && name !== undefined && REMAINDER_NAME.test(name.trim());
}

export type F26Decision =
  | { kind: "other" }
  | { kind: "unspecified" }
  | { kind: "none"; reason: string };

export interface F26Evidence {
  hasChildren: boolean;
  baseDetailLevel: string | null;
  /** The base is itself a remainder group: it already says "not listed". */
  baseRemainder: boolean;
  /** Source, source-commodity and ingredient facets in the code. */
  origins: Array<{ key: string; match: OriginMatch | null; remainder: boolean }>;
  /** Phrases an origin search placed in the tree, found no term for, and left unplaced. */
  gaps: string[];
}

/**
 * EFSA 2020 maintenance §3.8: a food not listed is described from the parent
 * term with F01/F27/F04; Other is added when those cannot fully specify it.
 * Other and Unspecified are exclusive (F26 is single cardinality); Other is
 * decided first.
 *
 * - Other: an origin facet is broader than what the description names. A
 *   remainder group, as the base or as the facet, already says "not listed".
 *   A search that finds no term is no evidence: the phrase may not name an
 *   origin at all, and an origin with no term goes to free text.
 * - Unspecified: the base is a broad group (H/M/P) with children, and no origin
 *   facet narrows it.
 */
export function decideF26(evidence: F26Evidence): F26Decision {
  if (evidence.baseRemainder) return { kind: "none", reason: "base_remainder" };
  const broad = evidence.origins.some((origin) => origin.match === "broad" && !origin.remainder);
  if (broad) return { kind: "other" };
  if (evidence.origins.length > 0) return { kind: "none", reason: "origin_specified" };
  if (!evidence.hasChildren) return { kind: "none", reason: "no_children" };
  if (evidence.baseDetailLevel !== null && F26_BROAD_LEVELS.has(evidence.baseDetailLevel)) {
    return { kind: "unspecified" };
  }
  return { kind: "none", reason: "base_core_or_extended" };
}

const ORIGIN_HEADERS = new Set(["F01", "F27", "F04"]);

/** F26 for the locked base, from how the origin searches ended (decideF26). */
function chooseF26(
  ctx: PlaceContext,
  facets: readonly FacetDescriptorRef[]
): { facet: FacetDescriptorRef | null; detail: Record<string, unknown> } {
  const cat = ctx.cat;
  if ([...impliedKeys(cat, ctx.baseCode)].some((key) => key.startsWith(`${F26}.`))) {
    return { facet: null, detail: { reason: "already_implied" } };
  }
  const baseTerm = cat.term(ctx.baseCode);
  const baseDetailLevel = baseTerm?.detailLevel ?? null;
  const children = siblingChildrenForF26(cat, ctx.baseCode);
  const origins = facets
    .filter((facet) => ORIGIN_HEADERS.has(facet.header))
    .map((facet) => {
      const key = `${facet.header}.${facet.code}`;
      return {
        key,
        match: ctx.originMatches.get(key) ?? null,
        remainder: isRemainderName(cat.term(facet.code)?.name),
      };
    });
  const gaps = [...ctx.originGaps].filter((phrase) => ctx.unplaced.has(phrase));
  const evidence: F26Evidence = {
    hasChildren: children.length > 0,
    baseDetailLevel,
    baseRemainder: isRemainderName(baseTerm?.name),
    origins,
    gaps,
  };
  const decision = decideF26(evidence);
  const detail = {
    ...evidence,
    childCount: children.length,
    decision: decision.kind,
    ...(decision.kind === "none" ? { reason: decision.reason } : {}),
  };
  if (decision.kind === "none") return { facet: null, detail };
  const code = decision.kind === "other" ? F26_OTHER : F26_UNSPECIFIED;
  return {
    facet: {
      header: F26,
      code,
      name: cat.term(code)?.name ?? (decision.kind === "other" ? "Other" : "Unspecified"),
    },
    detail,
  };
}

export const LABEL_SOURCE_LABEL = "label-source";

/** What the label lookup adds: its agents when the description names none, and the note naming the source. */
export function labelPlacement(
  lookup: LabelLookup,
  descriptionNamesAgents: boolean
): { agents: string[]; note: string | null; reason: string } {
  if (lookup.outcome === "no brand" || lookup.outcome === "failed") {
    return { agents: [], note: null, reason: lookup.outcome };
  }
  if (descriptionNamesAgents) return { agents: [], note: null, reason: "description_names_agents" };
  return { agents: lookup.agents, note: lookup.note, reason: lookup.outcome };
}

/**
 * The label's agents are catalogue codes already: they go in through the
 * usual facet checks, and the definition gate leaves them alone, since the
 * description does not state them.
 */
async function applyLabel(ctx: PlaceContext, audit: AuditEntry[]): Promise<void> {
  if (ctx.label === null) return;
  const waitStarted = Date.now();
  const lookup = await ctx.label;
  const waitedMs = Date.now() - waitStarted;
  const placement = labelPlacement(lookup, ctx.facets.some((f) => f.header === F09));
  const added: string[] = [];
  const refused: string[] = [];
  for (const code of placement.agents) {
    const facet = { header: F09, code, name: ctx.cat.term(code)?.name ?? code };
    if (addFacet(ctx, facet)) {
      ctx.protectedFacets.add(`${F09}.${code}`);
      added.push(code);
    } else refused.push(code);
  }
  if (placement.note !== null) pushFreeText(ctx.freeText, LABEL_SOURCE_LABEL, placement.note);
  audit.push({
    step: "label_lookup",
    detail: {
      outcome: lookup.outcome,
      reason: placement.reason,
      ms: lookup.ms,
      waited_ms: waitedMs,
      ...(lookup.outcome !== "failed" && lookup.cached !== undefined ? { cached: lookup.cached } : {}),
      ...(lookup.outcome === "failed" ? { failure: lookup.reason } : {}),
      ...(lookup.outcome === "found" || lookup.outcome === "not found"
        ? {
            query: lookup.query,
            used: lookup.used.map((p) => ({ url: p.url, source: p.source, match: p.match, country: p.country })),
            agents: lookup.agents,
            searches: lookup.searches,
            pages: lookup.pages.map((p) => ({ url: p.url, via: p.via, status: p.status })),
          }
        : {}),
      added,
      ...(refused.length > 0 ? { refused } : {}),
    },
  });
}

/** The free-text label of a phrase no descriptor records. */
const ATTRIBUTE_LABEL = "attribute";

/**
 * Drop each phrase kept as free text that says nothing the finished code does
 * not already say: the base term, its implied descriptors and the chosen
 * descriptors. A reply without an answer keeps the free text.
 */
async function askPhrasesAdd(
  ctx: PlaceContext,
  facets: readonly FacetDescriptorRef[]
): Promise<Record<string, unknown> | null> {
  const phrases = ctx.freeText
    .filter((entry) => entry.label === ATTRIBUTE_LABEL)
    .map((entry) => entry.value);
  if (phrases.length === 0) return null;
  const definition = {
    genus: baseTermPayload(ctx.cat, ctx.baseCode, ctx.baseName),
    differentiae: facets.map((facet) => descriptorPayload(ctx.cat, facet)),
  };
  const asked = await Promise.all(
    phrases.map(async (phrase) => {
      const reply = await chatJson({
        model: ctx.model,
        system: systemPhraseAdds(),
        user: JSON.stringify(
          {
            description: ctx.input,
            ...(ctx.country !== null ? { country: ctx.country } : {}),
            phrase,
            ...definition,
          },
          null,
          2
        ),
      });
      return { phrase, model: reply.model, adds: parseAdds(reply.content) };
    })
  );
  const dropped = asked.filter((answer) => answer.adds === false).map((answer) => answer.phrase);
  ctx.freeText = ctx.freeText.filter(
    (entry) => entry.label !== ATTRIBUTE_LABEL || !dropped.includes(entry.value)
  );
  return {
    model: asked[0]!.model,
    asked: asked.map(({ phrase, adds }) => ({ phrase, adds })),
    dropped,
  };
}

async function finishResiduals(
  ctx: PlaceContext,
  audit: AuditEntry[],
  extra: Record<string, unknown> = {}
): Promise<AssignResidualsOk> {
  await applyLabel(ctx, audit);
  const cleaned = cleanupFacets(ctx.cat, ctx.facets, ctx.implied, {
    baseCode: ctx.baseCode,
    baseTermType: ctx.baseTermType,
  });

  // Same-nature mix: the generic base is intentional (§3.1.10); neither a
  // missing sibling (Other) nor missing detail (Unspecified).
  // F26 is judged on the cleaned facets, so a group dropped for its narrower
  // child does not count as a broad origin.
  if (ctx.descriptionKind === "mix") {
    audit.push({
      step: "residuals_f26",
      detail: {
        skipped: "mix",
        applied: false,
        facet: null,
        fit: ctx.fit,
      },
    });
  } else {
    const f26 = chooseF26(ctx, cleaned.facets);
    const applied = f26.facet !== null && addFacet(ctx, f26.facet);
    if (applied) cleaned.facets = [...cleaned.facets, f26.facet!];
    audit.push({
      step: "residuals_f26",
      detail: { ...f26.detail, applied, facet: f26.facet, fit: ctx.fit },
    });
  }
  if (cleaned.dropped.length > 0) {
    audit.push({
      step: "residuals_cleanup",
      detail: {
        dropped: cleaned.dropped.map((d) => ({
          header: d.facet.header,
          code: d.facet.code,
          name: d.facet.name,
          reason: d.reason,
        })),
        kept: cleaned.facets.map((f) => ({
          header: f.header,
          code: f.code,
          name: f.name,
        })),
      },
    });
  }

  const gated = await askDescriptorsAdd(ctx, cleaned.facets);
  if (gated !== null) {
    audit.push({ step: "residuals_definition_gate", detail: gated.detail });
  }
  const kept = sortFacets(gated?.facets ?? cleaned.facets);
  const notes = await askPhrasesAdd(ctx, kept);
  if (notes !== null) audit.push({ step: "residuals_free_text", detail: notes });
  const sorted = kept.map((facet) => ({
    ...facet,
    name: ctx.cat.efsaName(facet.code) ?? facet.name,
  }));
  const freeTextOut = ctx.freeText.length > 0 ? ctx.freeText : null;
  const code = formatFoodEx2Code(ctx.baseCode, sorted);
  audit.push({
    step: "residuals_place",
    detail: {
      ...extra,
      facets: sorted,
      freeText: freeTextOut,
      code,
    },
  });
  return { status: "ok", facets: sorted, freeText: freeTextOut, code, audit };
}

function impliedNamed(cat: Catalogue, baseCode: string): Array<{ key: string; name: string }> {
  return cat.impliedFacets(baseCode).map((key) => {
    const code = key.includes(".") ? key.slice(key.indexOf(".") + 1) : key;
    return { key, name: cat.term(code)?.name ?? code };
  });
}

export function facetSelectTerms(cat: Catalogue, facets: FacetDescriptorRef[]): StatedFacetTerm[] {
  return facets.map((facet) => {
    const note = cat.term(facet.code)?.scopeNote?.trim();
    const category = cat.facetCategory(facet.header);
    return {
      code: `${facet.header}.${facet.code}`,
      name: facet.name,
      ...(note ? { note } : {}),
      list: { name: category?.label ?? facet.header, role: firstSentence(category?.scopeNote) },
      single: facetCardinality(facet.header)?.flag !== "repeatable",
    };
  });
}

/** A facet category's role: the first sentence of its scope note. */
function firstSentence(text: string | null | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim().split(/(?<=\.)\s/)[0] ?? "";
}

/**
 * Codes the gate returned, in that order, dropping anything not offered.
 * A single facet keeps the first of its codes. A repeatable facet keeps each.
 */
export function limitFacetSelection(
  codes: string[],
  candidates: FacetDescriptorRef[]
): FacetDescriptorRef[] {
  const out: FacetDescriptorRef[] = [];
  const singleUsed = new Set<string>();
  for (const code of codes) {
    const matches = candidates.filter((facet) => `${facet.header}.${facet.code}` === code);
    const facet =
      matches[0] ??
      (candidates.filter((item) => item.code === code).length === 1
        ? candidates.find((item) => item.code === code)
        : undefined);
    if (facet === undefined) continue;
    if (out.some((kept) => kept.header === facet.header && kept.code === facet.code)) continue;
    if (facetCardinality(facet.header)?.flag !== "repeatable") {
      if (singleUsed.has(facet.header)) continue;
      singleUsed.add(facet.header);
    }
    out.push(facet);
  }
  return out;
}

/**
 * Origin follows the base term's type (`origin`, from a `made_from` lookup).
 * The same class found again as an ingredient is that origin, not a second
 * statement. A different class is something the food contains, and stays.
 */
export function settleOriginCandidates(
  origin: readonly FacetDescriptorRef[],
  added: readonly FacetDescriptorRef[]
): FacetDescriptorRef[] {
  const originCodes = new Set(origin.map((facet) => facet.code));
  const out: FacetDescriptorRef[] = [];
  for (const facet of origin) {
    if (out.some((kept) => kept.header === facet.header && kept.code === facet.code)) continue;
    out.push(facet);
  }
  for (const facet of added) {
    if (originCodes.has(facet.code)) continue;
    if (out.some((kept) => kept.header === facet.header && kept.code === facet.code)) continue;
    out.push(facet);
  }
  return out;
}

function keepFacetCandidate(
  ctx: PlaceContext,
  facet: FacetDescriptorRef | null,
  into: FacetDescriptorRef[]
): void {
  if (facet === null) return;
  if (into.some((f) => f.header === facet.header && f.code === facet.code)) return;
  if (redundantCommoditySource(ctx, facet)) return;
  if (acceptClosedDescriptor(ctx.cat, facet.header, facet.code, ctx.implied) !== "keep") return;
  into.push(facet);
}

function ingredientListPrompt(task: string, withCountry: boolean): string {
  return `You are an expert in food classification.

Task: ${task}, to look each up in a food catalogue.

Given:
- \`description\`: the food description.${withCountry ? "\n- `country`: the country whose food nomenclature the description uses." : ""}
- \`phrase\`: words from the description.

Reply with JSON only, naming each ingredient in English, or an empty list if \`phrase\` names none:
{"added":["<name>",...]}

${catalogueSenses(withCountry)}
`;
}

/**
 * The ingredients `phrase` names. What a food's name implies without stating
 * it is the defining-contents step's job, so a dish name is not its recipe.
 */
export function systemAddedIngredient(withCountry: boolean): string {
  return ingredientListPrompt("list the ingredients that `phrase` names explicitly", withCountry);
}

/**
 * On a raw commodity or its derivative, an ingredient is only a minor one
 * (EFSA guidance 2015, 3.1.9), so a covering liquid such as water drops out.
 */
export function systemMinorIngredient(withCountry: boolean): string {
  return ingredientListPrompt(
    "list the ingredients `phrase` says are added to the food in a very small proportion",
    withCountry
  );
}

/** Raw commodities (r) and derivatives (d) take minor ingredients only. */
export function addedIngredientSystem(baseTermType: string | null, withCountry: boolean): string {
  return baseTermType === "r" || baseTermType === "d"
    ? systemMinorIngredient(withCountry)
    : systemAddedIngredient(withCountry);
}

/**
 * Whether a phrase that names no ingredient is still looked up as what the food
 * is made from. On a composite (s, c) that lookup searches the ingredient facet
 * again, so it would overrule the empty answer.
 */
export function madeFromAfterNoIngredient(baseTermType: string | null): boolean {
  return baseTermType !== "s" && baseTermType !== "c";
}

/**
 * How a phrase that names no ingredient is looked up as what the food is made
 * from. A raw commodity whose base term implies a source is narrowed below it
 * in one walk per food, which each phrase is offered. Elsewhere the lookup is
 * a search, run for a phrase the picker says states a source.
 */
export function madeFromLookup(
  baseTermType: string | null,
  descriptionKind: DescriptionKind | null,
  impliesSource: boolean
): "none" | "walk" | "picked" {
  if (!madeFromAfterNoIngredient(baseTermType)) return "none";
  return baseTermType === "r" && descriptionKind !== "mix" && impliesSource ? "walk" : "picked";
}

/** The non-empty names in the reply, without repeats; anything else is no name. */
export function parseAddedNames(content: unknown): string[] {
  if (content === null || typeof content !== "object") return [];
  const raw = (content as { added?: unknown }).added;
  if (!Array.isArray(raw)) return [];
  const names: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const name = item.trim();
    if (name !== "" && !names.some((kept) => kept.toLowerCase() === name.toLowerCase())) {
      names.push(name);
    }
  }
  return names;
}

async function askAddedIngredient(
  ctx: PlaceContext,
  phrase: string
): Promise<{ names: string[]; detail: Record<string, unknown> }> {
  const withCountry = ctx.country !== null && ctx.country !== "";
  const answered = await chatJson({
    model: ctx.model,
    system: addedIngredientSystem(ctx.baseTermType, withCountry),
    user: JSON.stringify(
      {
        description: ctx.input,
        ...(withCountry ? { country: ctx.country } : {}),
        phrase,
      },
      null,
      2
    ),
  });
  const names = parseAddedNames(answered.content);
  return {
    names,
    detail: { via: "added_ingredient", model: answered.model, phrase, names },
  };
}

interface SlotCandidates {
  candidates: FacetDescriptorRef[];
  attempts: Record<string, unknown>[];
  /** Processes and parts the phrase states that the base term already says. */
  implied?: FacetDescriptorRef[];
}

/**
 * The descriptors among `stated` that the base term already says: one it
 * implies, or one broader than one it implies.
 */
export function saidByBase(
  cat: Catalogue,
  stated: readonly FacetDescriptorRef[],
  implied: Set<string>
): FacetDescriptorRef[] {
  return stated.filter((facet) => {
    const verdict = acceptClosedDescriptor(cat, facet.header, facet.code, implied);
    return verdict === "restate" || verdict === "broader";
  });
}

/**
 * Every route may propose one candidate for this attribute, or none.
 * Nothing is recorded until the gate chooses.
 *
 * The first question of each route depends only on the phrase and the
 * description, so they are asked together, and so are the lookups that follow
 * from their answers. The answers are then taken in a fixed order, which sets
 * the order of `attempts` and `candidates`.
 */
async function collectSlotCandidates(
  ctx: PlaceContext,
  phrase: string
): Promise<SlotCandidates> {
  const attempts: Record<string, unknown>[] = [];
  const candidates: FacetDescriptorRef[] = [];
  const implied: FacetDescriptorRef[] = [];
  const food = walkFood(ctx);
  const walkAccept = (header: string, code: string): boolean =>
    acceptClosedDescriptor(ctx.cat, header, code, ctx.implied) === "keep";

  const listed = ctx.named !== null || ctx.namePhraseParts;
  const dimensions = facetDimensions(ctx.cat).filter(
    (dimension) => !listed || (dimension.header !== F28 && dimension.header !== F20)
  );
  const madeFrom = madeFromLookup(
    ctx.baseTermType,
    ctx.descriptionKind,
    impliedSourceOf(ctx.cat, ctx.baseCode) !== null
  );

  const [named, picked, addition, fortification, numeric] = await Promise.all([
    ctx.namePhraseParts ? namePhraseFacets(ctx.input, phrase, ctx.country, ctx.model) : null,
    pickFacets(ctx.cat, phrase, dimensions, madeFrom === "picked" ? [SOURCE_PICK] : [], {
      model: ctx.model,
      accept: walkAccept,
      food,
      country: ctx.country,
    }),
    askAddedIngredient(ctx, phrase),
    askFortification(ctx, phrase),
    askNumericContent(ctx, phrase),
  ]);

  // Added before made_from: on a derivative every leftover used to try F27
  // first, so fruit in yoghurt locked as source-commodity and the later F04
  // hit was dropped (same term code). Ask what is put into the food first.
  const lookUpOrigin = async (): Promise<{ facets: FacetDescriptorRef[]; attempts: Record<string, unknown>[] }> => {
    const originAttempts: Record<string, unknown>[] = [];
    const facets: FacetDescriptorRef[] = [];
    for (const name of addition.names) {
      const placed = await placeOrigin(ctx, name, "added", false, originAttempts, false);
      facets.push(...placed.facets);
      if (ctx.originGaps.has(name.trim().toLowerCase())) ctx.originGaps.add(phrase.trim().toLowerCase());
    }
    if (
      addition.names.length === 0 &&
      (madeFrom === "walk" || (madeFrom === "picked" && picked.codes.includes(SOURCE_PICK.code)))
    ) {
      const origin = await placeOrigin(ctx, phrase, "made_from", false, originAttempts, false);
      facets.push(...origin.facets);
    }
    return { facets, attempts: originAttempts };
  };

  const [walks, origin, agents] = await Promise.all([
    Promise.all(
      picked.codes
        .filter((header) => header !== SOURCE_PICK.code)
        .map((header) =>
          resolveFacetWalk(ctx.cat, phrase, [header], {
            model: ctx.model,
            accept: walkAccept,
            food,
            country: ctx.country,
          })
        )
    ),
    lookUpOrigin(),
    Promise.all(
      (fortification.claim.status === "agents" ? fortification.claim.agents : []).map((agent) =>
        resolveClosedFacetPhrase(ctx.cat, agent, F09, ctx.implied, {
          model: ctx.model,
          allowRootFallback: false,
          country: ctx.country,
        })
      )
    ),
  ]);

  if (named !== null) {
    attempts.push({ via: "phrase_named", phrase, ...named });
    const stated = [
      ...named.processes.map(({ code }) => ({ header: F28, code })),
      ...named.parts.map(({ code }) => ({ header: F20, code })),
    ].map(({ header, code }) => ({ header, code, name: ctx.cat.term(code)?.name ?? code }));
    for (const facet of stated) keepFacetCandidate(ctx, facet, candidates);
    implied.push(...saidByBase(ctx.cat, stated, ctx.implied));
  }

  attempts.push(picked.detail);
  for (const walked of walks) {
    attempts.push(walked.detail);
    for (const facet of walked.facets) keepFacetCandidate(ctx, facet, candidates);
  }

  attempts.push(addition.detail, ...origin.attempts);
  for (const facet of origin.facets) keepFacetCandidate(ctx, facet, candidates);

  attempts.push(fortification.detail);
  if (fortification.claim.status === "bare") {
    keepFacetCandidate(ctx, bareFortifiedFacet(ctx.cat, ctx.implied), candidates);
  }
  for (const resolved of agents) {
    attempts.push(resolved.detail);
    keepFacetCandidate(ctx, resolved.facet, candidates);
  }

  attempts.push(numeric.detail);
  if (numeric.claim.fatPercent !== null) {
    keepFacetCandidate(ctx, nearestFatFacet(ctx.cat, numeric.claim.fatPercent), candidates);
  }
  if (numeric.claim.alcoholPercent !== null) {
    keepFacetCandidate(ctx, nearestAlcoholFacet(ctx.cat, numeric.claim.alcoholPercent), candidates);
  }

  return { candidates, attempts, implied };
}

function namedPhrases(ctx: PlaceContext): string[] {
  if (ctx.named === null) return [];
  return [...ctx.named.processes, ...ctx.named.parts]
    .map((item) => item.phrase)
    .filter((phrase): phrase is string => phrase !== null && phrase.trim() !== "");
}

/**
 * Every content word of `phrase` sits inside the words that state raw on a raw
 * commodity, which is raw already, so the phrase is settled without a lookup.
 */
export function rawStatedCovers(
  baseTermType: string | null,
  stated: readonly StatedProcess[],
  phrase: string
): boolean {
  return stated.some(
    (item) =>
      item.phrase !== null &&
      rawNoHeatOnRawCommodity(baseTermType, { header: F28, code: item.code }) &&
      wordsWithin(phrase, item.phrase)
  );
}

function statedCoversPhrase(ctx: PlaceContext, phrase: string): boolean {
  return rawStatedCovers(ctx.baseTermType, ctx.stated, phrase);
}

/**
 * An attribute no facet records. A phrase stating a process or part the base
 * term already says is not repeated as free text, nor are words that share a
 * named process or part. Free text written here is provisional: the finished
 * code is asked about it in `askPhrasesAdd`. Returns what to log: the free
 * text, or the reason there is none.
 */
function unplacedAttribute(
  ctx: PlaceContext,
  phrase: string,
  implied: readonly FacetDescriptorRef[] = []
):
  | { freeText: FreeTextEntry }
  | { reason: "named_phrase" }
  | { reason: "implied_by_base"; implied: readonly FacetDescriptorRef[] } {
  markUnplaced(ctx, phrase);
  if (implied.length > 0) return { reason: "implied_by_base", implied };
  const overlaps = namedPhrases(ctx).some(
    (named) => wordsWithin(named, phrase) || wordsWithin(phrase, named)
  );
  if (overlaps) return { reason: "named_phrase" };
  pushFreeText(ctx.freeText, ATTRIBUTE_LABEL, phrase);
  return { freeText: { label: ATTRIBUTE_LABEL, value: phrase.trim() } };
}

/**
 * Places the processes and parts named before placement. A descriptor the
 * base term already carries, or one broader than it, is not added.
 */
function placeNamedFacets(ctx: PlaceContext, audit: AuditEntry[]): void {
  if (ctx.named === null) return;
  const placed: FacetDescriptorRef[] = [];
  const skipped: Array<{ header: string; code: string; reason: string }> = [];
  const items = [
    ...ctx.named.processes.map((item) => ({ header: F28, code: item.code })),
    ...ctx.named.parts.map((item) => ({ header: F20, code: item.code })),
  ];
  for (const { header, code } of items) {
    const verdict = acceptClosedDescriptor(ctx.cat, header, code, ctx.implied);
    if (verdict !== "keep") {
      skipped.push({ header, code, reason: verdict });
      continue;
    }
    const facet = { header, code, name: ctx.cat.term(code)?.name ?? code };
    const refusal = facetRefusal(ctx, facet);
    if (refusal === null && addFacet(ctx, facet)) placed.push(facet);
    else skipped.push({ header, code, reason: refusal ?? "not_added" });
  }
  audit.push({
    step: "residuals_named",
    detail: { named: ctx.named, placed, ...(skipped.length > 0 ? { skipped } : {}) },
  });
}

async function placeAttributeSlot(
  ctx: PlaceContext,
  phrase: string,
  prepared?: SlotCandidates
): Promise<Record<string, unknown>> {
  if (originCoversPhrase(phrase, ctx.originCovered)) {
    return { phrase, placed: "covered" };
  }
  const { candidates, attempts, implied } = prepared ?? (await collectSlotCandidates(ctx, phrase));
  const listed = candidates.map((f) => ({ header: f.header, code: f.code, name: f.name }));
  if (candidates.length === 0) {
    const unplaced = unplacedAttribute(ctx, phrase, implied);
    return "freeText" in unplaced
      ? { phrase, placed: "freeText", ...unplaced, candidates: listed, attempts }
      : { phrase, placed: "none", ...unplaced, candidates: listed, attempts };
  }
  const picked = await selectStatedFacet(phrase, facetSelectTerms(ctx.cat, candidates), {
    model: ctx.model,
    description: ctx.input,
    country: ctx.country,
    baseTerm: { name: ctx.baseName, note: ctx.cat.term(ctx.baseCode)?.scopeNote?.trim() ?? "" },
  });
  const model: string | undefined = picked.model;
  let chosen = limitFacetSelection(picked.codes, candidates);
  if (chosen.length === 0) {
    const unplaced = unplacedAttribute(ctx, phrase, implied);
    return { phrase, placed: "none", ...unplaced, pick: picked.codes, candidates: listed, attempts, model };
  }
  const choice = orChoiceFacets(ctx, phrase);
  if (choice !== null) {
    attempts.push(choice.detail);
    chosen =
      choice.facets.length >= 2
        ? [...chosen.filter((facet) => facet.header !== F04), ...choice.facets]
        : chosen.filter((facet) => facet.header !== F04);
  }
  if (chosen.length === 0) {
    const unplaced = unplacedAttribute(ctx, phrase, implied);
    return { phrase, placed: "none", ...unplaced, candidates: listed, attempts, ...(model !== undefined ? { model } : {}) };
  }
  const settled = await settlePhraseChoice(
    ctx,
    phrase,
    chosen,
    attempts,
    choice !== null && choice.facets.length >= 2 ? F04 : null
  );
  if (settled.length === 0) {
    const unplaced = unplacedAttribute(ctx, phrase, implied);
    return { phrase, placed: "none", ...unplaced, candidates: listed, attempts, ...(model !== undefined ? { model } : {}) };
  }
  const reportable = settled.filter((facet) => !rawNoHeatOnRawCommodity(ctx.baseTermType, facet));
  if (reportable.length === 0) {
    return {
      phrase,
      placed: "none",
      reason: "raw_on_rpc",
      candidates: listed,
      attempts,
      ...(model !== undefined ? { model } : {}),
    };
  }
  const recorded: FacetDescriptorRef[] = [];
  for (const facet of reportable) {
    if (addFacet(ctx, facet)) recorded.push(facet);
  }
  return {
    phrase,
    placed: recorded.length > 0 ? "facet" : "duplicate",
    ...(recorded.length > 0
      ? {
          facet: recorded[0],
          ...(recorded.length > 1 ? { facets: recorded } : {}),
        }
      : {}),
    candidates: listed,
    attempts,
    ...(model !== undefined ? { model } : {}),
  };
}

/**
 * A derivative is made from a raw commodity. Ask for that commodity and search
 * the source-commodities list. A core or extended commodity stands. A hierarchy,
 * generic, or non-specific commodity does not: ask for the natural source, and
 * when that source is core or extended, it replaces the commodity. When the
 * commodity search places nothing, ask for the natural source anyway.
 * The phrase that was placed covers a later attribute that only restates it.
 */

/** Core (C) and extended (E) terms stand over hierarchy, generic, and non-specific terms. */
export function isPreferredDetail(detailLevel: string | null): boolean {
  return detailLevel === "C" || detailLevel === "E";
}

/**
 * A core or extended natural source replaces a commodity that is not one.
 * An empty commodity list means the source search is the only result.
 */
export function sourceReplacesCommodity(
  commodityLevels: readonly (string | null)[],
  sourceLevels: readonly (string | null)[]
): boolean {
  if (commodityLevels.length === 0) return false;
  if (commodityLevels.some((level) => isPreferredDetail(level))) return false;
  return sourceLevels.some((level) => isPreferredDetail(level));
}

/**
 * True when the plant or animal `sourceCode` says more than the commodities
 * already imply: it lies below the organism one of them implies, or none of
 * them implies an organism. Crustaceans implies Crustaceans (as animal), so
 * that animal adds nothing and the commodity stands.
 */
export function sourceNarrowsCommodities(
  cat: Catalogue,
  commodityCodes: readonly string[],
  sourceCode: string
): boolean {
  const hierarchy = cat.facetCategory(F01)?.hierarchyCode;
  const organisms = commodityCodes.flatMap((code) =>
    cat
      .impliedFacets(code)
      .filter((key) => key.startsWith(`${F01}.`))
      .map((key) => key.slice(F01.length + 1))
  );
  if (organisms.length === 0 || hierarchy === undefined) return true;
  return organisms.some(
    (organism) => organism !== sourceCode && cat.isAncestor(organism, sourceCode, hierarchy)
  );
}

/**
 * Plants and animals already named by the source commodities a base denotes.
 * A derivative that implies Grapefruits already implies Grapefruit (as plant),
 * one step further on, even though the juice's own implicit list stops at the fruit.
 */
function commoditySourceCodes(cat: Catalogue, baseCode: string): string[] {
  const out: string[] = [];
  for (const key of cat.impliedFacets(baseCode)) {
    if (!key.startsWith(`${F27}.`)) continue;
    const commodity = key.slice(F27.length + 1);
    for (const implied of cat.impliedFacets(commodity)) {
      if (implied.startsWith(`${F01}.`)) out.push(implied.slice(F01.length + 1));
    }
  }
  return out;
}

/**
 * True when `sourceCode` is the plant or animal one of the base's source
 * commodities already implies, or a broader group above that organism.
 * A child of that organism is a tighter source and is not redundant.
 */
export function sourceRestatesCommodity(
  cat: Catalogue,
  baseCode: string,
  sourceCode: string
): boolean {
  const hierarchy = cat.facetCategory(F01)?.hierarchyCode;
  for (const plant of commoditySourceCodes(cat, baseCode)) {
    if (sourceCode === plant) return true;
    if (hierarchy !== undefined && cat.isAncestor(sourceCode, plant, hierarchy)) return true;
  }
  return false;
}

/** A derivative does not record the source its commodity already implies. */
function redundantCommoditySource(ctx: PlaceContext, facet: FacetDescriptorRef): boolean {
  return (
    ctx.baseTermType === "d" &&
    facet.header === F01 &&
    sourceRestatesCommodity(ctx.cat, ctx.baseCode, facet.code)
  );
}
export function systemRawCommodity(withCountry: boolean): string {
  return `You are an expert in food classification.

Task: name the raw commodity this food is made from, when the description names a more specific commodity than the one the base term already denotes.

Given:
- \`description\`: the food.
- \`baseTerm\`: the food group already chosen, with its \`name\` and its \`scope\`.
- \`sourceCommodities\`: the raw commodities the base term already denotes.
${countryParagraph(withCountry, "description")}
Name the commodity by narrowing one of those to the kind the description states. When the description names nothing more specific, return null.

Reply with JSON only:
{"commodity":"<phrase>"|null}

${catalogueSenses(withCountry)}
`;
}

export function systemNaturalSource(withCountry: boolean): string {
  return `You are an expert in food classification.

Task: name the natural source this food comes from, when the description names a more specific one than the base term already denotes.

Given:
- \`description\`: the food.
- \`baseTerm\`: the food group already chosen, with its \`name\` and its \`scope\`.
${countryParagraph(withCountry, "description")}
When the description names nothing more specific, return null.

Reply with JSON only:
{"source":"<phrase>"|null}

${catalogueSenses(withCountry)}
`;
}

function parseNamedPhrase(content: unknown, key: "commodity" | "source"): string | null {
  if (content === null || typeof content !== "object") return null;
  const raw = (content as Record<string, unknown>)[key];
  if (typeof raw !== "string") return null;
  const phrase = raw.trim();
  return phrase === "" ? null : phrase;
}

export function parseRawCommodity(content: unknown): string | null {
  return parseNamedPhrase(content, "commodity");
}

export function parseNaturalSource(content: unknown): string | null {
  return parseNamedPhrase(content, "source");
}

/** True when every content word of `phrase` sits inside an origin already placed. */
export function originCoversPhrase(phrase: string, origins: readonly string[]): boolean {
  return origins.some((origin) => wordsWithin(phrase, origin));
}

function impliedCommodities(ctx: PlaceContext): string[] {
  return [...ctx.implied]
    .filter((key) => key.startsWith(`${F27}.`))
    .map((key) => key.slice(F27.length + 1));
}

/**
 * A derivative whose base implies no commodity has none to narrow, so the named
 * source is looked up as a commodity first, and as an organism only when no
 * commodity is found (EFSA 2015, 5.6.3, 5.6.4).
 */
export function sourceSearchedAsCommodity(cat: Catalogue, baseCode: string, recordedCount: number): boolean {
  return (
    recordedCount === 0 &&
    cat.term(baseCode)?.termType === "d" &&
    !cat.impliedFacets(baseCode).some((key) => key.startsWith(`${F27}.`))
  );
}

async function placeDerivativeCommodity(ctx: PlaceContext, audit: AuditEntry[]): Promise<void> {
  if (ctx.baseTermType !== "d") return;
  const withCountry = ctx.country !== null && ctx.country !== "";
  const baseTerm = {
    name: ctx.baseName,
    scope: genusScope(ctx.cat.term(ctx.baseCode)?.scopeNote),
  };
  const implied = impliedCommodities(ctx);
  const asked = await chatJson({
    model: ctx.model,
    system: systemRawCommodity(withCountry),
    user: JSON.stringify(
      {
        description: ctx.input,
        ...(withCountry ? { country: ctx.country } : {}),
        baseTerm,
        sourceCommodities: implied.map((code) => ctx.cat.term(code)?.name ?? code),
      },
      null,
      2
    ),
  });
  const commodity = parseRawCommodity(asked.content);
  const recorded: FacetDescriptorRef[] = [];
  const attempts: Record<string, unknown>[] = [];
  if (commodity !== null) {
    const resolved = await resolveF27Phrase(ctx, commodity, implied.length > 0 ? { roots: implied } : {});
    for (const facet of await settleCategorySources(ctx, commodity, resolved.facets, attempts)) {
      if (addFacet(ctx, facet)) recorded.push(facet);
    }
    if (recorded.length > 0) ctx.originCovered.push(commodity);
  }

  const commodityStands = recorded.some((facet) => isPreferredDetail(facetDetail(ctx, facet)));
  let source: string | null = null;
  let sourceAsCommodity = false;
  const sourceRecorded: FacetDescriptorRef[] = [];
  const redundantSource: FacetDescriptorRef[] = [];
  if (!commodityStands) {
    const named = await chatJson({
      model: ctx.model,
      system: systemNaturalSource(withCountry),
      user: JSON.stringify(
        {
          description: ctx.input,
          ...(withCountry ? { country: ctx.country } : {}),
          baseTerm,
        },
        null,
        2
      ),
    });
    source = parseNaturalSource(named.content);
    if (source !== null && sourceSearchedAsCommodity(ctx.cat, ctx.baseCode, recorded.length)) {
      const asCommodity = await resolveF27Phrase(ctx, source);
      for (const facet of await settleCategorySources(ctx, source, asCommodity.facets, attempts)) {
        if (addFacet(ctx, facet)) {
          recorded.push(facet);
          sourceAsCommodity = true;
        }
      }
      if (recorded.length > 0) ctx.originCovered.push(source);
    }
    if (source !== null && !sourceAsCommodity) {
      const resolved = await resolveSourcePhrase(ctx, source);
      for (const facet of await settleCategorySources(ctx, source, resolved.facets, attempts)) {
        if (redundantCommoditySource(ctx, facet)) {
          redundantSource.push(facet);
          continue;
        }
        if (addFacet(ctx, facet)) sourceRecorded.push(facet);
      }
    }
  }

  const replaced =
    sourceReplacesCommodity(
      recorded.map((facet) => facetDetail(ctx, facet)),
      sourceRecorded.map((facet) => facetDetail(ctx, facet))
    ) &&
    sourceRecorded.some((facet) =>
      sourceNarrowsCommodities(
        ctx.cat,
        recorded.map((commodity) => commodity.code),
        facet.code
      )
    );
  if (replaced) {
    for (const facet of recorded) removeFacet(ctx, facet);
  } else if (recorded.length > 0) {
    for (const facet of sourceRecorded) removeFacet(ctx, facet);
    sourceRecorded.length = 0;
  }
  if (source !== null && sourceRecorded.length > 0) ctx.originCovered.push(source);
  if (
    ctx.descriptionKind === "category" &&
    commodity !== null &&
    recorded.length === 0 &&
    sourceRecorded.length === 0 &&
    wordsWithin(commodity, ctx.input) &&
    !wordsWithin(commodity, ctx.baseName)
  ) {
    pushFreeText(ctx.freeText, "member", commodity);
  }

  let narrowed: FacetDescriptorRef | null = null;
  let narrowedDetail: Record<string, unknown> | null = null;
  const sole = !replaced && recorded.length === 1 ? recorded[0]! : null;
  const impliedSource = sole !== null && commodityStands ? impliedSourceOf(ctx.cat, sole.code) : null;
  if (sole !== null && impliedSource !== null && commodity !== null) {
    const matched = await matchCommoditySource(ctx.cat, commodity, impliedSource, {
      model: ctx.model,
      country: ctx.country,
    });
    narrowedDetail = matched.detail;
    if (matched.facet !== null && addFacet(ctx, matched.facet)) {
      narrowed = matched.facet;
      ctx.protectedFacets.add(`${sole.header}.${sole.code}`);
    }
  }

  audit.push({
    step: "residuals_commodity",
    detail: {
      commodity,
      recorded: replaced ? [] : recorded,
      ...(replaced ? { droppedCommodity: recorded } : {}),
      ...(source !== null || sourceRecorded.length > 0 ? { source, sourceRecorded } : {}),
      ...(sourceAsCommodity ? { sourceAsCommodity } : {}),
      ...(redundantSource.length > 0 ? { redundantSource } : {}),
      ...(narrowed !== null ? { narrowed } : {}),
      ...(narrowedDetail !== null ? { narrowedDetail } : {}),
      replaced,
      covered: [...ctx.originCovered],
      ...(attempts.length > 0 ? { attempts } : {}),
    },
  });
}

/** The one animal or plant a commodity implies, when it implies exactly one. */
function impliedSourceOf(cat: Catalogue, code: string): string | null {
  const sources = cat
    .impliedFacets(code)
    .filter((key) => key.startsWith(`${F01}.`))
    .map((key) => key.slice(F01.length + 1));
  return sources.length === 1 ? sources[0]! : null;
}

/** Attributes the description still states, given a locked base term. */
export async function listAttributeSlots(
  input: string,
  baseTerm: BaseTermRef,
  options: { model?: string; country?: string | null } = {}
): Promise<{ model: string; attributes: string[]; omitted: GapOmitted[] }> {
  const cat = Catalogue.load();
  const model = options.model?.trim() || defaultModel();
  const country = options.country ?? null;
  const implicits = impliedNamed(cat, baseTerm.code).map(({ key, name }) => {
    const header = key.split(".")[0] ?? key;
    return `${cat.facetCategory(header)?.label ?? header}: ${name}`;
  });
  const listed = await chatJson({
    model,
    system: systemAttributeSlots(country !== null && country !== ""),
    user: JSON.stringify(
      {
        description: input,
        ...(country !== null && country !== "" ? { country } : {}),
        baseTerm: { code: baseTerm.code, name: cat.term(baseTerm.code)?.name ?? baseTerm.name },
        implicits,
      },
      null,
      2
    ),
  });
  const parsed = parseAttributeSlots(listed.content);
  const attributes: string[] = [];
  const omitted = [...parsed.omitted];
  for (const phrase of parsed.attributes) {
    if (!queryTokensInText(phrase, input)) {
      omitted.push({ phrase, reason: "not_in_input" });
      continue;
    }
    attributes.push(phrase);
  }
  return { model: listed.model, attributes, omitted };
}

/**
 * The legacy leftover list, for comparison. `called` is the whole description,
 * and nothing is covered yet, so the difference from the slot list is the split.
 */
export async function listLegacyInputProperties(
  input: string,
  baseTerm: BaseTermRef,
  options: { model?: string; country?: string | null } = {}
): Promise<{ model: string; properties: string[]; omitted: GapOmitted[] }> {
  const cat = Catalogue.load();
  const model = options.model?.trim() || defaultModel();
  const country = options.country ?? null;
  const implicits = impliedNamed(cat, baseTerm.code).map(({ key, name }) => {
    const header = key.split(".")[0] ?? key;
    return `${cat.facetCategory(header)?.label ?? header}: ${name}`;
  });
  const listed = await chatJson({
    model,
    system: systemFoodstuffInput(country !== null && country !== ""),
    user: JSON.stringify(
      {
        input,
        ...(country !== null && country !== "" ? { country } : {}),
        called: input,
        baseTerm: { code: baseTerm.code, name: cat.term(baseTerm.code)?.name ?? baseTerm.name },
        implicits,
        covered: { facets: [], freeText: [] },
      },
      null,
      2
    ),
  });
  const raw = asUnsorted(parseGapProperties(listed.content));
  const filtered = filterPropertiesToInput(raw, input);
  return {
    model: listed.model,
    properties: filtered.kept.map((p) => p.phrase),
    omitted: [
      ...parseGapOmitted(listed.content),
      ...filtered.dropped.map((d) => ({ phrase: d.phrase, reason: d.reason })),
    ],
  };
}

/**
 * Differentiae of this foodstuff within its genus. Each phrase is placed as a
 * facet. Empty when the genus already denotes the food.
 */
async function askFoodOrigin(
  ctx: PlaceContext,
  description: string,
  implicit: string[],
  audit: AuditEntry[]
): Promise<{ name: string; from: GapProperty[] }> {
  const country = ctx.country;
  const asked = await chatJson({
    model: ctx.model,
    system: systemDifferentiae(country !== null),
    user: JSON.stringify(
      {
        description,
        ...(country !== null ? { country } : {}),
        genus: {
          name: ctx.baseName,
          descriptors: implicit,
          scope: genusScope(ctx.cat.term(ctx.baseCode)?.scopeNote),
        },
      },
      null,
      2
    ),
  });
  const differentiae = parseDifferentiae(asked.content);
  const filtered = dropEarlyClaimRestatements(
    differentiae.map((entry): GapProperty => ({ phrase: entry, kind: "other", name: entry })),
    ctx.fortificationClaim,
    ctx.numericClaim
  );
  audit.push({
    step: "residuals_origin",
    detail: {
      model: asked.model,
      description,
      differentiae,
      fit: ctx.fit,
      ...(filtered.dropped.length > 0 ? { droppedEarlyClaims: filtered.dropped } : {}),
    },
  });
  return { name: description, from: filtered.kept };
}

/** The ingredients and processes the food cannot be without, beyond its words and genus. */
async function askDefiningContents(
  ctx: PlaceContext,
  description: string,
  implicit: string[],
  audit: AuditEntry[]
): Promise<GapProperty[]> {
  const asked = await chatJson({
    model: ctx.model,
    system: systemDefiningContents(),
    user: JSON.stringify(
      {
        description,
        ...(ctx.country !== null ? { country: ctx.country } : {}),
        lists: definingLists(ctx.cat),
        genus: {
          name: ctx.baseName,
          scope: genusScope(ctx.cat.term(ctx.baseCode)?.scopeNote),
          implied: implicit,
        },
      },
      null,
      2
    ),
  });
  const { candidates, kept } = parseDefiningContents(asked.content, ctx.cat);
  audit.push({ step: "residuals_defining", detail: { model: asked.model, description, candidates } });
  return kept.map(({ phrase, kind }): GapProperty => ({ phrase, kind }));
}

async function assignResidualSlots(
  ctx: PlaceContext,
  input: string,
  audit: AuditEntry[],
  given?: string[],
  oneRoute = false
): Promise<AssignResidualsOk> {
  const baseTerm = { code: ctx.baseCode, name: ctx.baseName };
  const listed =
    given !== undefined
      ? { attributes: given, omitted: [], model: "given" }
      : await listAttributeSlots(input, baseTerm, { model: ctx.model, country: ctx.country });
  ctx.food = stripAttributePhrases(input, [...listed.attributes, ...namedPhrases(ctx)]);
  audit.push({
    step: "residuals_slots",
    detail: {
      model: listed.model,
      food: ctx.food,
      attributes: listed.attributes,
      ...(listed.omitted.length > 0 ? { omitted: listed.omitted } : {}),
    },
  });

  placeNamedFacets(ctx, audit);
  await placeDerivativeCommodity(ctx, audit);

  // Collecting records nothing and no phrase needs another's candidates, so
  // the phrases are collected side by side; the drafts keep the phrases' order.
  const drafts: Array<SlotCandidates & { phrase: string; roleClaim: boolean }> = await Promise.all(
    listed.attributes.map(async (phrase) => {
      if (originCoversPhrase(phrase, ctx.originCovered)) {
        return { phrase, candidates: [], attempts: [{ via: "covered_origin" }], roleClaim: false };
      }
      if (statedCoversPhrase(ctx, phrase)) {
        return { phrase, candidates: [], attempts: [{ via: "raw_on_rpc" }], roleClaim: false };
      }
      const collected = await collectSlotCandidates(ctx, phrase);
      return {
        phrase,
        candidates: collected.candidates,
        attempts: collected.attempts,
        implied: collected.implied,
        roleClaim: collected.candidates.some((facet) => ROLE_FACET_HEADERS.has(facet.header)),
      };
    })
  );

  const originResolutions = [];
  if (oneRoute) {
    // An exact base already is the named food: its name adds nothing to define.
    const implicit = impliedNamed(ctx.cat, ctx.baseCode).map(({ key, name }) => {
      const header = key.split(".")[0] ?? key;
      return `${ctx.cat.facetCategory(header)?.label ?? header}: ${name}`;
    });
    const defining = ctx.fit === "exact" ? [] : await askDefiningContents(ctx, input, implicit, audit);
    for (const property of defining) {
      const matched = matchOriginEntry(property.phrase, drafts);
      if (matched.match !== "alone") {
        originResolutions.push({ phrase: property.phrase, placed: "stated", slot: matched.phrase });
        continue;
      }
      originResolutions.push(await placeByKind(ctx, property, "drop"));
    }
  } else if (ctx.descriptionKind === "foodstuff" && given === undefined) {
    const implicit = impliedNamed(ctx.cat, ctx.baseCode).map(({ key, name }) => {
      const header = key.split(".")[0] ?? key;
      return `${ctx.cat.facetCategory(header)?.label ?? header}: ${name}`;
    });
    const origin = await askFoodOrigin(ctx, ctx.food, implicit, audit);
    for (const property of origin.from) {
      const entry = property.name ?? property.phrase;
      if (originCoversPhrase(entry, ctx.originCovered)) {
        originResolutions.push({ phrase: entry, placed: "covered" });
        continue;
      }
      const matched = matchOriginEntry(entry, drafts);
      if (matched.match === "role") {
        originResolutions.push({ phrase: entry, placed: "dropped", reason: "role_facet", slot: matched.phrase });
        continue;
      }
      const collected = await collectSlotCandidates(ctx, entry);
      if (matched.match === "slot") {
        const draft = drafts.find((slot) => slot.phrase === matched.phrase);
        if (draft !== undefined) {
          draft.attempts.push(...collected.attempts, { via: "differentia", phrase: entry });
          for (const facet of collected.candidates) keepFacetCandidate(ctx, facet, draft.candidates);
        }
        originResolutions.push({
          phrase: entry,
          placed: "joined",
          slot: matched.phrase,
          attempts: collected.attempts,
        });
        continue;
      }
      if (collected.candidates.length === 0) {
        markUnplaced(ctx, entry);
        originResolutions.push({
          phrase: entry,
          placed: "dropped",
          reason: "no_facet",
          attempts: collected.attempts,
        });
        continue;
      }
      originResolutions.push(await placeAttributeSlot(ctx, entry, collected));
    }
  }

  const resolutions: Record<string, unknown>[] = [];
  for (const draft of drafts) {
    if (statedCoversPhrase(ctx, draft.phrase)) {
      resolutions.push({ phrase: draft.phrase, placed: "none", reason: "raw_on_rpc" });
      continue;
    }
    resolutions.push(
      await placeAttributeSlot(ctx, draft.phrase, {
        candidates: draft.candidates,
        attempts: draft.attempts,
        implied: draft.implied,
      })
    );
  }
  return finishResiduals(ctx, audit, {
    from: "slots",
    resolutions,
    ...(originResolutions.length > 0 ? { origin: originResolutions } : {}),
  });
}

/**
 * A named composite food: the defining ingredients, a recall of candidate descriptors per facet,
 * and one selection over those ingredients and all candidates. A recalled
 * descriptor no words of the description state is dropped when it is true by
 * default of the genus. Descriptors from earlier steps stay fixed.
 */
async function assignDishRoute(
  ctx: PlaceContext,
  input: string,
  dishPhrase: string,
  audit: AuditEntry[]
): Promise<AssignResidualsResult> {
  const span = findDishSpan(input, dishPhrase);
  if (span === null) {
    audit.push({
      step: "residuals_essence_ungrounded",
      detail: { reason: "name_not_in_input", name: dishPhrase, descriptionKind: ctx.descriptionKind },
    });
    return {
      status: "rejected",
      reason: "named_dish_ungrounded",
      message: `Dish name ${JSON.stringify(dishPhrase)} is not a substring of the input`,
      audit,
    };
  }
  const country = ctx.country !== null && ctx.country !== "" ? ctx.country : null;
  const withCountry = country !== null;
  const countryField = country !== null ? { country } : {};
  const shelf = { name: ctx.baseName, scope: genusScope(ctx.cat.term(ctx.baseCode)?.scopeNote) };
  const ask = (system: string, user: Record<string, unknown>) =>
    chatJson({
      model: ctx.model,
      system,
      user: JSON.stringify({ description: input, ...user, ...countryField }, null, 2),
    });

  const [ingredientsAnswer, recalls] = await Promise.all([
    ask(systemDishIngredients(withCountry), { genus: shelf }),
    Promise.all(
      dishFacets(ctx.baseTermType).map(async (facet) => {
        const terms = dishFacetTerms(ctx.cat, ctx.baseCode, facet);
        if (terms.length === 0) return { facet, codes: [] as string[] };
        const answered = await ask(systemDishRecall(withCountry), {
          genus: shelf,
          facet: dishFacetInfo(ctx.cat, facet),
          descriptors: terms,
        });
        return { facet, codes: parseOfferedCodes(answered.content, new Set(terms.map((t) => t.code))) };
      })
    ),
  ]);

  const ingredients = parseDishIngredients(ingredientsAnswer.content);
  const ingredientResolutions = [];
  const before = new Set(ctx.facets.map((f) => `${f.header}.${f.code}`));
  for (const phrase of ingredients) {
    ingredientResolutions.push(await placeByKind(ctx, { phrase, kind: "ingredient" }, "drop"));
  }
  const placedIngredients = ctx.facets.filter((f) => f.header === "F04" && !before.has(`${f.header}.${f.code}`));
  audit.push({
    step: "residuals_dish_ingredients",
    detail: { model: ingredientsAnswer.model, ingredients, resolutions: ingredientResolutions },
  });

  const candidates: FacetDescriptorRef[] = [];
  for (const { facet, codes } of recalls) {
    for (const code of codes) {
      const ref = { header: facet, code, name: ctx.cat.term(code)?.name ?? code };
      if (addFacet(ctx, ref)) candidates.push(ref);
    }
  }
  audit.push({
    step: "residuals_dish_recall",
    detail: {
      recalled: recalls.filter((r) => r.codes.length > 0),
      added: candidates.map((f) => ({ header: f.header, code: f.code, name: f.name })),
    },
  });

  const recalledWords =
    candidates.length > 0
      ? ask(systemDescriptorWords(withCountry), {
          descriptors: candidates.map((f) => {
            const { code, name } = dishDifferentia(ctx.cat, f.header, f.code);
            return { code, name };
          }),
        }).catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }))
      : null;

  const droppable = [...placedIngredients, ...candidates];
  if (droppable.length > 0) {
    const selection = await ask(systemDishSelection(withCountry), {
      genus: dishSelectionGenus(ctx.cat, ctx.baseCode, shelf),
      differentiae: ctx.facets.map((f) => dishDifferentia(ctx.cat, f.header, f.code)),
      facets: [...new Set(ctx.facets.map((f) => f.header))].map((header) => dishFacetInfo(ctx.cat, header)),
    });
    const kept = parseOfferedCodes(selection.content, new Set(droppable.map((f) => `${f.header}.${f.code}`)));
    const dropped: string[] = [];
    for (const facet of droppable) {
      const key = `${facet.header}.${facet.code}`;
      if (kept.includes(key)) continue;
      removeFacet(ctx, facet);
      dropped.push(key);
    }
    audit.push({ step: "residuals_dish_selection", detail: { model: selection.model, kept, dropped } });
  }
  const answered = recalledWords !== null ? await recalledWords : null;
  if (answered !== null && "error" in answered) {
    audit.push({ step: "residuals_dish_words", detail: { error: answered.error } });
  } else if (answered !== null) {
    const words = parseDescriptorWords(answered.content, new Set(candidates.map((f) => `${f.header}.${f.code}`)));
    audit.push({
      step: "residuals_dish_words",
      detail: {
        model: answered.model,
        words: candidates.map((f) => ({
          header: f.header,
          code: f.code,
          words: words.get(`${f.header}.${f.code}`) ?? null,
        })),
      },
    });
    const wordless = candidates.filter((f) => {
      const key = `${f.header}.${f.code}`;
      return words.has(key) && words.get(key) === null && ctx.facets.some((g) => `${g.header}.${g.code}` === key);
    });
    if (wordless.length > 0) {
      const { broader: _broader, ...genus } = dishSelectionGenus(ctx.cat, ctx.baseCode, shelf);
      const asked = await Promise.all(
        wordless.map(async (facet) => {
          const { code: _code, ...candidate } = dishDifferentia(ctx.cat, facet.header, facet.code);
          const reply = await ask(systemDefaultDifferentia(withCountry), { genus, candidate });
          return { facet, model: reply.model, byDefault: parseByDefault(reply.content) };
        })
      );
      const dropped: FacetDescriptorRef[] = [];
      for (const { facet, byDefault } of asked) {
        if (byDefault !== true) continue;
        removeFacet(ctx, facet);
        dropped.push(facet);
      }
      audit.push({
        step: "residuals_dish_default",
        detail: {
          model: asked[0]!.model,
          asked: asked.map((a) => ({ header: a.facet.header, code: a.facet.code, byDefault: a.byDefault })),
          dropped: dropped.map((f) => ({ header: f.header, code: f.code, name: f.name })),
        },
      });
    }
  }

  return await finishResiduals(ctx, audit, { from: "dish" });
}

export async function assignResiduals(
  input: string,
  baseTerm: BaseTermRef,
  options: AssignResidualsOptions = {}
): Promise<AssignResidualsResult> {
  const cat = Catalogue.load();
  const audit: AuditEntry[] = [];
  const model = options.model?.trim() || defaultModel();
  const implied = impliedKeys(cat, baseTerm.code);
  const impliedF04 = impliedF04Codes(cat, baseTerm.code);
  const implicits = impliedNamed(cat, baseTerm.code);

  const ctx: PlaceContext = {
    cat,
    baseCode: baseTerm.code,
    baseName: cat.term(baseTerm.code)?.name ?? baseTerm.code,
    baseTermType: cat.term(baseTerm.code)?.termType ?? null,
    descriptionKind: options.descriptionKind ?? null,
    memberTypes: memberTermTypes(
      options.descriptionKind ?? null,
      cat.term(baseTerm.code)?.termType ?? null
    ),
    implied,
    impliedF04,
    facets: [],
    freeText: [],
    seenCodes: new Set(),
    limitedSlots: new Set(),
    model,
    input,
    food: input,
    country: options.country ?? null,
    fit: options.fit ?? null,
    fortificationClaim: { status: "none" },
    numericClaim: { fatPercent: null, alcoholPercent: null },
    originCovered: [],
    minorFoods: options.minorFoods ?? [],
    protectedFacets: new Set(),
    named: options.named ?? null,
    stated: options.statedProcesses ?? options.named?.processes ?? [],
    namePhraseParts: options.attributeSlots !== undefined,
    originMatches: new Map(),
    originGaps: new Set(),
    narrowedSource: null,
    unplaced: new Set(),
    label: options.label ?? null,
  };

  if (options.facetSlots !== false && (options.oneRoute === true || !isDishKind(ctx.descriptionKind))) {
    return assignResidualSlots(ctx, input, audit, options.attributeSlots, options.oneRoute === true);
  }

  // --- 0. Fortification (before any ingredient/source placement) ---
  const { claim: fortificationClaim, detail: fortificationDetect } =
    await askFortification(ctx, input);
  ctx.fortificationClaim = fortificationClaim;
  const fortificationPlace = await applyFortification(ctx, fortificationClaim);
  audit.push({
    step: "residuals_fortification",
    detail: { ...fortificationDetect, ...fortificationPlace },
  });
  const fortificationCover = fortificationCovered(fortificationClaim);

  // --- 0b. Fat % / alcohol % (F07 / F11 nearest bucket) ---
  const { claim: numericClaim, detail: numericDetect } = await askNumericContent(
    ctx,
    input
  );
  ctx.numericClaim = numericClaim;
  const numericPlace = await applyNumericContent(ctx, numericClaim);
  audit.push({
    step: "residuals_numeric",
    detail: { ...numericDetect, ...numericPlace },
  });
  const numericCover = numericContentCovered(numericClaim);

  if (isDishKind(ctx.descriptionKind)) {
    return await assignDishRoute(ctx, input, (options.food?.trim() || input).trim(), audit);
  }

  // --- 1. Foodstuff name meaning ---
  const descriptionKind = ctx.descriptionKind;
  /** Foodstuff: the name already resolved. */
  let called: string | null = null;
  /** World knowledge from the origin question, placed after the input's Facets pass. */
  const known: Array<{ property: GapProperty; origin: boolean }> = [];
  let knownFrom: "origin" | null = null;

  if (descriptionKind !== "foodstuff") {
    audit.push({
      step: "residuals_essence",
      detail: {
        skipped: descriptionKind === null ? "no_route_kind" : "not_dish_kind",
        descriptionKind,
      },
    });
  } else {
    const description = (options.food?.trim() || input).trim();
    const implicit = implicits.map(({ key, name }) => {
      const header = key.split(".")[0] ?? key;
      return `${cat.facetCategory(header)?.label ?? header}: ${name}`;
    });
    const origin = await askFoodOrigin(ctx, description, implicit, audit);
    knownFrom = "origin";
    called = origin.name;
    for (const property of origin.from) known.push({ property, origin: true });
  }

  // --- 2. Input vs base ---
  const gapInput = input;
  const properties = await listInputProperties();
  ctx.food = stripAttributePhrases(input, [
    ...properties.map((property) => property.phrase),
    ...namedPhrases(ctx),
  ]);

  const passes: FacetsPass[] = [];
  for (const property of properties) passes.push(await placeFacetsPass(ctx, property, "freeText"));

  const roleClaims = passes
    .filter(claimedByRole)
    .flatMap((p) => [p.property.phrase, ...(p.property.name !== undefined ? [p.property.name] : [])]);
  const knownResolutions = [];
  const knownPlaced: string[] = [];
  const claimedDropped: string[] = [];
  for (const { property, origin } of known) {
    const lookup = property.name ?? property.phrase;
    if (roleClaims.some((claim) => wordsWithin(lookup, claim))) {
      claimedDropped.push(lookup);
      continue;
    }
    if (origin) {
      const attempts: Record<string, unknown>[] = [];
      const placed = await placeOrigin(ctx, lookup, property.kind, true, attempts);
      if (placed.facets.length > 0) knownPlaced.push(lookup);
      knownResolutions.push({
        phrase: lookup,
        placed: placed.facets.length > 0 ? "facet" : "dropped",
        ...(placed.facets[0] !== undefined
          ? {
              facet: placed.facets[0],
              ...(placed.facets.length > 1 ? { facets: placed.facets } : {}),
            }
          : {}),
        attempts,
      });
    } else {
      const resolution = await placeByKind(ctx, property, "drop");
      if (resolution.placed === "facet" && isOriginKind(property.kind)) knownPlaced.push(lookup);
      knownResolutions.push(resolution);
    }
  }
  if (knownFrom !== null) {
    audit.push({
      step: "residuals_place",
      detail: {
        from: knownFrom,
        resolutions: knownResolutions,
        ...(claimedDropped.length > 0 ? { droppedClaimedByRole: claimedDropped } : {}),
        facets: [...ctx.facets],
        freeText: [...ctx.freeText],
      },
    });
  }

  const inputResolutions = [];
  for (const pass of passes) {
    const lookup = pass.property.name ?? pass.property.phrase;
    const alreadyPlaced = knownPlaced.some((k) => wordsWithin(lookup, k) || wordsWithin(k, lookup));
    inputResolutions.push(await finishPlacement(ctx, pass, alreadyPlaced));
  }
  return await finishResiduals(ctx, audit, { from: "input", resolutions: inputResolutions });

  async function listInputProperties(): Promise<GapProperty[]> {
    if (gapInput.trim() === "") {
      audit.push({
        step: "residuals_input",
        detail: { skipped: "empty_gap_input", properties: [] },
      });
      return [];
    }

    if (foodMatchesBaseTerm(gapInput, baseTerm.code, baseTerm.name)) {
      audit.push({
        step: "residuals_input",
        detail: { skipped: "identical_wording", properties: [] },
      });
      return [];
    }

    const covered = {
      facets: ctx.facets.map((f) => ({
        header: f.header,
        code: f.code,
        name: f.name,
      })),
      freeText: [...ctx.freeText],
      ...(fortificationCover !== null ? { fortification: fortificationCover } : {}),
      ...(numericCover !== null ? { numeric: numericCover } : {}),
    };

    const country = options.country ?? null;
    const listed = await chatJson({
      model,
      system: systemInputRelations(descriptionKind, country !== null),
      user: JSON.stringify(
        {
          input: gapInput,
          ...(country !== null ? { country } : {}),
          ...(called !== null ? { called } : {}),
          baseTerm: { code: baseTerm.code, name: baseTerm.name },
          implicits,
          covered,
          ...(descriptionKind !== null ? { descriptionKind } : {}),
        },
        null,
        2
      ),
    });
    const listedRaw = parseGapProperties(listed.content);
    const omitted = parseGapOmitted(listed.content);
    const { kept: inInput, dropped } = filterPropertiesToInput(asUnsorted(listedRaw), gapInput);
    const claimDrop = dropEarlyClaimRestatements(
      inInput,
      ctx.fortificationClaim,
      ctx.numericClaim
    );
    const properties = claimDrop.kept;
    const droppedAll = [
      ...dropped,
      ...claimDrop.dropped.map((p) => ({
        phrase: p.phrase,
        kind: p.kind,
        reason: "early_claim_already_placed",
      })),
    ];
    audit.push({
      step: "residuals_input",
      detail: {
        model: listed.model,
        gapInput,
        ...(called !== null ? { called } : {}),
        properties,
        ...(omitted.length > 0 ? { omitted } : {}),
        ...(droppedAll.length > 0 ? { dropped: droppedAll, raw: listedRaw } : {}),
      },
    });
    return properties;
  }
}

function isOriginKind(kind: GapPropertyKind): boolean {
  return kind === "ingredient" || kind === "source" || kind === "made_from" || kind === "added";
}

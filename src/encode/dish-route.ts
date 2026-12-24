/**
 * Composite foods: the defining ingredients, a recall of candidate descriptors
 * per facet, and one selection over the ingredients and all candidates that
 * keeps a complete, precise, non-redundant and consistent set.
 */

import { DEFAULT_HIERARCHY, type Catalogue } from "../catalogue.js";
import { consumptionDescriptor } from "./consumption-domain.js";
import { catalogueSenses, COUNTRY_GIVEN, DEFINITION_CONTEXT, DEFINITION_GOAL } from "./definition.js";

/**
 * Facets offered to a dish. Ingredients, generic term, fat, alcohol and
 * fortification have their own steps. Source, source-commodity, physical
 * state, production method and part-nature are not used on composite food.
 * Risky-ingredient serves microbiological reporting, not consumption data.
 */
export const DISH_FACETS: readonly string[] = [
  "F28",
  "F22",
  "F17",
  "F08",
  "F10",
  "F18",
  "F19",
  "F20",
  "F23",
  "F24",
  "F06",
];

/** The catalogue's surrounding-medium facet is not for an aggregated composite. */
const SIMPLE_COMPOSITE_ONLY = new Set(["F06"]);

export function dishFacets(termType: string | null): string[] {
  return DISH_FACETS.filter((facet) => !SIMPLE_COMPOSITE_ONLY.has(facet) || termType === "s");
}

export interface DishShelf {
  name: string;
  scope: string;
}

export interface DishTerm {
  code: string;
  name: string;
  scope: string;
}

function dishDescriptionLine(withCountry: boolean): string {
  return withCountry
    ? "- `description`: the food, as understood in the food nomenclature of: `country`."
    : "- `description`: the food.";
}

export function systemDishIngredients(withCountry: boolean): string {
  return `You are an expert in food classification.

${DEFINITION_CONTEXT}

${DEFINITION_GOAL}

Given:
${dishDescriptionLine(withCountry)}
- \`genus\`: the class the food has been placed in, with its \`name\` and its \`scope\` note.

Your task: list the defining ingredients of the described food that the genus does not already convey. Leave out ingredients that the description attaches to a process rather than to the food.

If none, leave \`ingredients\` empty.

Reply with JSON only:
{"ingredients":["<phrase>",...]}

${catalogueSenses(withCountry)}
`;
}

export function systemDishRecall(withCountry: boolean): string {
  return `You are an expert in food classification.

${DEFINITION_CONTEXT}

${DEFINITION_GOAL}

Given:
${dishDescriptionLine(withCountry)}
- \`genus\`: the class the food has been placed in, with its \`name\` and its \`scope\` note.
- \`facet\`: one facet, with its \`name\` and its \`description\`.
- \`descriptors\`: the facet's descriptors, each with a \`code\`, a \`name\`, and its \`scope\` note.

Your task: list the codes of the descriptors that are differentiae of the described food within the genus.

If none, leave \`codes\` empty.

Reply with JSON only:
{"codes":["<code>",...]}

${catalogueSenses(withCountry)}
`;
}

export function systemDishSelection(withCountry: boolean): string {
  const descriptionLines = withCountry
    ? "- `description`: the food, as understood in the food nomenclature of `country`.\n- `country`: the country whose food nomenclature the description uses."
    : "- `description`: the food.";
  return `You are an expert in food classification.

${DEFINITION_CONTEXT} Each facet records one aspect of a food and has its own descriptors.

Goal: a code that denotes the food the description denotes.

Given:
${descriptionLines}
- \`genus\`: the class the food has been placed in, with its \`name\`, its \`scope\` note, the descriptors it already carries (\`implies\`), and the classes it falls under in the catalogue's hierarchy, broadest first (\`broader\`).
- \`differentiae\`: candidate descriptors, each with a \`code\`, a \`name\` preceded by its facet, and its \`scope\` note.
- \`facets\`: the facets of the differentiae, each with its \`name\` and its \`description\`.

Your task: choose the differentiae such that the code, the genus with the chosen differentiae, comes as close as possible to being:
- complete: it expresses every characteristic of the food that the description expresses;
- precise: it asserts no characteristic that the description does not entail;
- non-redundant: no chosen differentia is entailed by the genus or by the other chosen differentiae;
- consistent: no two chosen differentiae exclude each other.

If none, leave \`codes\` empty.

Reply with JSON only:
{"codes":["<code>",...]}

${catalogueSenses(withCountry)}
`;
}

export function systemDefaultDifferentia(withCountry: boolean): string {
  const descriptionLines = withCountry
    ? "- `description`: the food, as understood in the food nomenclature of `country`.\n- `country`: the country whose food nomenclature the description uses."
    : "- `description`: the food.";
  return `You are an expert in food classification.

${DEFINITION_CONTEXT} Each facet records one aspect of a food and has its own descriptors.

Goal: a definition whose every differentia tells us something about the food.

Given:
${descriptionLines}
- \`genus\`: the class the food has been placed in, with its \`name\`, its \`scope\` note, and the descriptors it already carries (\`implies\`).
- \`candidate\`: one more differentia, as a \`name\` preceded by its facet, with its \`scope\` note.

Your task: decide whether \`candidate\` is true by default of the class \`genus\`.

Reply with JSON only:
{"byDefault":true|false}

${catalogueSenses(withCountry)}
`;
}

/** Whether a chosen descriptor says more than the base term already does. */
export function systemDescriptorAdds(): string {
  return `You are an expert in food classification for dietary exposure assessment.

Your task is to decide whether \`descriptor\` says anything about the food that \`baseTerm\` does not already say.

Given:
- \`baseTerm\`: the catalogue class the food has been placed in, with its \`name\`, its \`note\`, and \`implied\`: the descriptors it carries by definition.
- \`descriptor\`: a catalogue descriptor chosen for this food, with its \`name\`, for some a \`note\`, and its \`list\`: the list's \`name\` and \`role\`.

Reply with JSON only:
{"adds":true|false}

${catalogueSenses(false)}
`;
}

/** Whether a phrase no descriptor records says more than the finished code already does. */
export function systemPhraseAdds(): string {
  return `You are an expert in food classification.

${DEFINITION_CONTEXT}

Your task: decide whether \`phrase\` says anything about the food that the definition does not already say. What it says beyond the definition is kept as a note beside the definition.

Given:
- \`description\`: the food description.
${COUNTRY_GIVEN}
- \`phrase\`: words from the description.
- \`genus\`: the class the food has been placed in, with its \`name\`, its \`note\`, and \`implied\`: the descriptors it carries by definition.
- \`differentiae\`: the descriptors chosen for this food, each with its \`name\`, for some a \`note\`, and its \`list\`: the list's \`name\` and \`role\`.

Reply with JSON only:
{"adds":true|false}

${catalogueSenses(true)}
`;
}

/** The answer to the adds question; null when it is not a boolean. */
export function parseAdds(content: unknown): boolean | null {
  const value = body(content).adds;
  return typeof value === "boolean" ? value : null;
}

/** For each descriptor already chosen, the words of the description that state it. */
export function systemDescriptorWords(withCountry: boolean): string {
  const descriptionLines = withCountry
    ? "- `description`: the food, as understood in the food nomenclature of `country`.\n- `country`: the country whose food nomenclature the description uses."
    : "- `description`: the food.";
  return `You are an expert in food classification.

Context: a food description has been expressed in the terms of a food catalogue: a class, with descriptors from the catalogue's facets.

Given:
${descriptionLines}
- \`descriptors\`: the descriptors chosen for the food, each with a \`code\` and a \`name\` preceded by its facet.

Your task: for each descriptor, give the words of the description that state it, copied exactly, or null when no words state it.

Reply with JSON only:
{"descriptors":[{"code":"<code>","words":"<words>"|null}]}

${catalogueSenses(withCountry)}
`;
}

/**
 * Words per offered code, first answer wins. Null when the answer gives no
 * words; a code the answer leaves out is absent.
 */
export function parseDescriptorWords(
  content: unknown,
  offered: ReadonlySet<string>
): Map<string, string | null> {
  const out = new Map<string, string | null>();
  const list = body(content).descriptors;
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    if (item === null || typeof item !== "object") continue;
    const { code, words } = item as { code?: unknown; words?: unknown };
    if (typeof code !== "string" || !offered.has(code) || out.has(code)) continue;
    out.set(code, typeof words === "string" && words.trim() !== "" ? words.trim() : null);
  }
  return out;
}

/** The answer to the default question; null when it is not a boolean. */
export function parseByDefault(content: unknown): boolean | null {
  const value = body(content).byDefault;
  return typeof value === "boolean" ? value : null;
}

function facetLabel(cat: Catalogue, facet: string): string {
  return cat.facetCategory(facet)?.label ?? facet;
}

/** The facet's name and the catalogue's description of it. */
export function dishFacetInfo(cat: Catalogue, facet: string): { name: string; description: string } {
  const category = cat.facetCategory(facet);
  return { name: category?.label ?? facet, description: category?.scopeNote?.trim() ?? "" };
}

/**
 * Every current descriptor of `facet`, minus those the shelf already implies.
 */
export function dishFacetTerms(cat: Catalogue, baseCode: string, facet: string): DishTerm[] {
  const hierarchy = cat.facetCategory(facet)?.hierarchyCode;
  if (hierarchy === undefined) return [];
  const implied = new Set(
    cat
      .impliedFacets(baseCode)
      .filter((key) => key.startsWith(`${facet}.`))
      .map((key) => key.slice(facet.length + 1))
  );
  const out: DishTerm[] = [];
  const seen = new Set<string>();
  const queue = [...cat.children("root", hierarchy)];
  while (queue.length > 0) {
    const code = queue.shift() as string;
    if (seen.has(code) || cat.isDeprecated(code)) continue;
    seen.add(code);
    queue.push(...cat.children(code, hierarchy));
    if (implied.has(code) || !consumptionDescriptor(facet, code)) continue;
    const term = cat.term(code);
    out.push({ code, name: term?.name ?? code, scope: term?.scopeNote?.trim() ?? "" });
  }
  return out;
}

/**
 * The genus as selection sees it: name, scope, its implied descriptors labelled
 * by facet, and the classes above it, broadest first.
 */
export function dishSelectionGenus(
  cat: Catalogue,
  baseCode: string,
  shelf: DishShelf
): { name: string; scope: string; implies: string[]; broader: string[] } {
  const broader: string[] = [];
  for (let code = cat.parent(baseCode, DEFAULT_HIERARCHY); code !== null; code = cat.parent(code, DEFAULT_HIERARCHY)) {
    broader.unshift(cat.term(code)?.name ?? code);
  }
  return {
    ...shelf,
    implies: cat.impliedFacets(baseCode).map((key) => {
      const dot = key.indexOf(".");
      const facet = key.slice(0, dot);
      const code = key.slice(dot + 1);
      return `${facetLabel(cat, facet)}: ${cat.term(code)?.name ?? code}`;
    }),
    broader,
  };
}

/**
 * A candidate descriptor as selection sees it. The code carries its facet,
 * because one descriptor can sit in two facets (Ready-to-eat is both a quality
 * and an intended use).
 */
export function dishDifferentia(
  cat: Catalogue,
  facet: string,
  code: string
): { code: string; name: string; scope: string } {
  const term = cat.term(code);
  return {
    code: `${facet}.${code}`,
    name: `${facetLabel(cat, facet)}: ${term?.name ?? code}`,
    scope: term?.scopeNote?.trim() ?? "",
  };
}

function stringList(raw: unknown): string[] {
  return Array.isArray(raw)
    ? raw.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter((x) => x !== "")
    : [];
}

function body(content: unknown): Record<string, unknown> {
  return content !== null && typeof content === "object" ? (content as Record<string, unknown>) : {};
}

export function parseDishIngredients(content: unknown): string[] {
  return [...new Set(stringList(body(content).ingredients))];
}

/** Codes from a `codes` answer that were offered, in answer order, without repeats. */
export function parseOfferedCodes(content: unknown, offered: ReadonlySet<string>): string[] {
  return [...new Set(stringList(body(content).codes).filter((code) => offered.has(code)))];
}

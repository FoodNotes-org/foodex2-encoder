/**
 * One reading of a food description: split it into phrases once, then, after
 * the base term, ask which phrases state something the base term does not.
 * Those phrases are looked up whole; for processes and parts, against the
 * catalogue's full lists.
 */

import { Catalogue, TERM_TYPE_LABELS } from "../catalogue.js";
import { chatJson, LlmError } from "../llm.js";
import {
  listedProcesses,
  parseStatedProcesses,
  partCodes,
  processCodes,
  type NamedFacets,
} from "./base-compare.js";
import { catalogueSenses, COUNTRY_GIVEN, DEFINITION_CONTEXT, DEFINITION_GOAL, LOOKUP_GOAL } from "./definition.js";

const PART_HIERARCHY = "partcon";

const FRAMING = `You are an expert in food classification.

${DEFINITION_CONTEXT}

${DEFINITION_GOAL}`;

const LOOKUP_FRAMING = `You are an expert in food classification.

${DEFINITION_CONTEXT}

${LOOKUP_GOAL}`;

const SYSTEM_SPLIT = `${FRAMING}

Your task: split the description into phrases, each stating one thing about the food, so that each phrase can be looked up on its own in the catalogue.

Given:
- \`description\`: the food description.
${COUNTRY_GIVEN}

A word that only qualifies another word belongs in that word's phrase. The medium of a process stays with the process. A qualifier of several items goes in each item's phrase. Alternatives joined by "or" are one phrase. So are other names for the same food.

Take each phrase's words from the description. Every word that says something about the food is in a phrase. Leave out only words that join phrases.

Reply with JSON only:
{"phrases":["<text>",...]}

${catalogueSenses()}
`;

const SYSTEM_LEFT = `You are an expert in food classification.

Context: a food description is being expressed in the terms of a food catalogue, for use in dietary exposure assessment. The expression is a definition: a genus, which is a class of foods in the catalogue, and differentiae, which are catalogue descriptors, each stating one attribute of a food (the catalogue calls them facet descriptors).

${LOOKUP_GOAL}

Your task: for each phrase of the description, say whether it states anything about the food that the genus does not, so that the differentiae express what those phrases state.

Given:
- \`description\`: the food description.
- \`country\`: the country whose food nomenclature the description uses.
- \`genus\`: the class the described food has been placed in:
  - \`name\`: its name in the catalogue;
  - \`type\`: the kind of food the class holds, such as a raw primary commodity or a composite food;
  - \`scope\`: the catalogue's note on what the class includes;
  - \`implied\`: descriptors that hold for every food in the class.
- \`phrases\`: the parts of the description, each stating one thing about the food. Take each phrase in the sense it has within the description.

The foods the genus holds are those that fit its type, scope and implied descriptors. A phrase states something the genus does not when it denotes only some of those foods.

For each phrase, give \`left\` true when it states something the genus does not, and false when it does not.

Reply with JSON only:
{"phrases":[{"phrase":"<text>","left":true|false},...]}

${catalogueSenses()}
`;

const PHRASE_GIVEN = `- \`description\`: the food description, in full. Read the phrase in this context.
${COUNTRY_GIVEN}
- \`phrase\`: one phrase of the description.`;

const SYSTEM_PHRASE_PROCESSES = `${LOOKUP_FRAMING}

Your task: say which of these processes, if any, the phrase states.

Given:
${PHRASE_GIVEN}
- \`processes\`: the catalogue's processes, each with a \`code\`, a \`name\`, a \`note\` when the catalogue defines it, and \`otherNames\` when the catalogue gives any. A process and the processes under it are both listed.

Name the most specific process the phrase states. When no listed process is the one the words state, name none rather than a broader process.

When \`phrase\` is a disjunction ("x or y"), the food falls within the union of the classes its alternatives denote: name the narrowest process whose class contains that union, not the alternatives.

Reply with JSON only:
{"processes":[{"code":"<code>"}]}

An empty list means the phrase states no process.

${catalogueSenses()}
`;

const SYSTEM_PHRASE_PARTS = `${LOOKUP_FRAMING}

Your task: say which of these parts, if any, the phrase names explicitly.

Given:
${PHRASE_GIVEN}
- \`parts\`: the catalogue's parts consumed or analysed, each with a \`code\`, a \`name\`, the \`group\` it is listed under, and \`otherNames\` when the catalogue gives any.

Words that say what the food is packed in do not say whether that medium is eaten. Where a part listed for the kind of food described and a part listed for food in general mean the same, name the first.

Reply with JSON only:
{"parts":[{"code":"<code>"}]}

An empty list means the phrase names no part.

${catalogueSenses()}
`;

function strings(raw: unknown): string[] {
  return Array.isArray(raw)
    ? raw.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter((x) => x !== "")
    : [];
}

export function parsePhrases(content: unknown): string[] {
  const body = content !== null && typeof content === "object" ? (content as Record<string, unknown>) : {};
  return strings(body.phrases);
}

export interface PhraseLeft {
  phrase: string;
  /** The phrase states something the genus does not. */
  left: boolean;
}

/** One entry per given phrase, in order; a phrase the reply skipped or left unclear is left. */
export function parsePhrasesLeft(content: unknown, phrases: readonly string[]): PhraseLeft[] {
  const body = content !== null && typeof content === "object" ? (content as Record<string, unknown>) : {};
  const items = Array.isArray(body.phrases) ? body.phrases : [];
  const covered = new Set<string>();
  for (const item of items) {
    if (item === null || typeof item !== "object") continue;
    const { phrase, left } = item as { phrase?: unknown; left?: unknown };
    if (typeof phrase === "string" && left === false) covered.add(phrase.trim());
  }
  return phrases.map((phrase) => ({ phrase, left: !covered.has(phrase) }));
}

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** The phrases with a word the description does not have: reworded or translated. */
export function phrasesNotFromDescription(description: string, phrases: readonly string[]): string[] {
  const own = new Set(words(description));
  return phrases.filter((phrase) => words(phrase).some((word) => !own.has(word)));
}

/** Asked twice at most; a split whose phrases are not in the description's own words is refused. */
export async function splitDescription(
  description: string,
  country: string | null,
  model?: string
): Promise<{ model: string; phrases: string[] }> {
  let foreign: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const answered = await chatJson({
      ...(model !== undefined ? { model } : {}),
      system: SYSTEM_SPLIT,
      user: JSON.stringify({ description, ...(country !== null ? { country } : {}) }, null, 2),
    });
    const phrases = parsePhrases(answered.content);
    foreign = phrasesNotFromDescription(description, phrases);
    if (foreign.length === 0) return { model: answered.model, phrases };
  }
  throw new LlmError("model_response_invalid", `Split rewords the description: ${foreign.map((p) => JSON.stringify(p)).join(", ")}`);
}

/** The genus as the left question shows it: name, term type, full scope note, implied descriptors. */
export function leftGenus(cat: Catalogue, baseCode: string): Record<string, unknown> {
  const term = cat.term(baseCode);
  return {
    name: term?.name ?? baseCode,
    type: TERM_TYPE_LABELS[term?.termType ?? ""] ?? null,
    scope: (term?.scopeNote ?? "").trim(),
    implied: cat.impliedFacets(baseCode).map((key) => {
      const [header, code] = key.split(".");
      return `${cat.facetCategory(header!)?.label ?? header}: ${cat.term(code!)?.name ?? code}`;
    }),
  };
}

export async function phrasesLeft(
  description: string,
  country: string | null,
  baseCode: string,
  phrases: readonly string[],
  model?: string
): Promise<{ model: string; phrases: PhraseLeft[] }> {
  if (phrases.length === 0) return { model: "none", phrases: [] };
  const answered = await chatJson({
    ...(model !== undefined ? { model } : {}),
    system: SYSTEM_LEFT,
    user: JSON.stringify(
      {
        description,
        ...(country !== null ? { country } : {}),
        genus: leftGenus(Catalogue.load(), baseCode),
        phrases,
      },
      null,
      2
    ),
  });
  return { model: answered.model, phrases: parsePhrasesLeft(answered.content, phrases) };
}

/** Every part, with the group it is listed under. */
export function listedParts(
  cat: Catalogue
): Array<{ code: string; name: string; otherNames?: string[]; group?: string }> {
  return listedProcesses(cat, partCodes(cat)).map((part) => {
    const parent = cat.parent(part.code, PART_HIERARCHY);
    const group = parent !== null ? cat.term(parent)?.name : undefined;
    return { ...part, ...(group ? { group } : {}) };
  });
}

/** The processes and parts one phrase states, each from the catalogue's full list. */
export async function namePhraseFacets(
  description: string,
  phrase: string,
  country: string | null,
  model?: string
): Promise<NamedFacets> {
  const cat = Catalogue.load();
  const given = { description, ...(country !== null ? { country } : {}), phrase };
  const ask = (system: string, list: Record<string, unknown>) =>
    chatJson({
      ...(model !== undefined ? { model } : {}),
      system,
      userPrefix: JSON.stringify(list, null, 2),
      user: JSON.stringify(given, null, 2),
    });
  const [processes, parts] = await Promise.all([
    ask(SYSTEM_PHRASE_PROCESSES, { processes: listedProcesses(cat, processCodes(cat), true) }),
    ask(SYSTEM_PHRASE_PARTS, { parts: listedParts(cat) }),
  ]);
  return {
    processes: parseStatedProcesses(processes.content, processCodes(cat)) ?? [],
    parts: parseStatedProcesses(parts.content, partCodes(cat), "parts") ?? [],
  };
}

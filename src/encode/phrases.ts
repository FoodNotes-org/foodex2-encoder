/**
 * One reading of a food description: split it into phrases once and, before
 * the base term is chosen, ask of each phrase whether it states a process and
 * which catalogue process that is. After the base term the phrases are looked
 * up whole; for parts, against the catalogue's full list.
 */

import { Catalogue, TERM_TYPE_LABELS } from "../catalogue.js";
import { chatJson, LlmError } from "../llm.js";
import {
  listedProcessCodes,
  listedProcesses,
  parseStatedProcesses,
  partCodes,
  processCodes,
  processTree,
  type StatedProcess,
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

/**
 * The first process question (BT-19): does the phrase say what was done to a
 * food. A name of a food states no process; how that food is made comes with
 * its term.
 */
export const SYSTEM_STATES_PROCESS = `You are an expert in food classification.

Your task: say whether a phrase of a food description states a process. The phrases that do are then matched to a catalogue of processes.

Given:
- \`description\`: a food description, in the food nomenclature of \`country\`.
- \`phrase\`: one phrase of \`description\`.

A phrase states a process when it says what was done to a food. A phrase that names a food states no process, whatever processes that food is made by.

Reply with JSON only:
{"process": true|false}
`;

/**
 * The second process question (BT-19), asked of a phrase that states a
 * process: where the catalogue's process tree places it.
 */
export const SYSTEM_WHICH_PROCESS = `You are an expert in food classification.

Your task: place the process that a phrase of a food description states in a catalogue of processes.

Given:
- \`description\`: a food description, in the food nomenclature of \`country\`.
- \`phrase\`: a phrase of \`description\` that states a process.
- \`processes\`: the catalogue's processes, as a tree. Each has a \`code\` and a \`name\`, a \`note\` when the catalogue defines it, \`otherNames\` when the catalogue gives any, and \`narrower\`: its narrower processes.

The stated process is the process that \`phrase\` denotes in \`description\`. Where the phrase gives alternatives, the stated process is what the alternatives have in common.

Choose the most specific catalogue process that subsumes the stated process.

Reply with JSON only:
{"code":"<code>"}
or, when no catalogue process subsumes it:
{"code":null}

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

/** One question about one phrase, with the catalogue list it is answered from, when it has one. */
function askAboutPhrase(
  system: string,
  list: Record<string, unknown> | null,
  description: string,
  phrase: string,
  country: string | null,
  model?: string
) {
  return chatJson({
    ...(model !== undefined ? { model } : {}),
    system,
    ...(list !== null ? { userPrefix: JSON.stringify(list, null, 2) } : {}),
    user: JSON.stringify({ description, ...(country !== null ? { country } : {}), phrase }, null, 2),
  });
}

/** The first question's reply: true or false. Null when it is neither. */
export function parseStatesProcess(content: unknown): boolean | null {
  if (content === null || typeof content !== "object") return null;
  const answer = (content as { process?: unknown }).process;
  return typeof answer === "boolean" ? answer : null;
}

/**
 * Where the second question placed a stated process: on a process that
 * records it, on a heading, or nowhere in the catalogue. A heading groups
 * processes and records none (guidance Table 12).
 */
export type PlacedProcess =
  | { at: "process"; code: string }
  | { at: "heading"; code: string }
  | { at: "none" };

/** The second question's reply. Null when it is a code that is not a listed process, or no reply of that shape. */
export function parsePlacedProcess(
  content: unknown,
  listed: ReadonlySet<string>,
  recordable: ReadonlySet<string>
): PlacedProcess | null {
  if (content === null || typeof content !== "object" || !("code" in content)) return null;
  const raw = (content as { code: unknown }).code;
  if (raw === null) return { at: "none" };
  if (typeof raw !== "string") return null;
  const code = raw.trim().toUpperCase();
  if (recordable.has(code)) return { at: "process", code };
  if (listed.has(code)) return { at: "heading", code };
  return null;
}

/** The first question, asked of one phrase. The encoder always gives a country. */
export async function phraseStatesProcess(
  description: string,
  phrase: string,
  country: string | null,
  model?: string
): Promise<boolean> {
  const answered = await askAboutPhrase(SYSTEM_STATES_PROCESS, null, description, phrase, country, model);
  const answer = parseStatesProcess(answered.content);
  if (answer === null) {
    throw new LlmError("model_response_invalid", `No true or false on whether ${JSON.stringify(phrase)} states a process`);
  }
  return answer;
}

/** The second question, asked of one phrase that states a process. */
export async function placeStatedProcess(
  description: string,
  phrase: string,
  country: string | null,
  model?: string
): Promise<PlacedProcess> {
  const cat = Catalogue.load();
  const answered = await askAboutPhrase(
    SYSTEM_WHICH_PROCESS,
    { processes: processTree(cat) },
    description,
    phrase,
    country,
    model
  );
  const placed = parsePlacedProcess(answered.content, listedProcessCodes(cat), processCodes(cat));
  if (placed === null) {
    throw new LlmError("model_response_invalid", `No catalogue process or null for the process ${JSON.stringify(phrase)} states`);
  }
  return placed;
}

/** What one phrase of the description says about processes. */
export interface PhraseProcesses {
  phrase: string;
  /** The phrase says what was done to a food. */
  statesProcess: boolean;
  /** The catalogue process that records it: none or one, carrying the phrase. */
  processes: StatedProcess[];
  /** The heading the stated process was placed under, when no process records it. */
  heading?: string;
}

/** The two process questions, as `readPhraseProcess` asks them. */
export interface ProcessQuestions {
  states: typeof phraseStatesProcess;
  place: typeof placeStatedProcess;
}

const PROCESS_QUESTIONS: ProcessQuestions = { states: phraseStatesProcess, place: placeStatedProcess };

/**
 * One phrase read for a process: does it state one, and if it does, which
 * catalogue process records it. The second question is asked only of a
 * phrase that states a process.
 */
export async function readPhraseProcess(
  description: string,
  phrase: string,
  country: string | null,
  model?: string,
  questions: ProcessQuestions = PROCESS_QUESTIONS
): Promise<PhraseProcesses> {
  if (!(await questions.states(description, phrase, country, model))) {
    return { phrase, statesProcess: false, processes: [] };
  }
  const placed = await questions.place(description, phrase, country, model);
  return {
    phrase,
    statesProcess: true,
    processes: placed.at === "process" ? [{ code: placed.code, phrase }] : [],
    ...(placed.at === "heading" ? { heading: placed.code } : {}),
  };
}

/** The process one phrase states, as the catalogue records it: none or one. */
export async function namePhraseProcesses(
  description: string,
  phrase: string,
  country: string | null,
  model?: string
): Promise<StatedProcess[]> {
  return (await readPhraseProcess(description, phrase, country, model)).processes;
}

/** The parts one phrase names, from the catalogue's full list. */
export async function namePhraseParts(
  description: string,
  phrase: string,
  country: string | null,
  model?: string
): Promise<StatedProcess[]> {
  const cat = Catalogue.load();
  const answered = await askAboutPhrase(
    SYSTEM_PHRASE_PARTS,
    { parts: listedParts(cat) },
    description,
    phrase,
    country,
    model
  );
  return parseStatedProcesses(answered.content, partCodes(cat), "parts") ?? [];
}

/**
 * The process each phrase states, asked once, side by side. The base term
 * is chosen with them and the facets are placed from them.
 */
export function namePhrasesProcesses(
  description: string,
  phrases: readonly string[],
  country: string | null,
  model?: string
): Promise<PhraseProcesses[]> {
  return Promise.all(phrases.map((phrase) => readPhraseProcess(description, phrase, country, model)));
}

/** The processes the phrases state, each once, with the first phrase that states it. */
export function statedByPhrases(named: readonly PhraseProcesses[]): StatedProcess[] {
  const seen = new Set<string>();
  return named
    .flatMap(({ processes }) => processes)
    .filter(({ code }) => (seen.has(code) ? false : (seen.add(code), true)));
}

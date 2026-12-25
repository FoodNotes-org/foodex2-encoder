/**
 * The processes and parts a food description states, named from the whole
 * catalogue process list and part list, each with the words that state it.
 * They are placed as facets. The base term is searched for and chosen on the
 * description as given: no word is taken out of it here.
 */

import { Catalogue } from "../catalogue.js";
import { isHierarchyTerm } from "../rules/check.js";
import { countryParagraph } from "../country.js";
import { catalogueSenses, COUNTRY_GIVEN, DEFINITION_CONTEXT, LOOKUP_GOAL } from "./definition.js";
import { chatJson } from "../llm.js";

const PROCESS_HIERARCHY = "process";
const PART_HIERARCHY = "partcon";

export interface StatedProcess {
  code: string;
  /** The words from the description that state it, or null when not given. */
  phrase: string | null;
}

let cachedProcessCodes: Set<string> | null = null;
let cachedPartCodes: Set<string> | null = null;

/** Every process term the catalogue still uses. */
export function processCodes(cat: Catalogue): ReadonlySet<string> {
  if (cachedProcessCodes !== null) return cachedProcessCodes;
  cachedProcessCodes = new Set(
    Object.entries(cat.data.terms)
      .filter(([code, term]) => term.status !== "DEPRECATED" && cat.belongsTo(code, PROCESS_HIERARCHY))
      .map(([code]) => code)
  );
  return cachedProcessCodes;
}

/**
 * Every part term the catalogue still uses, without its headings. A part the
 * food is only (Only skin, Only peel) names the food itself, so it is left out.
 */
export function partCodes(cat: Catalogue): ReadonlySet<string> {
  if (cachedPartCodes !== null) return cachedPartCodes;
  cachedPartCodes = new Set(
    Object.entries(cat.data.terms)
      .filter(
        ([code, term]) =>
          term.status !== "DEPRECATED" &&
          cat.belongsTo(code, PART_HIERARCHY) &&
          !isHierarchyTerm(term) &&
          !(term.name ?? "").startsWith("Only ")
      )
      .map(([code]) => code)
  );
  return cachedPartCodes;
}

export function parseStatedProcesses(
  content: unknown,
  allowed: ReadonlySet<string>,
  key: "processes" | "parts" = "processes"
): StatedProcess[] | null {
  if (content === null || typeof content !== "object") return null;
  const processes = (content as Record<string, unknown>)[key];
  if (!Array.isArray(processes)) return null;
  const out: StatedProcess[] = [];
  const seen = new Set<string>();
  for (const item of processes) {
    if (item === null || typeof item !== "object") continue;
    const raw = (item as { code?: unknown }).code;
    if (typeof raw !== "string") continue;
    const code = raw.trim().toUpperCase();
    if (!allowed.has(code) || seen.has(code)) continue;
    seen.add(code);
    const phrase = (item as { phrase?: unknown }).phrase;
    out.push({ code, phrase: typeof phrase === "string" && phrase.trim() !== "" ? phrase.trim() : null });
  }
  return out;
}

export function systemStatedProcesses(withCountry: boolean): string {
  return `You are an expert in food classification.

${DEFINITION_CONTEXT}

${LOOKUP_GOAL}

A process denotes the class of foods it has been applied to.

Task: list the processes the description denotes, each the narrowest process whose class the food the description denotes falls within. A disjunction in the description ("x or y") denotes the union of the classes its alternatives denote.

Given:
- \`description\`: the food description.
${withCountry ? `${COUNTRY_GIVEN}\n` : ""}- \`processes\`: the catalogue's processes, each with a \`code\`, a \`name\`, a \`note\` when the catalogue defines it, and \`otherNames\` when it gives any.

Reply with JSON only:
{"processes":[{"code":"<code>","phrase":"<words>"}]}

\`phrase\` is the words of the description that denote the process, copied exactly; they are left out when the food itself is looked up. An empty list means the description denotes no process.

${catalogueSenses(withCountry)}`;
}

export function systemStatedParts(withCountry: boolean): string {
  return `You are an expert in food classification.

Task: name which of these parts, if any, the description names explicitly, and the words that name each.

Given:
- \`description\`: the food description.
- \`parts\`: each has a \`code\` and a \`name\`, and \`otherNames\` when the catalogue gives any.
${countryParagraph(withCountry, "description")}
Words that say what the food is packed in do not say whether that medium is eaten.

For each part, \`phrase\` is the whole run of words from the description that states it. Parts stated together share one phrase. A phrase never includes the words that name the food.

Reply with JSON only:
{"parts":[{"code":"<code>","phrase":"<text>"}]}

An empty list means the description states none of these parts.

${catalogueSenses(withCountry)}`;
}

/** Processes and parts a foodstuff's description states, named once from the full catalogue lists. */
export interface NamedFacets {
  processes: StatedProcess[];
  parts: StatedProcess[];
}

export function listedProcesses(
  cat: Catalogue,
  codes: Iterable<string>,
  withNotes = false
): Array<{ code: string; name: string; note?: string; otherNames?: string[] }> {
  return [...codes]
    .filter((code) => cat.term(code) !== undefined)
    .map((code) => {
      const term = cat.term(code);
      const note = withNotes ? term?.scopeNote?.trim() : undefined;
      const otherNames = cat.altNames(code);
      return {
        code,
        name: term?.name ?? code,
        ...(note ? { note } : {}),
        ...(otherNames.length > 0 ? { otherNames } : {}),
      };
    })
    .sort((a, b) => a.code.localeCompare(b.code));
}

const WORD_CHAR = /[\p{L}\p{N}]/u;
/** Words joined by a slash ("joint/slices") are one word: a phrase is not cut out of them. */
const JOINED_WORD_CHAR = /[\p{L}\p{N}/]/u;

function findPhraseSpan(text: string, phrase: string): number {
  const lowerText = text.toLowerCase();
  const lowerPhrase = phrase.toLowerCase();
  if (lowerPhrase === "") return -1;
  const checkStart = WORD_CHAR.test(lowerPhrase[0]!);
  const checkEnd = WORD_CHAR.test(lowerPhrase[lowerPhrase.length - 1]!);
  let from = 0;
  while (from <= lowerText.length - lowerPhrase.length) {
    const at = lowerText.indexOf(lowerPhrase, from);
    if (at < 0) return -1;
    const beforeOk = !checkStart || at === 0 || !JOINED_WORD_CHAR.test(lowerText[at - 1]!);
    const end = at + lowerPhrase.length;
    const afterOk = !checkEnd || end === lowerText.length || !JOINED_WORD_CHAR.test(lowerText[end]!);
    if (beforeOk && afterOk) return at;
    from = at + 1;
  }
  return -1;
}

/**
 * The description with each phrase cut out where it occurs, and the phrases
 * that were. A phrase not found on word boundaries is left. Empty brackets and
 * comma parts are dropped; when nothing would remain the description is kept whole.
 */
export function removePhrases(
  description: string,
  phrases: readonly string[]
): { text: string; removed: string[] } {
  let text = description;
  const removed: string[] = [];
  for (const phrase of phrases) {
    const at = findPhraseSpan(text, phrase);
    if (at < 0) continue;
    removed.push(text.slice(at, at + phrase.length));
    text = `${text.slice(0, at)} ${text.slice(at + phrase.length)}`;
  }
  const cleaned = text
    .replace(/\(\s*\)|\[\s*\]/g, " ")
    .split(",")
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter((part) => part !== "")
    .join(", ");
  return cleaned === "" ? { text: description, removed: [] } : { text: cleaned, removed };
}

/** Name the processes and parts a description states, without deciding the base term. */
export async function nameStatedFacets(
  description: string,
  country: string | null,
  model: string
): Promise<NamedFacets> {
  const cat = Catalogue.load();
  const withCountry = country !== null && country !== "";
  const countryField = withCountry ? { country } : {};
  const [statedCall, partsCall] = await Promise.all([
    chatJson({
      model,
      system: systemStatedProcesses(withCountry),
      userPrefix: JSON.stringify({ processes: listedProcesses(cat, processCodes(cat), true) }, null, 2),
      user: JSON.stringify({ description, ...countryField }, null, 2),
    }),
    chatJson({
      model,
      system: systemStatedParts(withCountry),
      userPrefix: JSON.stringify({ parts: listedProcesses(cat, partCodes(cat)) }, null, 2),
      user: JSON.stringify({ description, ...countryField }, null, 2),
    }),
  ]);
  return {
    processes: parseStatedProcesses(statedCall.content, processCodes(cat)) ?? [],
    parts: parseStatedProcesses(partsCall.content, partCodes(cat), "parts") ?? [],
  };
}

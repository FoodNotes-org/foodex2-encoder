/**
 * The catalogue's processes and parts as the questions about a phrase are
 * shown them and as their answers are checked: the process list and tree,
 * the part list, and the reply parser. The questions are in `phrases.ts`.
 * Also the phrase cutter the facet step uses.
 */

import { Catalogue } from "../catalogue.js";
import { isHierarchyTerm } from "../rules/check.js";

const PROCESS_HIERARCHY = "process";
const PART_HIERARCHY = "partcon";

export interface StatedProcess {
  code: string;
  /** The words from the description that state it, or null when not given. */
  phrase: string | null;
}

let cachedListedProcessCodes: Set<string> | null = null;
let cachedProcessCodes: Set<string> | null = null;
let cachedPartCodes: Set<string> | null = null;

/**
 * The catalogue's group Generic process descriptors: Raw, Unprocessed,
 * Processed, Preserved, Semi-preserved. They sit in the process facet and
 * state a condition of the food, not something done to it (BT-11).
 */
export const CONDITION_GROUP = "A0C0Q";

/** In the condition group: the group itself or a descriptor under it. */
export function isCondition(cat: Catalogue, code: string): boolean {
  return cat.isAncestor(CONDITION_GROUP, code, PROCESS_HIERARCHY);
}

/**
 * The process terms a question is shown: every one the catalogue still uses,
 * its headings included, so a stated process can be placed where it belongs.
 * The condition group is left out: a condition is matched like any other
 * attribute.
 */
export function listedProcessCodes(cat: Catalogue): ReadonlySet<string> {
  if (cachedListedProcessCodes !== null) return cachedListedProcessCodes;
  cachedListedProcessCodes = new Set(
    Object.entries(cat.data.terms)
      .filter(
        ([code, term]) =>
          term.status !== "DEPRECATED" && cat.belongsTo(code, PROCESS_HIERARCHY) && !isCondition(cat, code)
      )
      .map(([code]) => code)
  );
  return cachedListedProcessCodes;
}

/**
 * The process terms a stated process is recorded by: the listed ones without
 * the headings. A hierarchy term groups processes for browsing and is not
 * used in coding (guidance Table 12), so a process placed under a heading
 * alone is not recorded.
 */
export function processCodes(cat: Catalogue): ReadonlySet<string> {
  if (cachedProcessCodes !== null) return cachedProcessCodes;
  cachedProcessCodes = new Set(
    [...listedProcessCodes(cat)].filter((code) => {
      const term = cat.term(code);
      return term !== undefined && !isHierarchyTerm(term);
    })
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

/** The processes and parts one phrase of a description states. */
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

/** A listed process with the listed processes directly under it. */
export interface ProcessNode {
  code: string;
  name: string;
  note?: string;
  otherNames?: string[];
  narrower?: ProcessNode[];
}

let cachedProcessTree: ProcessNode[] | null = null;

/**
 * The listed processes as the catalogue arranges them: each top group with
 * its narrower processes under it, headings included. A question that places
 * a stated process is shown this, so a process and the ones under it are not
 * read as a flat list of alternatives.
 */
export function processTree(cat: Catalogue): readonly ProcessNode[] {
  if (cachedProcessTree !== null) return cachedProcessTree;
  const listed = listedProcessCodes(cat);
  const entries = new Map(listedProcesses(cat, listed, true).map((entry) => [entry.code, entry]));
  const under = (parent: string): ProcessNode[] =>
    cat
      .children(parent, PROCESS_HIERARCHY)
      .filter((code) => listed.has(code))
      .sort()
      .map((code) => {
        const narrower = under(code);
        return { ...entries.get(code)!, ...(narrower.length > 0 ? { narrower } : {}) };
      });
  cachedProcessTree = under("root");
  return cachedProcessTree;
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

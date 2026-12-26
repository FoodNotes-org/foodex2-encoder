/**
 * For one process a description states: which candidate term denotes the food
 * the process was applied to. For "Pork, ground, raw", Mincing was applied to
 * Pig fresh meat. The process rule (process-rule.ts) takes the answers.
 */

import { Catalogue } from "../catalogue.js";
import { chatJson } from "../llm.js";
import { pickAllowedCode } from "./answers.js";
import type { StatedProcess } from "./base-compare.js";
import { classifyScopeNote, TERM_FIELDS_GIVEN, TERM_NOTE_GIVEN } from "./classify-ladder.js";
import { catalogueSenses } from "./definition.js";
import type { AppliedProcess } from "./process-rule.js";

export const SYSTEM_APPLIED_TO = `You are an expert in food classification.

Your task is to identify which term of a food catalogue denotes the food that a process was applied to.

You are given:
- \`item\`: a food description, in the food nomenclature of \`country\`.
- \`process\`: a process that \`item\` states. It has a \`name\`, a \`note\` when the catalogue defines it, and \`phrase\`, the words of \`item\` that state it.
- \`terms\`: catalogue terms. ${TERM_FIELDS_GIVEN} ${TERM_NOTE_GIVEN}

Reply with JSON only:
{"code":"<code>"}
or, when no term denotes that food:
{"code":null}

${catalogueSenses(true)}
`;

/** What the question is given: the description, its country, the process and the terms, each with its note. */
export function appliedToPayload(
  cat: Catalogue,
  description: string,
  country: string,
  process: StatedProcess,
  terms: readonly { code: string; name: string }[]
): Record<string, unknown> {
  const processNote = cat.term(process.code)?.scopeNote?.trim();
  return {
    item: description,
    country,
    process: {
      name: cat.term(process.code)?.name ?? process.code,
      ...(processNote ? { note: processNote } : {}),
      phrase: process.phrase,
    },
    terms: terms.map((term) => {
      const note = classifyScopeNote(cat, term.code);
      return { code: term.code, name: term.name, ...(note !== undefined ? { note } : {}) };
    }),
  };
}

/** The term one stated process was applied to; null when the reply names none of `terms`. */
export async function askAppliedTo(
  description: string,
  country: string,
  process: StatedProcess,
  terms: readonly { code: string; name: string }[],
  model?: string
): Promise<AppliedProcess> {
  if (terms.length === 0) return { code: process.code, appliedTo: null };
  const answered = await chatJson({
    ...(model !== undefined ? { model } : {}),
    system: SYSTEM_APPLIED_TO,
    user: JSON.stringify(appliedToPayload(Catalogue.load(), description, country, process, terms), null, 2),
  });
  return {
    code: process.code,
    appliedTo: pickAllowedCode(answered.content, new Set(terms.map((term) => term.code))),
  };
}

/** One question per stated process, asked side by side. */
export async function appliedProcesses(
  description: string,
  country: string,
  processes: readonly StatedProcess[],
  terms: readonly { code: string; name: string }[],
  model?: string
): Promise<AppliedProcess[]> {
  return Promise.all(processes.map((process) => askAppliedTo(description, country, process, terms, model)));
}

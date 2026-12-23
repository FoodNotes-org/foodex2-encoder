/**
 * Select-stage fit classification over the full recall pool.
 * SKOS-aligned labels (exact|broad|narrow|related|none), judged afresh —
 * one comparative pass that ranks candidates and supplies residual fit.
 */

import { Catalogue, DEFAULT_HIERARCHY, EXPO_ROOT } from "../catalogue.js";
import { chatJson, defaultModel } from "../llm.js";
import { parseClassifications, pickAllowedCode } from "./answers.js";
import {
  LADDER_LABELS,
  TERM_FIELDS_GIVEN,
  TERM_NOTE_GIVEN,
  classifyScopeNote,
  classifySystemPrompt,
  itemGiven,
} from "./classify-ladder.js";
import { catalogueSenses } from "./definition.js";
import { entailedProperties } from "./entailed-properties.js";
import type { AuditEntry, BaseTermCandidate, CandidateFit } from "./types.js";

/** Shared classify ladder (classify-ladder.ts), asked over the whole recall pool. */
function systemSelectClassify(withCountry: boolean): string {
  return classifySystemPrompt({
    answerKey: "fit",
    withCountry,
  });
}

function candidatePayload(candidate: BaseTermCandidate) {
  return {
    code: candidate.code,
    name: candidate.name,
  };
}

/** Parent and siblings for a term whose name contains "other". Absent otherwise. */
export function otherSiblingFields(
  cat: Catalogue,
  code: string,
  name: string
): { parent: string; siblings: string[] } | undefined {
  if (!/\bother\b/i.test(name) && !/not separately listed/i.test(name)) return undefined;
  const parentCode = cat.parent(code, DEFAULT_HIERARCHY);
  if (parentCode === null) return undefined;
  const parent = parentCode === EXPO_ROOT ? "Food" : cat.term(parentCode)?.name;
  if (parent == null || parent.trim() === "") return undefined;
  const siblings = cat
    .children(parentCode, DEFAULT_HIERARCHY)
    .filter((child) => child !== code && !cat.isDeprecated(child))
    .map((child) => cat.term(child)?.name)
    .filter((sibling): sibling is string => sibling != null && sibling.trim() !== "");
  return { parent, siblings };
}

function classifyCandidatePayload(candidate: BaseTermCandidate) {
  const cat = Catalogue.load();
  const other = otherSiblingFields(cat, candidate.code, candidate.name);
  const note = classifyScopeNote(cat, candidate.code);
  const properties = entailedProperties(cat, candidate.code);
  return {
    ...candidatePayload(candidate),
    ...(note !== undefined ? { note } : {}),
    ...(properties.length > 0 ? { properties } : {}),
    ...(other !== undefined ? other : {}),
  };
}

export interface AssessSelectClassifyResult {
  byCode: Map<string, CandidateFit>;
  audit: AuditEntry[];
}

export async function assessSelectClassify(
  food: string,
  pool: BaseTermCandidate[],
  options: {
    model?: string;
    country?: string | null;
  } = {}
): Promise<AssessSelectClassifyResult> {
  const audit: AuditEntry[] = [];

  if (pool.length === 0) {
    return { byCode: new Map(), audit };
  }

  const country = options.country ?? null;
  const payload = {
    item: food,
    ...(country !== null ? { country } : {}),
    terms: pool.map((c) => classifyCandidatePayload(c)),
  };

  const { content, model } = await chatJson({
    model: options.model?.trim() || defaultModel(),
    system: systemSelectClassify(country !== null),
    user: JSON.stringify(payload, null, 2),
  });

  const allowed = new Set(pool.map((c) => c.code));
  const byCode: Map<string, CandidateFit> =
    parseClassifications(content, allowed, "fit", LADDER_LABELS) ?? new Map();

  audit.push({
    step: "select_classify",
    detail: {
      model,
      food,
      candidateCount: pool.length,
      classifications: pool.map((c) => ({
        code: c.code,
        name: c.name,
        fit: byCode.get(c.code) ?? "none",
      })),
    },
  });

  return { byCode, audit };
}

export function systemProductKind(withCountry: boolean): string {
  return `You are an expert in food classification for dietary exposure assessment.

Your task is to choose which of \`terms\` names most closely what type of food \`item\` is, by its nature rather than by what it was obtained from.

Given:
${itemGiven(withCountry)}
- \`terms\`: catalogue terms, each a type of food that \`item\` is. None contains another. ${TERM_FIELDS_GIVEN} \`directSubcategories\`, if included, are the names of its direct subclasses. ${TERM_NOTE_GIVEN}

Reply with JSON only:
{"code":"<code>"}

${catalogueSenses(withCountry)}
`;
}

/** Names of a term's direct subclasses, without deprecated terms. */
export function directSubcategories(cat: Catalogue, code: string): string[] {
  return cat
    .children(code, DEFAULT_HIERARCHY)
    .filter((child) => !cat.isDeprecated(child))
    .map((child) => cat.term(child)?.name)
    .filter((name): name is string => name != null && name.trim() !== "");
}

/** One term as the final pick sees it: code, name, direct subclasses and note. */
export function productKindPayload(cat: Catalogue, candidate: BaseTermCandidate) {
  const subcategories = directSubcategories(cat, candidate.code);
  const note = classifyScopeNote(cat, candidate.code);
  return {
    ...candidatePayload(candidate),
    ...(subcategories.length > 0 ? { directSubcategories: subcategories } : {}),
    ...(note !== undefined ? { note } : {}),
  };
}

export interface PickProductKindResult {
  code: string | null;
  audit: AuditEntry[];
}

/** Among broad terms that each contain the food and none of which contains another, pick one. */
export async function pickProductKind(
  food: string,
  terms: BaseTermCandidate[],
  options: {
    model?: string;
    country?: string | null;
  } = {}
): Promise<PickProductKindResult> {
  const audit: AuditEntry[] = [];
  if (terms.length === 0) {
    return { code: null, audit };
  }
  if (terms.length === 1) {
    return { code: terms[0]!.code, audit };
  }

  const allowed = new Set(terms.map((c) => c.code));
  const cat = Catalogue.load();
  const country = options.country ?? null;
  const payload = {
    item: food,
    ...(country !== null ? { country } : {}),
    terms: terms.map((c) => productKindPayload(cat, c)),
  };

  const { content, model } = await chatJson({
    model: options.model?.trim() || defaultModel(),
    system: systemProductKind(country !== null),
    user: JSON.stringify(payload, null, 2),
  });

  const code = pickAllowedCode(content, allowed);

  audit.push({
    step: "select_product_kind",
    detail: {
      model,
      food,
      terms: terms.map((c) => ({ code: c.code, name: c.name })),
      pick: code,
    },
  });

  return { code, audit };
}

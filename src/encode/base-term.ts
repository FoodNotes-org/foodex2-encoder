/**
 * Base-term encoding, then residuals. A composite-dish pick whose name is not
 * the description is read as a dish; any other pick is read as a foodstuff.
 *
 *   search → identical wording? → residuals
 *   else → expo traversal on the description as given → selection → residuals
 *
 * Beside the search the description is split into phrases and each phrase is
 * asked, once, whether it states a process and which catalogue process that
 * is: the selection and the residuals use the answer.
 *
 * The finished code is checked against EFSA's business rules, and what they
 * find is recorded in the audit (code-check.ts).
 */

import { Catalogue } from "../catalogue.js";
import { resolveCountry } from "../country.js";
import { searchTerms } from "../search/lexical.js";
import { sameContentTokenSet } from "../search/content-match.js";
import { LlmError } from "../llm.js";
import { formatFoodEx2Code } from "./foodex2-code.js";
import { evaluateLexicalAccept } from "./lexical-accept.js";
import type { StatedProcess } from "./base-compare.js";
import type { DescriptionKind } from "./types.js";
import {
  namePhrasesProcesses,
  splitDescription,
  statedByPhrases,
  type PhraseProcesses,
} from "./phrases.js";
import { assignResiduals, isDishKind } from "./residuals.js";
import { codeCheckEntry } from "./code-check.js";
import { configuredLabelLookup, type LabelLookupService } from "../label/config.js";
import type { LabelLookup } from "../label/lookup.js";
import { isCompositeFood, scoreTraversalCandidates } from "./select.js";
import { collectTraversalCandidates } from "./traverse.js";
import type { AuditEntry, BaseTermRef, EncodeOk, EncodeResult } from "./types.js";

/**
 * Upper bound on a trimmed food description. Longer pastes ride along in
 * every model call and multiply cost; eval cases top out well under this.
 */
export const MAX_ENCODE_INPUT_CHARS = 300;

/**
 * A composite food whose term name is not the description is a named dish:
 * the name stands for ingredients the term does not already state. Any other
 * pick is read as a foodstuff, so a stated process can be recorded on it.
 */
export function descriptionKindForPick(code: string, description: string): DescriptionKind {
  const cat = Catalogue.load();
  const term = cat.term(code);
  if (isCompositeFood(cat, code) && !sameContentTokenSet(description, term?.name ?? "")) return "dish";
  return "foodstuff";
}

function rejectFromError(err: unknown, audit: AuditEntry[]): EncodeResult {
  const raw = err instanceof Error ? err.message : String(err);
  const reason = err instanceof LlmError ? err.kind : "traversal_error";
  const message = raw.startsWith("Model/provider error:")
    ? raw
    : `Model/provider error: ${raw}`;
  audit.push({ step: "llm_error", detail: { reason, message: raw } });
  return { status: "rejected", reason, message, audit };
}

export interface EncodeBaseTermOptions {
  lexicalLimit?: number;
  /** Top-K embedding hits used only as traversal walk seeds (default 5). */
  embeddingSeedLimit?: number;
  /** Skip LLM traversal (lexical-only). */
  lexicalOnly?: boolean;
  /** Skip residual facet / free-text assignment (base term only). */
  baseOnly?: boolean;
  model?: string;
  /** ISO 3166-1 alpha-2 code of the country the description comes from. */
  country: string;
  /** Dishes too are read as phrases, with their name's defining contents added. Under test. */
  oneRoute?: boolean;
  /**
   * Label lookup for branded foods. Undefined uses the process-wide one
   * (`configureLabelLookup`); null turns it off.
   */
  labelLookup?: LabelLookupService | null;
  /** The caller's switch: false skips the label lookup for this call. Default true. */
  lookUpLabel?: boolean;
}

/** The description read as phrases: the split, and the processes its phrases state. */
interface Split {
  result: Promise<{ model: string; phrases: string[] }>;
  /** Named once, when the split returns. The base term and the facets both use the answer. */
  processes: Promise<PhraseProcesses[]>;
}

/** Started beside the catalogue search. A failure surfaces where a result is awaited. */
function readAsPhrases(input: string, country: string, model?: string): Split {
  const result = splitDescription(input, country, model);
  const processes = result.then(({ phrases }) => namePhrasesProcesses(input, phrases, country, model));
  result.catch(() => {});
  processes.catch(() => {});
  return { result, processes };
}

/** The processes a description states, as the choice of base term is given them. */
interface Stated {
  processes: StatedProcess[];
  detail: Record<string, unknown>;
}

/** The processes the phrases state, each once, and what each phrase answered. */
async function nameStated(split: Split): Promise<Stated> {
  const byPhrase = await split.processes;
  const processes = statedByPhrases(byPhrase);
  const cat = Catalogue.load();
  return {
    processes,
    detail: {
      processes: processes.map(({ code }) => code),
      phrases: byPhrase.map((item) => ({
        phrase: item.phrase,
        statesProcess: item.statesProcess,
        processes: item.processes.map(({ code }) => code),
        // A stated process placed under a heading is recorded by no process.
        ...(item.heading !== undefined
          ? { heading: { code: item.heading, name: cat.term(item.heading)?.name ?? item.heading } }
          : {}),
      })),
    },
  };
}

/**
 * Attribute slots from the split description; null for a dish, whose facets
 * are not placed from phrases.
 * Every phrase is recalled; implied facets and the adds gate select for precision.
 */
async function leftoverSlots(
  base: Omit<EncodeOk, "facets" | "freeText" | "code">,
  split: Split,
  oneRoute: boolean
): Promise<string[] | null> {
  if (!oneRoute && isDishKind(base.descriptionKind ?? null)) return null;
  const { model: splitModel, phrases } = await split.result;
  base.audit.push({
    step: "phrases",
    detail: { splitModel, phrases: phrases.map((phrase) => ({ phrase, left: true })) },
  });
  return [...phrases];
}

/** A finished result, with what EFSA's checks find in its code recorded in the audit. */
function checked<T extends { code: string; audit: AuditEntry[] }>(result: T): T {
  result.audit.push(codeCheckEntry(Catalogue.load(), result.code));
  return result;
}

/** The facets from the phrases of `split`; a null `split` gives the base term alone. */
async function withFacets(
  input: string,
  base: Omit<EncodeOk, "facets" | "freeText" | "code">,
  options: EncodeBaseTermOptions,
  country: string | null,
  split: Split | null,
  label: Promise<LabelLookup> | null,
  minorFoods?: string[]
): Promise<EncodeResult> {
  if (split === null) {
    return checked({
      ...base,
      facets: [],
      freeText: null,
      code: formatFoodEx2Code(base.baseTerm.code, []),
    });
  }

  try {
    const slots = await leftoverSlots(base, split, options.oneRoute === true);
    const phraseProcesses = slots !== null ? await split.processes : null;
    const assigned = await assignResiduals(input, base.baseTerm, {
      model: options.model,
      fit: base.fit ?? null,
      food: base.food ?? input,
      descriptionKind: base.descriptionKind ?? null,
      country,
      ...(minorFoods !== undefined && minorFoods.length > 0 ? { minorFoods } : {}),
      ...(slots !== null ? { attributeSlots: slots } : {}),
      ...(options.oneRoute === true ? { oneRoute: true } : {}),
      ...(phraseProcesses !== null ? { phraseProcesses } : {}),
      ...(label !== null ? { label } : {}),
    });
    base.audit.push(...assigned.audit);
    if (assigned.status === "rejected") {
      return {
        status: "rejected",
        reason: assigned.reason,
        message: assigned.message,
        audit: base.audit,
      };
    }
    return checked({
      ...base,
      facets: assigned.facets,
      freeText: assigned.freeText,
      code: assigned.code,
    });
  } catch (err: unknown) {
    if (err instanceof LlmError) {
      return rejectFromError(err, base.audit);
    }
    const message = err instanceof Error ? err.message : String(err);
    base.audit.push({ step: "residuals_error", detail: { message } });
    return checked({
      ...base,
      facets: [],
      freeText: null,
      code: formatFoodEx2Code(base.baseTerm.code, []),
    });
  }
}

function okBase(
  baseTerm: BaseTermRef,
  method: EncodeOk["method"],
  audit: AuditEntry[],
  extra: Partial<EncodeOk> = {}
): Omit<EncodeOk, "facets" | "freeText" | "code"> {
  return {
    status: "ok",
    baseTerm,
    method,
    audit,
    ...extra,
  };
}

export async function encodeBaseTerm(
  rawInput: string,
  options: EncodeBaseTermOptions
): Promise<EncodeResult> {
  const input = rawInput.trim();
  const audit: AuditEntry[] = [];
  const lexicalLimit = options.lexicalLimit ?? 10;

  const given = options.country?.trim() ?? "";
  const resolved = resolveCountry(given);
  if (!resolved.ok) {
    audit.push({ step: "input", detail: { input, country: options.country ?? given } });
    return { status: "rejected", reason: "invalid_country", message: resolved.message, audit };
  }
  const country = resolved.name;
  audit.push({ step: "input", detail: { input, country: resolved.code } });

  if (input.length === 0) {
    return {
      status: "rejected",
      reason: "empty_input",
      message: "Input is empty",
      audit,
    };
  }

  if (input.length > MAX_ENCODE_INPUT_CHARS) {
    return {
      status: "rejected",
      reason: "input_too_long",
      message: `Food descriptions must be at most ${MAX_ENCODE_INPUT_CHARS} characters (got ${input.length}).`,
      audit,
    };
  }

  const lookup = options.labelLookup !== undefined ? options.labelLookup : configuredLabelLookup();
  const label =
    lookup !== null && options.lookUpLabel !== false && !options.baseOnly
      ? lookup({ description: input, country: resolved.code })
      : null;
  label?.catch(() => {});

  const hits = searchTerms(input, { limit: lexicalLimit, baseOnly: true, underFood: true });

  audit.push({
    step: "lexical_search",
    detail: {
      hits: hits.map((h) => ({ code: h.code, name: h.name, score: h.score })),
    },
  });

  const pick = evaluateLexicalAccept(input, hits);

  audit.push({
    step: "identical_wording",
    detail: pick ? { code: pick.hit.code, name: pick.hit.name } : { matched: false },
  });

  if (pick) {
    const term = Catalogue.load().term(pick.hit.code);
    const base = okBase(
      { code: pick.hit.code, name: term?.name ?? pick.hit.name },
      "lexical",
      audit
    );
    // The wording settled the base term: the phrases serve the facets only.
    const split = options.baseOnly ? null : readAsPhrases(input, country, options.model);
    return withFacets(input, base, options, country, split, label);
  }

  if (options.lexicalOnly) {
    return {
      status: "rejected",
      reason: "no_identical_wording",
      message: "No catalogue term has identical wording to the input",
      audit,
    };
  }

  // The phrases serve the choice of base term and the facets.
  const split = readAsPhrases(input, country, options.model);

  try {
    // Read while the walk runs. A failure surfaces when it is awaited below.
    const naming = nameStated(split);
    naming.catch(() => {});
    const collected = await collectTraversalCandidates(input, {
      model: options.model,
      country,
      ...(options.embeddingSeedLimit !== undefined
        ? { embeddingSeedLimit: options.embeddingSeedLimit }
        : {}),
    });
    audit.push(...collected.audit);
    const stated = await naming;
    audit.push({ step: "stated_facets", detail: stated.detail });
    const candidates = collected.candidates;
    if (candidates.length === 0) {
      return {
        status: "rejected",
        reason: "no_candidates",
        message: "Catalogue walk yielded no term candidates",
        audit,
      };
    }

    const selection = await scoreTraversalCandidates(input, candidates, {
      model: options.model,
      country,
      statedProcesses: stated.processes,
    });
    audit.push(...selection.audit);
    const { pick, pickKind } = selection;

    if (pick === null) {
      return {
        status: "rejected",
        reason: "no_selectable_candidate",
        message: "No usable term candidates found in the catalogue walk pool",
        audit,
      };
    }

    const base = okBase(pick, "traversal", audit, {
      ...(pickKind !== null ? { fit: pickKind } : {}),
      food: input,
      descriptionKind: selection.sameNature ? "mix" : descriptionKindForPick(pick.code, input),
      candidates,
      scored: selection.scored,
      walks: collected.walks,
      steps: collected.steps,
    });
    return withFacets(input, base, options, country, options.baseOnly ? null : split, label, selection.minorFoods);
  } catch (err: unknown) {
    return rejectFromError(err, audit);
  }
}

/**
 * EFSA's checks on a finished code (rules/base-term.yaml, BT-14; guidance
 * 2015, 5.14). The code is checked against EFSA's business rules, and what
 * they find is recorded in the audit. The code itself is left as it is.
 *
 * The check that bears on the base term is BR19: a raw commodity with a
 * process that makes a new food of it (guidance Table 26: drying, canning,
 * smoking and others) probably missed the term for that new food.
 */

import type { Catalogue } from "../catalogue.js";
import { catalogueLookup } from "../rules/catalogue-lookup.js";
import { checkCode } from "../rules/check.js";
import type { Finding } from "../rules/types.js";
import type { AuditEntry } from "./types.js";

/** What EFSA's business rules find in a finished code; empty when they find nothing. */
export function checkFinishedCode(cat: Catalogue, code: string): Finding[] {
  return checkCode(code, catalogueLookup(cat)).findings;
}

const STEP = "code_check";

/** A finding as the audit records it. */
export type RecordedFinding = Pick<Finding, "severity" | "rule" | "by" | "message" | "terms">;

/** The audit entry for the check: each finding with its rule, its wording and the terms it is about. */
export function codeCheckEntry(cat: Catalogue, code: string): AuditEntry {
  const findings: RecordedFinding[] = checkFinishedCode(cat, code).map(
    ({ severity, rule, by, message, terms }) => ({ severity, rule, by, message, terms })
  );
  return { step: STEP, detail: { code, findings } };
}

/** The findings an encode recorded for its code; empty when it recorded none or gave no code. */
export function recordedFindings(audit: readonly AuditEntry[]): RecordedFinding[] {
  const entry = audit.findLast((e) => e.step === STEP);
  return entry === undefined ? [] : (entry.detail.findings as RecordedFinding[]);
}

/**
 * Eval helpers for `scripts/reference-eval.ts`: encode a reference-set food
 * and compare the full code, base term and every facet, with the set's code.
 * Beside that, what EFSA's business rules find in the encoder's code.
 */

import { Catalogue } from "../catalogue.js";
import { encodeBaseTerm } from "../encode/base-term.js";
import { checkFinishedCode, recordedFindings, type RecordedFinding } from "../encode/code-check.js";
import type { EncodeResult } from "../encode/types.js";
import { formatFreeText } from "../encode/free-text.js";
import { isProviderInfraReason, withUsageScope, type LlmUsage } from "../llm.js";
import type { ReferenceFood } from "./reference-set.js";

export interface ParsedCode {
  base: string;
  /** Facet keys `Fxx.CODE`; a code's facets have no order. */
  facets: Set<string>;
}

export function parseFullCode(code: string): ParsedCode {
  const [base = "", facets = ""] = code.trim().toUpperCase().split("#", 2);
  return { base, facets: new Set(facets === "" ? [] : facets.split("$")) };
}

export interface CodeComparison {
  base: boolean;
  full: boolean;
  /** Expected facets the prediction lacks. */
  missing: string[];
  /** Predicted facets the expected code lacks. */
  extra: string[];
}

export function compareCodes(predicted: string, expected: string): CodeComparison {
  const p = parseFullCode(predicted);
  const e = parseFullCode(expected);
  const missing = [...e.facets].filter((f) => !p.facets.has(f)).sort();
  const extra = [...p.facets].filter((f) => !e.facets.has(f)).sort();
  const base = p.base === e.base;
  return { base, full: base && missing.length === 0 && extra.length === 0, missing, extra };
}

/** What EFSA's business rules find in the encoder's code. */
export interface CodeFinding extends RecordedFinding {
  /** The same rule finds something in the set's code too. */
  inExpected: boolean;
}

/** The findings an encode recorded, each marked when the same rule also finds the set's code. */
export function findingsAgainstExpected(
  recorded: readonly RecordedFinding[],
  expectedRules: ReadonlySet<string>
): CodeFinding[] {
  return recorded.map((finding) => ({ ...finding, inExpected: expectedRules.has(finding.rule) }));
}

/**
 * The report's lines on EFSA's business rules: each code with a finding the
 * set's code does not have, then a count of the findings both codes have.
 */
export function findingReport(
  cases: ReadonlyArray<{ id: string; description: string; code: string | null; findings: readonly CodeFinding[] }>,
  termName: (code: string) => string
): string[] {
  const own = cases
    .map((c) => ({ ...c, findings: c.findings.filter((finding) => !finding.inExpected) }))
    .filter((c) => c.findings.length > 0);
  const lines = [
    own.length === 0
      ? "EFSA's business rules: no finding in the encoder's codes that the set's code does not have."
      : `EFSA's business rules: ${own.length} of the encoder's codes with a finding the set's code does not have.`,
  ];
  for (const c of own) {
    lines.push(`RULE     ${c.id}  ${c.description}`);
    lines.push(`         ${c.code ?? ""}`);
    for (const finding of c.findings) {
      lines.push(
        `         ${finding.severity} ${finding.rule} (${finding.terms.map(termName).join(", ")}): ${finding.message}`
      );
    }
  }
  const shared = new Map<string, number>();
  for (const c of cases) {
    for (const finding of c.findings) {
      if (finding.inExpected) shared.set(finding.rule, (shared.get(finding.rule) ?? 0) + 1);
    }
  }
  if (shared.size > 0) {
    lines.push(
      `Findings the set's code has too: ${[...shared]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([rule, n]) => `${rule} ${n}`)
        .join(", ")}.`
    );
  }
  return lines;
}

export interface ReferenceCaseResult {
  food: ReferenceFood;
  status: string;
  code: string | null;
  baseName: string | null;
  freeText: string | null;
  /** Against the set's code; null when the encoder gave no code. */
  vsCode: CodeComparison | null;
  /** What EFSA's business rules find in the encoder's code, as the encode recorded it. */
  findings: CodeFinding[];
  /** Against the source's own code, when it published one and the encoder gave a code. */
  vsPublished: CodeComparison | null;
  infra: boolean;
  reason?: string;
  elapsedMs: number;
  usage: LlmUsage;
  /** The encoder's full result, audit included. */
  result: EncodeResult;
}

export async function evaluateReferenceFood(
  food: ReferenceFood,
  options: { oneRoute?: boolean } = {}
): Promise<ReferenceCaseResult> {
  const started = performance.now();
  const { result, usage } = await withUsageScope(() =>
    encodeBaseTerm(food.description, {
      country: food.country,
      ...(options.oneRoute === true ? { oneRoute: true } : {}),
    })
  );
  const elapsedMs = Math.round(performance.now() - started);
  const ok = result.status === "ok";
  const code = ok ? (result.code ?? null) : null;
  const reason = !ok && "reason" in result ? result.reason : undefined;
  return {
    food,
    status: result.status,
    code,
    baseName: ok ? (result.baseTerm?.name ?? null) : null,
    freeText: ok ? formatFreeText(result.freeText ?? null) : null,
    vsCode: code === null ? null : compareCodes(code, food.code),
    findings:
      code === null
        ? []
        : findingsAgainstExpected(
            recordedFindings(result.audit),
            new Set(checkFinishedCode(Catalogue.load(), food.code).map((finding) => finding.rule))
          ),
    vsPublished: code === null || food.publishedCode === null ? null : compareCodes(code, food.publishedCode),
    infra: reason !== undefined && isProviderInfraReason(reason),
    ...(reason !== undefined ? { reason } : {}),
    elapsedMs,
    usage,
    result,
  };
}

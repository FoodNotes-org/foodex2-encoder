import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Catalogue } from "../src/catalogue.js";
import { encodeBaseTerm } from "../src/encode/base-term.js";
import { checkFinishedCode, codeCheckEntry } from "../src/encode/code-check.js";

const APRICOTS = "A01GF"; // raw commodity
const DRIED_APRICOTS = "A01MD"; // derivative, Drying built in
const DRYING = "F28.A07KG";
const FREEZING = "F28.A07KQ";

describe("the check on a finished code (BT-14)", () => {
  const cat = Catalogue.load();
  const rules = (code: string) => checkFinishedCode(cat, code).map((finding) => finding.rule);

  it("flags a raw fruit with Drying as a facet: drying makes a new food of it", () => {
    assert.deepEqual(rules(`${APRICOTS}#${DRYING}`), ["BR19"]);
  });

  it("does not flag the term for the dried fruit", () => {
    assert.deepEqual(rules(DRIED_APRICOTS), []);
  });

  it("does not flag a raw fruit with Freezing, a process that is only a detail", () => {
    assert.deepEqual(rules(`${APRICOTS}#${FREEZING}`), []);
  });

  it("records each finding in one audit entry: rule, severity, source, wording and terms", () => {
    const entry = codeCheckEntry(cat, `${APRICOTS}#${DRYING}`);
    assert.equal(entry.step, "code_check");
    assert.equal(entry.detail.code, `${APRICOTS}#${DRYING}`);
    const findings = entry.detail.findings as Array<Record<string, unknown>>;
    assert.equal(findings.length, 1);
    assert.deepEqual(
      { rule: findings[0]!.rule, severity: findings[0]!.severity, by: findings[0]!.by, terms: findings[0]!.terms },
      { rule: "BR19", severity: "error", by: "EFSA business rule", terms: [APRICOTS, "A07KG"] }
    );
    assert.match(String(findings[0]!.message), /cannot be applied to raw commodity base terms/);
  });

  it("records an empty list when nothing is found", () => {
    assert.deepEqual(codeCheckEntry(cat, DRIED_APRICOTS).detail.findings, []);
  });

  it("an encode ends with the check of its code", async () => {
    // Identical wording and base only: no model call.
    const result = await encodeBaseTerm("Dried apricots", { lexicalOnly: true, baseOnly: true, country: "NL" });
    assert.equal(result.status, "ok");
    const last = result.audit.at(-1);
    assert.deepEqual(last, { step: "code_check", detail: { code: DRIED_APRICOTS, findings: [] } });
  });
});

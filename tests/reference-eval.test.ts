/**
 * Full-code comparison for the reference-set eval.
 * Run: npm test
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Catalogue } from "../src/catalogue.js";
import { checkFinishedCode, codeCheckEntry, recordedFindings } from "../src/encode/code-check.js";
import { compareCodes, findingReport, findingsAgainstExpected, parseFullCode } from "../src/eval/reference.js";

describe("parseFullCode", () => {
  it("splits the base term from its facets", () => {
    const { base, facets } = parseFullCode("A024G#F04.A01RG$F28.A07GS");
    assert.equal(base, "A024G");
    assert.deepEqual([...facets].sort(), ["F04.A01RG", "F28.A07GS"]);
  });

  it("reads a bare base term as having no facets", () => {
    assert.equal(parseFullCode("A02DD").facets.size, 0);
  });
});

describe("compareCodes", () => {
  it("ignores facet order", () => {
    const c = compareCodes("A024G#F28.A07GS$F04.A01RG", "A024G#F04.A01RG$F28.A07GS");
    assert.deepEqual(c, { base: true, full: true, missing: [], extra: [] });
  });

  it("lists missing and extra facets when the base matches", () => {
    const c = compareCodes("A008C#F28.A07HS", "A008C#F10.A06HR");
    assert.deepEqual(c, { base: true, full: false, missing: ["F10.A06HR"], extra: ["F28.A07HS"] });
  });

  it("fails both on a different base term", () => {
    const c = compareCodes("A024F#F28.A07GS", "A024G#F28.A07GS");
    assert.equal(c.base, false);
    assert.equal(c.full, false);
  });
});

describe("EFSA's business rules in the report", () => {
  const cat = Catalogue.load();
  const name = (code: string) => cat.term(code)?.name ?? code;
  // What an encode records for its code, against the rules that find the set's code.
  const findings = (code: string, expected: string) =>
    findingsAgainstExpected(
      recordedFindings([codeCheckEntry(cat, code)]),
      new Set(checkFinishedCode(cat, expected).map((finding) => finding.rule))
    );
  const row = (id: string, description: string, code: string, expected: string) => ({
    id,
    description,
    code,
    findings: findings(code, expected),
  });

  // Red algae with Drying, where the set has Gelling agent with Drying.
  const seaweed = row("nevo-online-2025/1898", "Zeewier agar agar gedroogd", "A00VE#F28.A07KG", "A047Y#F28.A07KG");
  // Courgette with Maize oil as a minor ingredient: the set's code gets EFSA's reminder too.
  const courgette = row("cofid-2021/13-232", "Courgette, fried in corn oil", "A00JR#F04.A036Y$F28.A07GR", "A00JR#F04.A036Y$F28.A07GR");
  const clean = row("x/1", "Dried apricots", "A01MD", "A01MD");

  it("marks a finding the set's code has too", () => {
    assert.deepEqual(seaweed.findings.map((f) => [f.rule, f.inExpected]), [["BR19", false]]);
    assert.deepEqual(courgette.findings.map((f) => [f.rule, f.inExpected]), [["BR12", true]]);
    assert.deepEqual(clean.findings, []);
  });

  it("lists a code with a finding the set's code does not have: rule, terms by name, EFSA's wording", () => {
    const lines = findingReport([seaweed, courgette, clean], name);
    assert.equal(lines[0], "EFSA's business rules: 1 of the encoder's codes with a finding the set's code does not have.");
    assert.equal(lines[1], "RULE     nevo-online-2025/1898  Zeewier agar agar gedroogd");
    assert.equal(lines[2], "         A00VE#F28.A07KG");
    assert.match(lines[3]!, /^ {9}error BR19 \(Red algae, Drying \(dehydration\)\): Processes that create a new derivative nature/);
  });

  it("counts the findings the set's code has too, without listing the codes", () => {
    const lines = findingReport([seaweed, courgette, clean], name);
    assert.equal(lines.at(-1), "Findings the set's code has too: BR12 1.");
    assert.equal(lines.length, 5);
  });

  it("says so when there is nothing to list", () => {
    assert.deepEqual(findingReport([clean], name), [
      "EFSA's business rules: no finding in the encoder's codes that the set's code does not have.",
    ]);
  });

  it("reads no findings from an encode that recorded none", () => {
    assert.deepEqual(recordedFindings([{ step: "input", detail: {} }]), []);
  });
});

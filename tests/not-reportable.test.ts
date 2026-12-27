/**
 * BT-05: a term EFSA withdrew from reporting in the exposure hierarchy is
 * never the base term. Two ways lead to a base term, identical wording and
 * the walk; both leave such terms out. No model calls.
 * Run: npm test
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Catalogue, DEFAULT_HIERARCHY, isBaseCandidate, isInExposureTree } from "../src/catalogue.js";
import { encodeBaseTerm } from "../src/encode/base-term.js";
import { evaluateLexicalAccept } from "../src/encode/lexical-accept.js";
import { reportableCandidates } from "../src/encode/traverse.js";
import { searchTerms } from "../src/search/lexical.js";
import type { BaseTermCandidate } from "../src/encode/types.js";

// The three terms EFSA names (maintenance 2015, 3.4, Table 7), and the terms to code them with.
const POTATO_BOILED = "A011P";
const POTATO_BAKED = "A011R";
const RICE_PARBOILED = "A003E";
const POTATOES = "A00ZT";
const RICE_GRAIN = "A001D";

describe("a term withdrawn from reporting is never the base (BT-05)", () => {
  const cat = Catalogue.load();
  const term = (code: string) => cat.term(code)!;
  const withdrawn = Object.entries(cat.data.terms)
    .filter(([code, t]) => isInExposureTree(t) && !cat.isReportable(code, DEFAULT_HIERARCHY))
    .map(([code]) => code);

  it("the catalogue marks the three terms EFSA names as not reportable, and the terms to use as reportable", () => {
    for (const code of [POTATO_BOILED, POTATO_BAKED, RICE_PARBOILED]) {
      assert.equal(cat.isReportable(code, DEFAULT_HIERARCHY), false, code);
      assert.ok(withdrawn.includes(code), code);
    }
    for (const code of [POTATOES, RICE_GRAIN]) assert.equal(cat.isReportable(code, DEFAULT_HIERARCHY), true, code);
  });

  it("identical wording: the search for a base term returns no withdrawn term", () => {
    for (const code of withdrawn) {
      assert.equal(isBaseCandidate(term(code)), false, code);
      const hits = searchTerms(term(code).name ?? "", { limit: 10, baseOnly: true, underFood: true });
      assert.ok(!hits.some((hit) => hit.code === code), `${code} ${term(code).name}`);
    }
  });

  it("identical wording: a description worded as Potato boiled does not get that term", async () => {
    const input = term(POTATO_BOILED).name!;
    const hits = searchTerms(input, { limit: 10, baseOnly: true, underFood: true });
    assert.notEqual(evaluateLexicalAccept(input, hits)?.hit.code, POTATO_BOILED);
    // Identical wording only: no model call.
    const result = await encodeBaseTerm(input, { lexicalOnly: true, baseOnly: true, country: "GB" });
    if (result.status === "ok") assert.notEqual(result.baseTerm.code, POTATO_BOILED);
  });

  it("the walk: a collected withdrawn term is left out and reported, the others stay in order", () => {
    const collected: BaseTermCandidate[] = [
      { code: POTATO_BOILED, name: "Potato boiled", match: "exact" },
      { code: POTATOES, name: "Potatoes", match: "broad" },
      { code: RICE_PARBOILED, name: "Rice grain, parboiled", match: "exact" },
      { code: RICE_GRAIN, name: "Rice grain", match: "broad" },
    ];
    const { candidates, notReportable } = reportableCandidates(cat, collected);
    assert.deepEqual(candidates.map((c) => c.code), [POTATOES, RICE_GRAIN]);
    assert.deepEqual(notReportable, [POTATO_BOILED, RICE_PARBOILED]);
  });

  it("the walk: no withdrawn term of the exposure hierarchy passes", () => {
    const collected = withdrawn.map((code): BaseTermCandidate => ({ code, name: term(code).name ?? code, match: "exact" }));
    const { candidates, notReportable } = reportableCandidates(cat, collected);
    assert.deepEqual(candidates, []);
    assert.equal(notReportable.length, withdrawn.length);
    assert.ok(withdrawn.length > 0);
  });
});

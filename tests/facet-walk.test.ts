/**
 * Facet-walk helpers (no LLM).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Catalogue } from "../src/catalogue.js";
import {
  FACET_WALK_SKIP_HEADERS,
  hierarchyDescriptorsHeldBack,
  leafTerms,
  nearestFacetSeeds,
  systemIngredientPick,
  systemLeaf,
  systemOriginPick,
  systemSourceCommodityPick,
  walkableDimensions,
} from "../src/encode/facet-walk.js";
import { facetDimensions, impliedLabels, stripAttributePhrases } from "../src/encode/residuals.js";

const cat = Catalogue.load();

describe("hierarchyDescriptorsHeldBack", () => {
  it("drops a hierarchy descriptor when a specific one is in the same choice", () => {
    assert.equal(cat.term("A008G")?.detailLevel, "H");
    assert.equal(cat.term("A009J")?.detailLevel, "C");
    const held = hierarchyDescriptorsHeldBack(cat, [{ code: "A008G" }, { code: "A009J" }]);
    assert.deepEqual(
      held.map((candidate) => candidate.code),
      ["A008G"]
    );
  });

  it("keeps a hierarchy descriptor when nothing else was found", () => {
    assert.deepEqual(hierarchyDescriptorsHeldBack(cat, [{ code: "A008G" }]), []);
  });

  it("leaves a choice of non-hierarchy descriptors unchanged", () => {
    assert.notEqual(cat.term("A00KP")?.detailLevel, "H");
    assert.notEqual(cat.term("A036V")?.detailLevel, "H");
    assert.deepEqual(
      hierarchyDescriptorsHeldBack(cat, [{ code: "A00KP" }, { code: "A036V" }]),
      []
    );
  });
});

describe("FACET_WALK_SKIP_HEADERS", () => {
  it("excludes numeric, fortification-agent and generic-term headers", () => {
    assert.ok(FACET_WALK_SKIP_HEADERS.has("F07"));
    assert.ok(FACET_WALK_SKIP_HEADERS.has("F09"));
    assert.ok(FACET_WALK_SKIP_HEADERS.has("F11"));
    assert.ok(FACET_WALK_SKIP_HEADERS.has("F26"));
    assert.equal(FACET_WALK_SKIP_HEADERS.has("F28"), false);
    assert.equal(FACET_WALK_SKIP_HEADERS.has("F10"), false);
  });
});

describe("systemOriginPick", () => {
  it("keeps a term only when the chosen class does not already denote it", () => {
    const prompt = systemOriginPick("source", true, false);
    assert.match(prompt, /that `baseTerm` does not already denote/);
    assert.match(prompt, /with its `name` and its `scope`/);
    assert.match(prompt, /including under another name/);
    assert.match(prompt, /\{"code":"<code>"\|null,"match":"exact\|broad"\|null\}/);
    assert.match(prompt, /- broad: `lookingFor` names a specific kind within this term that the term does not name\./);
  });

  it("asks the same of every term when the list allows several", () => {
    const prompt = systemOriginPick("source", false, true);
    assert.match(prompt, /which terms, if any, does `lookingFor` name as the plant or animal/);
    assert.match(prompt, /remainder counts only when `lookingFor` names a kind the listed siblings do not cover/);
    assert.match(prompt, /\{"terms":\[\{"code":"<code>","match":"exact\|broad"\}, \.\.\.\]\}/);
    assert.doesNotMatch(prompt, /fresh denotes the raw commodity/);
  });

  it("gives the ingredient role its own pick, with the class's implied descriptors", () => {
    const prompt = systemOriginPick("ingredient", false, false);
    assert.equal(prompt, systemIngredientPick(false));
    assert.match(prompt, /Pick each term that what `lookingFor` names falls under\./);
    assert.match(prompt, /Leave out a term when every food in `baseTerm` has it\./);
    assert.match(prompt, /`implied`, the descriptors every food in the class has/);
    assert.match(prompt, /\{"terms":\[\{"code":"<code>","match":"exact\|broad"\}, \.\.\.\]\}/);
    assert.doesNotMatch(prompt, /`country`/);
    assert.match(systemIngredientPick(true), /`country`/);
  });

  it("names the base term's implied descriptors by facet and term", () => {
    const labels = impliedLabels(cat, "A00AV");
    assert.ok(labels.length > 0);
    for (const label of labels) assert.match(label, /^[^:]+: \S/);
    assert.ok(labels.some((label) => /Cakes/.test(label)));
  });
});

describe("systemSourceCommodityPick", () => {
  it("asks for the raw commodity, and treats fresh as that commodity", () => {
    const prompt = systemSourceCommodityPick(true, true);
    assert.match(prompt, /raw commodities `food` is made from/);
    assert.match(prompt, /fresh denotes the raw commodity, not a further detail/);
    assert.match(prompt, /remainder counts only when `lookingFor` states a kind the listed siblings do not cover/);
    assert.match(prompt, /European Union|food nomenclature/);
    assert.match(prompt, /\{"terms":\[\{"code":"<code>","match":"exact\|broad"\}, \.\.\.\]\}/);
    assert.doesNotMatch(prompt, /narrowest remainder/);
  });
});

describe("nearestFacetSeeds", () => {
  it("keeps the nearest five process terms and skips other facets", () => {
    const hits = [
      { code: "A01QE", similarity: 0.9 },
      { code: "A07JR", similarity: 0.8 },
      { code: "A067G", similarity: 0.79 },
      { code: "A07JQ", similarity: 0.7 },
      { code: "A0C0N", similarity: 0.65 },
      { code: "A07JV", similarity: 0.6 },
      { code: "A0CER", similarity: 0.55 },
      { code: "A07JS", similarity: 0.5 },
    ];
    const seeds = nearestFacetSeeds(cat, "F28", hits, undefined, 5);
    assert.deepEqual(
      seeds.map((seed) => seed.code),
      ["A07JR", "A07JQ", "A0C0N", "A07JV", "A0CER"]
    );
    assert.ok(seeds.every((seed) => seed.header === "F28"));
  });

  it("skips a process term the walk would not record", () => {
    const hits = [
      { code: "A07JR", similarity: 0.8 },
      { code: "A07JQ", similarity: 0.7 },
    ];
    const seeds = nearestFacetSeeds(cat, "F28", hits, (_header, code) => code !== "A07JR", 5);
    assert.deepEqual(
      seeds.map((seed) => seed.code),
      ["A07JQ"]
    );
  });
});

describe("walkableDimensions", () => {
  it("drops Fat-content, Alcohol-content, and Generic-term", () => {
    const dims = facetDimensions(cat);
    const walkable = walkableDimensions(dims);
    assert.ok(dims.some((d) => d.header === "F07"));
    assert.ok(dims.some((d) => d.header === "F11"));
    assert.equal(
      walkable.some((d) => FACET_WALK_SKIP_HEADERS.has(d.header)),
      false
    );
    assert.ok(walkable.some((d) => d.header === "F28"));
    assert.ok(walkable.some((d) => d.header === "F10"));
  });
});

describe("systemLeaf and leafTerms", () => {
  it("frames food, phrase and <attribute>: <value> labels, and asks for codes only", () => {
    const withCountry = systemLeaf(true);
    assert.match(withCountry, /- `food`: the food being described\.\n- `country`: the country whose food nomenclature `food` and `phrase` use\./);
    assert.match(withCountry, /`label` \(`<attribute>: <value>`\)/);
    assert.match(withCountry, /same attribute and the same value of it/);
    assert.match(withCountry, /\{"code":"<code>"\|null\}/);
    assert.doesNotMatch(withCountry, /meaning"/);

    assert.doesNotMatch(systemLeaf(false), /food nomenclature/);
  });

  it("asks for several codes on a repeatable facet", () => {
    const many = systemLeaf(false, true);
    assert.match(many, /for each thing `phrase` says about `food`, decide which term, if any, means it/);
    assert.match(many, /\{"codes":\["<code>",\.\.\.\]\}/);
  });

  it("prefixes each term name with its facet label", () => {
    assert.deepEqual(
      leafTerms([
        { code: "A07NC", name: "Vegetables inside cooked", list: "Extent-of-cooking", note: "When a vegetable is thoroughly cooked" },
        { code: "A0F2Q", name: "Green", list: "Qualitative-info" },
      ]),
      [
        {
          code: "A07NC",
          label: "Extent-of-cooking: Vegetables inside cooked",
          note: "When a vegetable is thoroughly cooked",
        },
        { code: "A0F2Q", label: "Qualitative-info: Green" },
      ]
    );
  });

  it("strips longest attribute phrases first to isolate the food head", () => {
    assert.equal(stripAttributePhrases("Spruitjes diepvries gekookt", ["diepvries", "gekookt"]), "Spruitjes");
    assert.equal(stripAttributePhrases("Asperge groene gekookt", ["groene", "gekookt"]), "Asperge");
    assert.equal(stripAttributePhrases("Potatoes, fried in oil", ["fried", "fried in oil"]), "Potatoes");
    assert.equal(stripAttributePhrases("Beef steak, well done", ["well done"]), "Beef steak");
  });
});

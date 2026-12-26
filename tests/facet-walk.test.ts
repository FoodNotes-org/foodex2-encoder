/**
 * Facet-walk helpers (no LLM).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Catalogue } from "../src/catalogue.js";
import {
  FACET_WALK_SKIP_HEADERS,
  groupDescriptors,
  hierarchyDescriptorsHeldBack,
  leafTerms,
  nearestFacetSeeds,
  systemIngredientPick,
  systemLeaf,
  systemSourceCommodityPick,
  walkableDimensions,
} from "../src/encode/facet-walk.js";
import { facetDimensions, stripAttributePhrases } from "../src/encode/residuals.js";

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

describe("origin picks", () => {
  it("asks one question: the most specific term the ingredient falls under", () => {
    const prompt = systemIngredientPick(false);
    assert.match(prompt, /Task: pick the most specific catalogue term that the ingredient `lookingFor` falls under\./);
    assert.match(prompt, /its `parent`, and its `scope` note/);
    assert.match(prompt, /\{"code":"<code>"\|null,"match":"exact\|broad"\}/);
    assert.doesNotMatch(prompt, /baseTerm|Leave out|For each/);
    assert.doesNotMatch(prompt, /`country`/);
    assert.match(systemIngredientPick(true), /`country`/);
  });

  it("asks the same of the raw commodity", () => {
    const prompt = systemSourceCommodityPick(true);
    assert.match(prompt, /Task: pick the most specific catalogue term that the raw commodity `lookingFor` falls under\./);
    assert.doesNotMatch(prompt, /baseTerm|Leave out|For each/);
    assert.match(prompt, /`country`/);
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

describe("groupDescriptors", () => {
  it("lists every descriptor under a group, at any depth, without the group", () => {
    assert.deepEqual(
      groupDescriptors(cat, "F28", "A0C0Q").sort(),
      ["A066E", "A07HS", "A0C0R", "A0C0S", "A0CHR", "A0CHS", "A0CHV"]
    );
  });

  it("leaves out a descriptor that is not accepted, and still looks under it", () => {
    assert.deepEqual(
      groupDescriptors(cat, "F28", "A0C0Q", (_header, code) => code !== "A0C0R" && code !== "A07HS").sort(),
      ["A066E", "A0C0S", "A0CHR", "A0CHS", "A0CHV"]
    );
  });
});

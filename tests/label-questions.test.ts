/**
 * Label-lookup model questions: request shapes and answer checks (no model).
 * Run: npm test
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Catalogue } from "../src/catalogue.js";
import {
  agentsRequest,
  askAgents,
  askMatch,
  fortificationAgents,
  parseAgents,
  parseMatch,
  parseSearchQuery,
  parseSitemap,
  parseSource,
  searchQueryRequest,
} from "../src/label/questions.js";

const cat = Catalogue.load();
const F09 = cat.facetCategory("F09")!;
const VITAMINS = "A0EVG";

describe("fortification agents", () => {
  const agents = fortificationAgents(cat);

  it("offers the reportable agents under A0EVE, with names and notes", () => {
    assert.equal(agents.length, 51);
    assert.ok(agents.some((a) => a.code === VITAMINS));
    assert.ok(agents.every((a) => a.name !== "" && cat.isAncestor("A0EVE", a.code, F09.hierarchyCode)));
  });

  it("keeps only offered codes and drops a group when one of its members is picked", () => {
    const vitamin = agents.find((a) => a.code !== VITAMINS && cat.isAncestor(VITAMINS, a.code, F09.hierarchyCode))!;
    assert.deepEqual(parseAgents({ agents: [VITAMINS, vitamin.code, vitamin.code, "A000L", 7] }, cat), [vitamin.code]);
    assert.deepEqual(parseAgents({ agents: [VITAMINS] }, cat), [VITAMINS]);
    assert.deepEqual(parseAgents({ agents: "A0EVG" }, cat), []);
    assert.deepEqual(parseAgents(null, cat), []);
  });

  it("sends the facet and agent list as the fixed part and the page text on its own", () => {
    const request = agentsRequest("Ingrediënten: melk, vitamine D", cat);
    const fixed = JSON.parse(request.userPrefix!);
    assert.equal(fixed.facet, F09.scopeNote);
    assert.equal(fixed.agents.length, 51);
    assert.deepEqual(JSON.parse(request.user), { text: "Ingrediënten: melk, vitamine D" });
  });

  it("asks through the given chat function", async () => {
    const seen: string[] = [];
    const codes = await askAgents("text", cat, async (options) => {
      seen.push(options.system);
      return { content: { agents: [VITAMINS] } };
    });
    assert.deepEqual(codes, [VITAMINS]);
    assert.match(seen[0]!, /fortification agents/);
  });
});

describe("search query", () => {
  it("reads a branded answer", () => {
    assert.deepEqual(parseSearchQuery({ language: "NL", query: " Marmite ", ingredients_word: "Ingrediënten" }), {
      language: "nl",
      query: "Marmite",
      ingredientsWord: "Ingrediënten",
    });
  });

  it("reads null or an empty query as no brand", () => {
    assert.equal(parseSearchQuery({ language: "en", query: null, ingredients_word: "Ingredients" })!.query, null);
    assert.equal(parseSearchQuery({ language: "en", query: "  ", ingredients_word: "Ingredients" })!.query, null);
  });

  it("rejects an unusable answer", () => {
    assert.equal(parseSearchQuery({ query: "Marmite" }), null);
    assert.equal(parseSearchQuery({ language: "dutch", query: "Marmite" }), null);
    assert.equal(parseSearchQuery({ language: "nl", query: 3 }), null);
  });

  it("sends the description and country name", () => {
    assert.deepEqual(JSON.parse(searchQueryRequest("Gistextract Marmite", "Netherlands").user), {
      description: "Gistextract Marmite",
      country: "Netherlands",
    });
  });
});

describe("closed answers", () => {
  it("maps an unknown match to no", async () => {
    assert.equal(parseMatch({ match: "variant" }), "variant");
    assert.equal(parseMatch({ match: "maybe" }), "no");
    assert.equal(parseMatch("product"), "no");
    const page = { description: "d", countryName: "Netherlands", url: "https://a.example/", text: "t" };
    assert.equal(await askMatch(page, async () => ({ content: { match: "product" } })), "product");
  });

  it("maps an unknown site kind to other", () => {
    assert.equal(parseSource({ source: "shop" }), "shop");
    assert.equal(parseSource({ source: "manufacturer" }), "other");
    assert.equal(parseSource(undefined), "other");
  });

  it("keeps only offered sitemap addresses, without repeats, at most five", () => {
    const offered = ["https://b.example/1", "https://b.example/2", "https://b.example/3", "https://b.example/4", "https://b.example/5", "https://b.example/6"];
    assert.deepEqual(parseSitemap({ urls: ["https://b.example/2", "https://evil.example/", "https://b.example/2"] }, offered), ["https://b.example/2"]);
    assert.equal(parseSitemap({ urls: offered }, offered).length, 5);
    assert.deepEqual(parseSitemap({ urls: "https://b.example/1" }, offered), []);
  });
});

/**
 * Deterministic phrase helpers (no LLM).
 * Run: npm test
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Catalogue } from "../src/catalogue.js";
import {
  leftGenus,
  parsePhrases,
  parsePhrasesLeft,
  phrasesNotFromDescription,
} from "../src/encode/phrases.js";

describe("parsePhrases", () => {
  it("keeps the non-empty strings, trimmed", () => {
    assert.deepEqual(parsePhrases({ phrases: [" Coley ", "", 3, "flesh only"] }), ["Coley", "flesh only"]);
  });

  it("gives nothing for an unusable reply", () => {
    assert.deepEqual(parsePhrases(null), []);
    assert.deepEqual(parsePhrases({ phrases: "Coley" }), []);
  });
});

describe("phrasesNotFromDescription", () => {
  it("accepts phrases that repeat a shared word or drop punctuation", () => {
    const description = "mixed milk from goat, sheep and camel";
    assert.deepEqual(
      phrasesNotFromDescription(description, ["mixed milk", "milk from goat", "milk from sheep", "milk from camel"]),
      []
    );
    assert.deepEqual(phrasesNotFromDescription("Ei kippen- mais rauw", ["Ei kippen", "mais", "rauw"]), []);
  });

  it("names a translated or reworded phrase", () => {
    assert.deepEqual(
      phrasesNotFromDescription("Yoghurt halfvolle lactosevrij", ["Yoghurt", "semi-skimmed", "lactosevrij"]),
      ["semi-skimmed"]
    );
  });
});

describe("parsePhrasesLeft", () => {
  const phrases = ["Coley", "flesh only", "raw"];

  it("gives one entry per phrase, in the given order", () => {
    const reply = {
      phrases: [
        { phrase: "raw", left: false },
        { phrase: "Coley", left: false },
        { phrase: "flesh only", left: true },
      ],
    };
    assert.deepEqual(parsePhrasesLeft(reply, phrases), [
      { phrase: "Coley", left: false },
      { phrase: "flesh only", left: true },
      { phrase: "raw", left: false },
    ]);
  });

  it("leaves a phrase the reply skipped or did not answer with false", () => {
    const reply = { phrases: [{ phrase: "raw", left: null }] };
    assert.deepEqual(parsePhrasesLeft(reply, ["raw", "flesh only"]), [
      { phrase: "raw", left: true },
      { phrase: "flesh only", left: true },
    ]);
  });
});

describe("leftGenus", () => {
  it("shows the full scope note and the implied descriptors by facet name", () => {
    const genus = leftGenus(Catalogue.load(), "A02CF");
    assert.equal(genus.name, "Coalfish");
    assert.match(String(genus.scope), /The part consumed\/analysed is not specified/);
    assert.ok((genus.implied as string[]).every((entry) => !/^F\d\d:/.test(entry)));
  });
});

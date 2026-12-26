import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { encodeBaseTerm, MAX_ENCODE_INPUT_CHARS } from "../src/encode/base-term.js";
import { toUserEncodeResult } from "../src/encode/user-result.js";

describe("encodeBaseTerm input bounds", () => {
  it("rejects empty input before any catalogue work", async () => {
    const result = await encodeBaseTerm("   ", { country: "NL" });
    assert.equal(result.status, "rejected");
    assert.equal(result.reason, "empty_input");
  });

  it("uses a given country, and rejects one that is not a country code", async () => {
    const given = await encodeBaseTerm(" ", { country: "nl" });
    assert.equal(given.status, "rejected");
    assert.equal(given.audit[0]?.detail.country, "NL");

    const invalid = await encodeBaseTerm("milk", { country: "ZZ" });
    assert.equal(invalid.status, "rejected");
    assert.equal(invalid.reason, "invalid_country");
  });

  it("requires a country, and refuses EU, which is not one", async () => {
    const missing = await encodeBaseTerm("milk", { country: " " });
    assert.equal(missing.status, "rejected");
    assert.equal(missing.reason, "invalid_country");
    assert.match(missing.message, /A country is required/);

    const region = await encodeBaseTerm("milk", { country: "EU" });
    assert.equal(region.status, "rejected");
    assert.equal(region.reason, "invalid_country");
    assert.match(region.message, /not a country/);
  });

  it("rejects descriptions longer than the character cap", async () => {
    const input = "a".repeat(MAX_ENCODE_INPUT_CHARS + 1);
    const result = await encodeBaseTerm(input, { country: "NL" });
    assert.equal(result.status, "rejected");
    assert.equal(result.reason, "input_too_long");
    assert.match(result.message, new RegExp(String(MAX_ENCODE_INPUT_CHARS)));
    assert.match(result.message, new RegExp(String(MAX_ENCODE_INPUT_CHARS + 1)));
    assert.deepEqual(toUserEncodeResult(result), {
      status: "rejected",
      message: result.message,
    });
  });

  it("accepts a description at the character cap as far as the length check", async () => {
    const input = "a".repeat(MAX_ENCODE_INPUT_CHARS);
    // Lexical-only avoids model calls; still exercises the length gate.
    const result = await encodeBaseTerm(input, { lexicalOnly: true, country: "NL" });
    if (result.status === "rejected") {
      assert.notEqual(result.reason, "input_too_long");
      assert.notEqual(result.reason, "empty_input");
    } else {
      assert.equal(result.status, "ok");
    }
  });

  it("walks the description as given: no search text is built from it", () => {
    const source = fs.readFileSync(new URL("../src/encode/base-term.ts", import.meta.url), "utf8");
    assert.match(source, /collectTraversalCandidates\(input,/);
    assert.doesNotMatch(source, /resolveBaseCompare|compareAs|removePhrases|withoutProcesses/);
    assert.doesNotMatch(source, /mergeTraversalPools/);
    assert.doesNotMatch(source, /fullOnly|plainOnly/);
  });

  it("sends every split phrase to facet assignment; does not filter by genus", () => {
    const source = fs.readFileSync(new URL("../src/encode/base-term.ts", import.meta.url), "utf8");
    assert.doesNotMatch(source, /phrasesLeft/);
    assert.match(source, /Every phrase is recalled/);
  });

  it("names each phrase's processes once: the choice of base term and the facets share the answer", () => {
    const source = fs.readFileSync(new URL("../src/encode/base-term.ts", import.meta.url), "utf8");
    assert.equal(source.match(/namePhrasesProcesses\(/g)?.length, 1);
    assert.match(source, /statedProcesses: stated\.processes/);
    assert.match(source, /\.\.\.\(phraseProcesses !== null \? \{ phraseProcesses \} : \{\}\)/);
  });

  it("asks no process or part question of the whole description: they are asked per phrase", () => {
    for (const file of ["base-term.ts", "base-compare.ts", "traverse.ts", "residuals.ts"]) {
      const source = fs.readFileSync(new URL(`../src/encode/${file}`, import.meta.url), "utf8");
      assert.doesNotMatch(source, /nameStatedFacets|systemStatedProcesses|systemStatedParts|placeNamedFacets/, file);
    }
  });

  it("always reads the description as phrases where facets are placed or the base is chosen by the rule", () => {
    const source = fs.readFileSync(new URL("../src/encode/base-term.ts", import.meta.url), "utf8");
    assert.doesNotMatch(source, /options\.phrases|options\.facetSlots/);
    assert.equal(source.match(/readAsPhrases\(input, country, options\.model\)/g)?.length, 2);
  });

  it("the facet step does not ask again for a phrase whose processes were named", () => {
    const source = fs.readFileSync(new URL("../src/encode/residuals.ts", import.meta.url), "utf8");
    assert.match(source, /ctx\.phraseProcesses\.get\(phrase\) \?\? namePhraseProcesses\(/);
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Catalogue, CATALOGUE_WORDING, staleWording, type CatalogueData } from "../src/catalogue.js";
import { readDataText } from "../src/data.js";

describe("catalogue wording overrides", () => {
  it("each entry still replaces the catalogue's current text", () => {
    const data = JSON.parse(readDataText("catalogue.json")) as CatalogueData;
    assert.deepEqual(
      staleWording(data.terms),
      [],
      "the catalogue changed text an override replaces: review the entry in rules/catalogue-wording.yaml, or delete it"
    );
  });

  it("gives the model our wording and the output EFSA's", () => {
    const cat = Catalogue.load();
    for (const [code, entry] of Object.entries(CATALOGUE_WORDING)) {
      if (entry.label === null) continue;
      assert.equal(cat.term(code)?.name, entry.label);
      assert.equal(cat.efsaName(code), entry.was.label);
    }
    assert.equal(cat.efsaName("A06JA"), cat.term("A06JA")?.name);
  });

  it("flags an entry whose replaced text is gone", () => {
    const code = Object.keys(CATALOGUE_WORDING)[0]!;
    const data = JSON.parse(readDataText("catalogue.json")) as CatalogueData;
    data.terms[code] = { ...data.terms[code]!, name: "renamed by EFSA" };
    assert.deepEqual(staleWording(data.terms), [code]);
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  chooseCommoditySourceLevel,
  chooseSourceLevel,
  kindSaidByBase,
  systemSourceMatch,
} from "../src/encode/source-walk.js";
import { Catalogue } from "../src/catalogue.js";
import { consumptionSource } from "../src/encode/consumption-domain.js";
import { systemStatedFacets } from "../src/encode/facet-walk.js";
import {
  addedIngredientSystem,
  facetSelectTerms,
  madeFromAfterNoIngredient,
  madeFromLookup,
  parseAddedNames,
  systemAddedIngredient,
  systemMinorIngredient,
} from "../src/encode/residuals.js";

describe("chooseSourceLevel", () => {
  it("takes the one exact child and does not open a broad sibling", () => {
    const choice = chooseSourceLevel("broad", true, [
      { code: "species", match: "exact" },
      { code: "family", match: "broad" },
    ]);
    assert.deepEqual(choice.exact, ["species"]);
    assert.deepEqual(choice.descend, []);
    assert.equal(choice.useNode, false);
  });

  it("opens broad children when none is exact", () => {
    const choice = chooseSourceLevel("broad", true, [
      { code: "genus", match: "broad" },
      { code: "other", match: "none" },
    ]);
    assert.deepEqual(choice.exact, []);
    assert.deepEqual(choice.descend, ["genus"]);
    assert.equal(choice.useNode, false);
  });

  it("keeps a broad group when its children are only narrower kinds", () => {
    const choice = chooseSourceLevel("broad", true, [
      { code: "golden", match: "narrow" },
      { code: "bald", match: "narrow" },
    ]);
    assert.deepEqual(choice.exact, []);
    assert.deepEqual(choice.descend, []);
    assert.equal(choice.useNode, true);
  });

  it("does not keep a root, or a seed that is not a hypernym", () => {
    const children = [{ code: "golden", match: "narrow" as const }];
    assert.equal(chooseSourceLevel("root", true, children).useNode, false);
    assert.equal(chooseSourceLevel("seed", false, children).useNode, false);
  });

  it("reports every exact child when several match", () => {
    const choice = chooseSourceLevel("broad", true, [
      { code: "a", match: "exact" },
      { code: "b", match: "exact" },
    ]);
    assert.deepEqual(choice.exact, ["a", "b"]);
    assert.equal(choice.useNode, false);
  });
});

describe("chooseCommoditySourceLevel", () => {
  it("takes the one exact child and does not open a broad sibling", () => {
    const choice = chooseCommoditySourceLevel([
      { code: "A0884", match: "exact" },
      { code: "A04XT", match: "broad" },
    ]);
    assert.equal(choice.exact, "A0884");
    assert.deepEqual(choice.descend, []);
    assert.equal(choice.ambiguous, false);
  });

  it("opens broad children when none is exact", () => {
    const choice = chooseCommoditySourceLevel([
      { code: "A04XT", match: "broad" },
      { code: "A0GMV", match: "none" },
    ]);
    assert.equal(choice.exact, null);
    assert.deepEqual(choice.descend, ["A04XT"]);
    assert.equal(choice.ambiguous, false);
  });

  it("makes no choice when several children are exact", () => {
    const choice = chooseCommoditySourceLevel([
      { code: "a", match: "exact" },
      { code: "b", match: "exact" },
    ]);
    assert.equal(choice.exact, null);
    assert.equal(choice.ambiguous, true);
    assert.deepEqual(choice.descend, []);
  });

  it("adds nothing when every child is only a narrower kind", () => {
    const choice = chooseCommoditySourceLevel([
      { code: "A0884", match: "narrow" },
      { code: "A04XT", match: "narrow" },
    ]);
    assert.equal(choice.exact, null);
    assert.deepEqual(choice.descend, []);
    assert.equal(choice.ambiguous, false);
  });
});

describe("systemSourceMatch", () => {
  it("treats a name that can denote more than one source as not exact", () => {
    const prompt = systemSourceMatch();
    assert.match(prompt, /the source `lookingFor` names is this term and no source outside it/);
    assert.match(prompt, /can also name a source outside this term/);
    assert.match(prompt, /contains every source `lookingFor` can name/);
  });

  it("reads the words within the description they come from", () => {
    const prompt = systemSourceMatch();
    assert.match(prompt, /`description`: the food description that contains `lookingFor`/);
    assert.match(prompt, /may name a food source, possibly as part of the food's name/);
  });
});

describe("systemSourceMatch with a genus", () => {
  it("leaves the prompt without a genus as it was", () => {
    assert.doesNotMatch(systemSourceMatch(), /genus/);
  });

  it("reads the words within the class already chosen", () => {
    const prompt = systemSourceMatch(true);
    assert.match(prompt, /`genus`: the class already chosen for the described food/);
    assert.match(prompt, /its `source`, the source the catalogue gives for the whole class/);
    assert.match(
      prompt,
      /names a source narrower than the genus's `source` only where it states what distinguishes that source within it\. Otherwise the source it names is the genus's `source`\./
    );
    const without = systemSourceMatch();
    const added = prompt.split("\n").filter((line) => !without.split("\n").includes(line));
    assert.equal(added.length, 2);
  });
});

describe("consumptionSource", () => {
  const cat = Catalogue.load();
  const implied = (code: string) => cat.impliedFacets(code);

  it("refuses a source defined by a purpose of raising or a reproductive level", () => {
    // Gallus gallus laying hens, Dairy cows, Fattening pigs, Gallus gallus breeding flock.
    for (const code of ["A0C7A", "A0C9L", "A0C9Y", "A0C77"]) {
      assert.equal(consumptionSource(implied(code)), false, code);
    }
  });

  it("keeps a source defined by an age class, and a species", () => {
    // Calves (under 1 year), Adult cattle, Cattle, Pepper, green.
    for (const code of ["A0C9E", "A0C9G", "A057E", "A05CP"]) {
      assert.equal(consumptionSource(implied(code)), true, code);
    }
  });
});

describe("kindSaidByBase", () => {
  const cat = Catalogue.load();

  it("holds when the base term implies the source and what the kind adds to it", () => {
    // Sheep under 1 year (lamb) on Lamb fresh meat.
    assert.equal(kindSaidByBase(cat, "A0CDA", "A01RK"), true);
  });

  it("does not hold when the kind adds an age the base term lacks", () => {
    // Calves (under 1 year) on Bovine tongue.
    assert.equal(kindSaidByBase(cat, "A0C9E", "A020S"), false);
  });

  it("does not hold for a species below the implied source", () => {
    // Pepper, green on Sweet peppers; Adriatic sturgeon on Sturgeon.
    assert.equal(kindSaidByBase(cat, "A05CP", "A00JA"), false);
    assert.equal(kindSaidByBase(cat, "A0884", "A029E"), false);
  });
});

describe("madeFromLookup", () => {
  it("walks below the implied source of a raw commodity", () => {
    assert.equal(madeFromLookup("r", "foodstuff", true), "walk");
  });

  it("searches for a phrase the picker says states a source, elsewhere", () => {
    assert.equal(madeFromLookup("d", "foodstuff", false), "picked");
    assert.equal(madeFromLookup("r", "foodstuff", false), "picked");
    assert.equal(madeFromLookup("r", "mix", true), "picked");
  });

  it("does not look a phrase up as the source of a composite", () => {
    assert.equal(madeFromLookup("s", "dish", false), "none");
    assert.equal(madeFromLookup("c", null, false), "none");
  });
});

describe("parseAddedNames", () => {
  it("keeps non-empty names once and nothing else", () => {
    assert.deepEqual(parseAddedNames({ added: ["chocolate"] }), ["chocolate"]);
    assert.deepEqual(parseAddedNames({ added: [" raisins ", "Raisins", "", 3, "almonds"] }), ["raisins", "almonds"]);
    assert.deepEqual(parseAddedNames({ added: [] }), []);
    assert.deepEqual(parseAddedNames({ added: true }), []);
    assert.deepEqual(parseAddedNames(null), []);
  });

  it("asks for the ingredients the phrase names", () => {
    const prompt = systemAddedIngredient(true);
    assert.match(prompt, /list the ingredients that `phrase` names explicitly/);
    assert.doesNotMatch(prompt, /of the food that/);
    assert.match(prompt, /`country`/);
    assert.doesNotMatch(prompt, /baseTerm/);
    assert.match(prompt, /\{"added":\["<name>",\.\.\.\]\}/);
  });

  it("asks for minor ingredients only on a raw commodity or derivative", () => {
    const minor = systemMinorIngredient(false);
    assert.match(minor, /added to the food in a very small proportion/);
    assert.doesNotMatch(minor, /`country`/);
    assert.equal(addedIngredientSystem("r", false), minor);
    assert.equal(addedIngredientSystem("d", false), minor);
    assert.equal(addedIngredientSystem("s", false), systemAddedIngredient(false));
    assert.equal(addedIngredientSystem("c", false), systemAddedIngredient(false));
    assert.equal(addedIngredientSystem(null, false), systemAddedIngredient(false));
  });

  it("asks which terms the phrase states, in each list's role", () => {
    const prompt = systemStatedFacets(true);
    assert.match(prompt, /which of `terms` `phrase` states about the food/);
    assert.match(prompt, /in the role its list gives it/);
    assert.match(prompt, /in the sense it has in `description`/);
    assert.match(prompt, /`baseTerm`/);
    assert.match(prompt, /`country`/);
    assert.doesNotMatch(systemStatedFacets(false), /`country`/);
  });

  it("gives each candidate its list's role", () => {
    const cat = Catalogue.load();
    const [term] = facetSelectTerms(cat, [{ header: "F06", code: "A06XJ", name: "In vegetable oil" }]);
    assert.equal(term!.code, "F06.A06XJ");
    assert.equal(term!.list.name, cat.facetCategory("F06")?.label);
    assert.ok(term!.list.role.length > 0);
    assert.ok(cat.facetCategory("F06")!.scopeNote!.replace(/\s+/g, " ").trim().startsWith(term!.list.role));
  });

  it("looks up made-from after an empty answer only off composites", () => {
    assert.equal(madeFromAfterNoIngredient("s"), false);
    assert.equal(madeFromAfterNoIngredient("c"), false);
    assert.equal(madeFromAfterNoIngredient("r"), true);
    assert.equal(madeFromAfterNoIngredient("d"), true);
    assert.equal(madeFromAfterNoIngredient(null), true);
  });
});

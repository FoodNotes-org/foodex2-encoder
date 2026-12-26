/**
 * The applied-to question without a model call: what it is given, and the
 * cases that need no call.
 * Run: npm test
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { Catalogue } from "../src/catalogue.js";
import { appliedProcesses, appliedToPayload, askAppliedTo, SYSTEM_APPLIED_TO } from "../src/encode/applied-to.js";

const cat = Catalogue.load();
const PIG_FRESH_MEAT = { code: "A01RG", name: "Pig fresh meat" };
const PIG_MINCED_MEAT = { code: "A04AC", name: "Pig minced meat" };
const MINCING = { code: "A07KY", phrase: "ground" };

test("the prompt states one task and both replies", () => {
  assert.equal(SYSTEM_APPLIED_TO.match(/Your task is/g)?.length, 1);
  assert.ok(SYSTEM_APPLIED_TO.includes('{"code":"<code>"}'));
  assert.ok(SYSTEM_APPLIED_TO.includes('{"code":null}'));
});

test("the payload names the process by the catalogue, with its note and the words that state it", () => {
  const payload = appliedToPayload(cat, "Pork, ground, raw", "United States", MINCING, [
    PIG_FRESH_MEAT,
    PIG_MINCED_MEAT,
  ]);
  assert.deepEqual(Object.keys(payload), ["item", "country", "process", "terms"]);
  assert.equal(payload.item, "Pork, ground, raw");
  assert.equal(payload.country, "United States");
  assert.deepEqual(payload.process, {
    name: cat.term("A07KY")!.name,
    note: cat.term("A07KY")!.scopeNote!.trim(),
    phrase: "ground",
  });
});

test("each term carries its code, its name and its scope note when it has one", () => {
  const payload = appliedToPayload(cat, "Pork, ground, raw", "United States", MINCING, [
    PIG_FRESH_MEAT,
    PIG_MINCED_MEAT,
  ]) as { terms: Array<{ code: string; name: string; note?: string }> };
  assert.deepEqual(
    payload.terms.map((term) => term.code),
    ["A01RG", "A04AC"]
  );
  for (const term of payload.terms) {
    const note = cat.term(term.code)?.scopeNote?.trim();
    assert.equal(term.note, note ? note : undefined);
  }
});

test("no terms: no term was the food, and no question is asked", async () => {
  assert.deepEqual(await askAppliedTo("Pork, ground, raw", "United States", MINCING, []), {
    code: "A07KY",
    appliedTo: null,
  });
});

test("no stated process: nothing is asked", async () => {
  assert.deepEqual(await appliedProcesses("Pork", "United States", [], [PIG_FRESH_MEAT]), []);
});

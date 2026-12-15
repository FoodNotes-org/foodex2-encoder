import assert from "node:assert/strict";
import { test } from "node:test";
import { withoutProcesses } from "../src/encode/nature.js";

test("withoutProcesses takes out the words that state the process", () => {
  assert.deepEqual(withoutProcesses("Courgette, fried in corn oil", [{ code: "A07GR", phrase: "fried" }]), {
    text: "Courgette, in corn oil",
    removed: ["fried"],
    unworded: [],
  });
});

test("withoutProcesses leaves a process named without its words in the text", () => {
  const result = withoutProcesses("Jackfruit in water blik", [{ code: "A0BYP", phrase: null }]);
  assert.equal(result.text, "Jackfruit in water blik");
  assert.deepEqual(result.unworded, ["A0BYP"]);
});

test("withoutProcesses keeps the description when nothing would remain", () => {
  assert.equal(withoutProcesses("Smoked", [{ code: "A07JV", phrase: "Smoked" }]).text, "Smoked");
});
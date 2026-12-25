/**
 * The process and part lists, the parser for what a description states, and
 * the phrase cutter the facet step uses. No model call.
 * Run: npm test
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Catalogue } from "../src/catalogue.js";
import {
  partCodes,
  parseStatedProcesses,
  removePhrases,
  processCodes,
} from "../src/encode/base-compare.js";

const cat = Catalogue.load();
const allowed = processCodes(cat);

describe("process list", () => {
  it("includes every kind of process: coating, polishing, grain milling, puffing", () => {
    for (const code of ["A07HP", "A0BZV", "A0C03", "A07LL", "A07MR"]) {
      assert.equal(allowed.has(code), true, code);
    }
  });

  it("holds only process terms", () => {
    assert.equal(allowed.has("A001Q"), false);
  });
});

describe("removePhrases", () => {
  it("cuts each phrase and the empty comma parts it leaves", () => {
    assert.deepEqual(removePhrases("Egg, whole, raw, frozen, pasteurized", ["frozen", "pasteurized"]), {
      text: "Egg, whole, raw",
      removed: ["frozen", "pasteurized"],
    });
    assert.deepEqual(removePhrases("Courgette, fried in corn oil", ["fried in corn oil"]), {
      text: "Courgette",
      removed: ["fried in corn oil"],
    });
    assert.deepEqual(removePhrases("Kabeljauw gekookt", ["Gekookt"]), {
      text: "Kabeljauw",
      removed: ["gekookt"],
    });
  });

  it("leaves a phrase that is not in the description", () => {
    assert.deepEqual(removePhrases("tuna in brine, canned", ["tinned"]), {
      text: "tuna in brine, canned",
      removed: [],
    });
  });

  it("keeps the description whole when nothing would remain", () => {
    assert.deepEqual(removePhrases("Quinoa flour", ["Quinoa flour"]), { text: "Quinoa flour", removed: [] });
  });

  it("matches whole words and drops empty brackets left behind", () => {
    assert.deepEqual(removePhrases("Spruitjes met ui", ["ui"]), {
      text: "Spruitjes met",
      removed: ["ui"],
    });
    assert.deepEqual(removePhrases("Yoghurt (halfvol)", ["halfvol"]), {
      text: "Yoghurt",
      removed: ["halfvol"],
    });
  });

  it("does not cut a phrase out of words joined by a slash", () => {
    assert.deepEqual(removePhrases("Pork, belly joint/slices, grilled", ["slices", "grilled"]), {
      text: "Pork, belly joint/slices",
      removed: ["grilled"],
    });
    assert.deepEqual(removePhrases("Pork, belly joint/slices, grilled", ["joint/slices"]), {
      text: "Pork, belly, grilled",
      removed: ["joint/slices"],
    });
  });
});

describe("parseStatedProcesses", () => {
  it("keeps a listed process and the words that state it", () => {
    assert.deepEqual(
      parseStatedProcesses(
        { processes: [{ code: "a07hp", phrase: " chocolate-coated " }, { code: "A07GT" }] },
        allowed
      ),
      [
        { code: "A07HP", phrase: "chocolate-coated" },
        { code: "A07GT", phrase: null },
      ]
    );
  });

  it("drops a code that is not a process and an empty list is none", () => {
    assert.deepEqual(
      parseStatedProcesses({ processes: [{ code: "A001Q", phrase: "farro" }] }, allowed),
      []
    );
    assert.deepEqual(parseStatedProcesses({ processes: [] }, allowed), []);
    assert.equal(parseStatedProcesses(null, allowed), null);
  });

  it("reads parts under their own key and drops a process there", () => {
    assert.deepEqual(
      parseStatedProcesses(
        { parts: [{ code: "A07QQ", phrase: "fat and skin" }, { code: "A07HP", phrase: "coated" }] },
        partCodes(cat),
        "parts"
      ),
      [{ code: "A07QQ", phrase: "fat and skin" }]
    );
  });
});

describe("part list", () => {
  const parts = partCodes(cat);

  it("includes parts the food comes with or without: with skin, visible fat, drained", () => {
    for (const code of ["A07QQ", "A0F4T", "A0F2X", "A07QM"]) {
      assert.equal(parts.has(code), true, code);
    }
  });

  it("leaves out headings and the parts a food is only", () => {
    for (const code of ["A0F1Q", "A0F1P", "A0F7Q", "A0F7P", "A0F1K", "A0F2V"]) {
      assert.equal(parts.has(code), false, code);
    }
  });
});

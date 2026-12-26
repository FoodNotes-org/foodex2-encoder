/**
 * The process and part lists, the parser for what a description states, and
 * the phrase cutter the facet step uses. No model call.
 * Run: npm test
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Catalogue } from "../src/catalogue.js";
import {
  isCondition,
  listedProcessCodes,
  partCodes,
  parseStatedProcesses,
  removePhrases,
  processCodes,
  processTree,
  type ProcessNode,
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

  it("leaves out the condition group: Raw, Unprocessed, Processed and what is under it, Preserved", () => {
    for (const code of ["A0C0Q", "A07HS", "A0C0S", "A0C0R", "A0CHR", "A0CHS", "A0CHV", "A066E"]) {
      assert.equal(allowed.has(code), false, code);
      assert.equal(isCondition(cat, code), true, code);
    }
    assert.equal(isCondition(cat, "A07KQ"), false);
  });

  it("shows the headings that group processes and does not record by them", () => {
    const listed = listedProcessCodes(cat);
    // Compounding, assembling, coating or filling; Modification with substances /
    // ingredients; Addition of water; Lowering temperature; Subtraction of water;
    // Physical division / dimension reduction.
    for (const code of ["A07LZ", "A0C0P", "A07MP", "A07KN", "A07KE", "A07KS"]) {
      assert.equal(cat.term(code)?.detailLevel, "H", code);
      assert.equal(listed.has(code), true, code);
      assert.equal(allowed.has(code), false, code);
    }
    // An answer that is a heading is not a stated process.
    assert.deepEqual(parseStatedProcesses({ processes: [{ code: "A07KS" }, { code: "A07GL" }] }, allowed), [
      { code: "A07GL", phrase: null },
    ]);
    // The condition group is not shown either.
    for (const code of ["A0C0Q", "A07HS"]) assert.equal(listed.has(code), false, code);
    assert.equal(listed.size - allowed.size, 17);
    // Mixing, Soaking, Freezing, Drying (dehydration).
    for (const code of ["A0CRL", "A07MS", "A07KQ", "A07KG"]) assert.equal(allowed.has(code), true, code);
    // A non-specific term is not a heading: EFSA allows it when no more is known.
    assert.equal(cat.term("A0BA1")?.detailLevel, "P");
    assert.equal(allowed.has("A0BA1"), true);
    assert.equal(
      [...allowed].some((code) => cat.term(code)?.detailLevel === "H"),
      false
    );
  });
});

describe("process tree", () => {
  const tree = processTree(cat);
  const flat = (nodes: readonly ProcessNode[]): ProcessNode[] =>
    nodes.flatMap((node) => [node, ...flat(node.narrower ?? [])]);
  const all = flat(tree);

  it("holds each listed process once, headings included, under 13 top groups", () => {
    const listed = listedProcessCodes(cat);
    assert.equal(all.length, listed.size);
    assert.deepEqual(new Set(all.map((node) => node.code)), new Set(listed));
    assert.equal(all.length, 193);
    assert.equal(tree.length, 13);
    // Physical division / dimension reduction, a heading.
    assert.equal(all.some((node) => node.code === "A07KS"), true);
  });

  it("leaves the condition group out", () => {
    for (const code of ["A0C0Q", "A07HS", "A0CHV"]) {
      assert.equal(all.some((node) => node.code === code), false, code);
    }
  });

  it("puts a process's narrower processes under it: the kinds of frying under Frying", () => {
    const frying = all.find((node) => node.code === "A07GR");
    assert.equal(frying?.name, "Frying");
    const narrower = (frying?.narrower ?? []).map((node) => node.code);
    for (const code of ["A07GS", "A07GT", "A07GV"]) assert.equal(narrower.includes(code), true, code);
    // A process with none under it carries no empty list.
    assert.equal("narrower" in all.find((node) => node.code === "A07GV")!, false);
  });

  it("gives each process its catalogue note when it has one", () => {
    assert.match(all.find((node) => node.code === "A07GV")?.note ?? "", /immersion/);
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

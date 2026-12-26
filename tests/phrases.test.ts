/**
 * Deterministic phrase helpers (no LLM).
 * Run: npm test
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { Catalogue } from "../src/catalogue.js";
import { listedProcessCodes, processCodes } from "../src/encode/base-compare.js";
import {
  leftGenus,
  parsePhrases,
  parsePhrasesLeft,
  parsePlacedProcess,
  parseStatesProcess,
  phrasesNotFromDescription,
  readPhraseProcess,
  statedByPhrases,
  SYSTEM_STATES_PROCESS,
  SYSTEM_WHICH_PROCESS,
  type PlacedProcess,
  type ProcessQuestions,
} from "../src/encode/phrases.js";

const cat = Catalogue.load();

describe("the first process question's reply", () => {
  it("is true or false", () => {
    assert.equal(parseStatesProcess({ process: true }), true);
    assert.equal(parseStatesProcess({ process: false }), false);
  });

  it("is no answer when it is neither", () => {
    for (const reply of [null, {}, { process: "yes" }, { process: null }, "true", [true]]) {
      assert.equal(parseStatesProcess(reply), null, JSON.stringify(reply));
    }
  });
});

describe("the second process question's reply", () => {
  const listed = listedProcessCodes(cat);
  const recordable = processCodes(cat);
  const parse = (reply: unknown) => parsePlacedProcess(reply, listed, recordable);

  it("is a process that records the stated one", () => {
    // Mincing.
    assert.deepEqual(parse({ code: "A07KY" }), { at: "process", code: "A07KY" });
    assert.deepEqual(parse({ code: " a07ky " }), { at: "process", code: "A07KY" });
    // Cooking and similar thermal preparation processes: non-specific, and allowed.
    assert.deepEqual(parse({ code: "A0BA1" }), { at: "process", code: "A0BA1" });
  });

  it("is a heading when the stated process is placed under one", () => {
    // Physical division / dimension reduction.
    assert.deepEqual(parse({ code: "A07KS" }), { at: "heading", code: "A07KS" });
  });

  it("is none when no catalogue process subsumes it", () => {
    assert.deepEqual(parse({ code: null }), { at: "none" });
  });

  it("is no answer for a code that is not a listed process, or another shape", () => {
    // Raw, no heat treatment is a condition, not shown; A001Q is a food.
    for (const reply of [{ code: "A07HS" }, { code: "A001Q" }, { code: 7 }, {}, null, { processes: [] }]) {
      assert.equal(parse(reply), null, JSON.stringify(reply));
    }
  });
});

describe("readPhraseProcess", () => {
  const asked: string[] = [];
  const questions = (states: boolean, placed: PlacedProcess): ProcessQuestions => ({
    states: async (_description, phrase) => (asked.push(`states:${phrase}`), states),
    place: async (_description, phrase) => (asked.push(`place:${phrase}`), placed),
  });
  const read = (phrase: string, states: boolean, placed: PlacedProcess) => {
    asked.length = 0;
    return readPhraseProcess("Pork, ground, raw", phrase, "United States", undefined, questions(states, placed));
  };

  it("does not ask which process of a phrase that states none", async () => {
    assert.deepEqual(await read("Pork", false, { at: "process", code: "A07KY" }), {
      phrase: "Pork",
      statesProcess: false,
      processes: [],
    });
    assert.deepEqual(asked, ["states:Pork"]);
  });

  it("gives the one process that records what the phrase states, carrying the phrase", async () => {
    assert.deepEqual(await read("ground", true, { at: "process", code: "A07KY" }), {
      phrase: "ground",
      statesProcess: true,
      processes: [{ code: "A07KY", phrase: "ground" }],
    });
    assert.deepEqual(asked, ["states:ground", "place:ground"]);
  });

  it("records no process for a heading, and keeps the heading to show", async () => {
    assert.deepEqual(await read("split", true, { at: "heading", code: "A07KS" }), {
      phrase: "split",
      statesProcess: true,
      processes: [],
      heading: "A07KS",
    });
  });

  it("records no process when the catalogue has none for it", async () => {
    assert.deepEqual(await read("homemade", true, { at: "none" }), {
      phrase: "homemade",
      statesProcess: true,
      processes: [],
    });
  });
});

describe("the two process questions", () => {
  it("are two prompts, one judgement each; the catalogue is shown to the second only", () => {
    assert.match(SYSTEM_STATES_PROCESS, /\{"process": true\|false\}/);
    assert.doesNotMatch(SYSTEM_STATES_PROCESS, /`processes`/);
    assert.match(SYSTEM_WHICH_PROCESS, /`processes`: the catalogue's processes, as a tree/);
    assert.match(SYSTEM_WHICH_PROCESS, /\{"code":null\}/);
  });

  it("replace the question that made both judgements at once", () => {
    const source = fs.readFileSync(new URL("../src/encode/phrases.ts", import.meta.url), "utf8");
    assert.doesNotMatch(source, /SYSTEM_PHRASE_PROCESSES/);
  });
});

describe("statedByPhrases", () => {
  it("lists each process once, with the first phrase that states it, in the phrases' order", () => {
    assert.deepEqual(
      statedByPhrases([
        { phrase: "Pork", statesProcess: false, processes: [] },
        { phrase: "ground", statesProcess: true, processes: [{ code: "A07KY", phrase: "ground" }] },
        { phrase: "smoked", statesProcess: true, processes: [{ code: "A07JV", phrase: "smoked" }] },
        { phrase: "minced", statesProcess: true, processes: [{ code: "A07KY", phrase: "minced" }] },
      ]),
      [
        { code: "A07KY", phrase: "ground" },
        { code: "A07JV", phrase: "smoked" },
      ]
    );
  });

  it("gives nothing when no phrase states a process", () => {
    assert.deepEqual(statedByPhrases([{ phrase: "Pork", statesProcess: false, processes: [] }]), []);
    assert.deepEqual(statedByPhrases([]), []);
  });
});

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

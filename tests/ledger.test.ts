import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildLedger } from "../src/encode/ledger.js";
import type { EncodeOk } from "../src/encode/types.js";

const frying = { header: "F28", code: "A07GR", name: "Frying" };
const maizeOil = { header: "F04", code: "A036Y", name: "Maize oil, edible" };

function courgette(overrides: Partial<EncodeOk> = {}): EncodeOk {
  return {
    status: "ok",
    code: "A00JR#F04.A036Y$F28.A07GR",
    baseTerm: { code: "A00JR", name: "Courgettes" },
    method: "traversal",
    facets: [maizeOil, frying],
    freeText: null,
    audit: [
      {
        step: "residuals_slots",
        detail: {
          food: "Courgette",
          attributes: ["fried in corn oil"],
          omitted: [{ phrase: "Courgette", reason: "base term" }],
        },
      },
      {
        step: "residuals_named",
        detail: {
          named: { processes: [{ code: "A07GR", phrase: "fried in corn oil" }], parts: [] },
          placed: [frying],
        },
      },
      {
        step: "residuals_place",
        detail: {
          from: "slots",
          resolutions: [{ phrase: "fried in corn oil", placed: "facet", facet: maizeOil }],
        },
      },
    ],
    ...overrides,
  };
}

describe("buildLedger", () => {
  it("gives each part of the description what it became", () => {
    const rows = buildLedger(courgette());
    assert.deepEqual(
      rows.map((r) => [r.words, r.outcome, r.facet?.code ?? null]),
      [
        ["Courgette", "base", null],
        ["fried in corn oil", "facet", "A07GR"],
        ["fried in corn oil", "facet", "A036Y"],
      ]
    );
  });

  it("puts a cleanup drop back on the words it came from", () => {
    const result = courgette({ code: "A00JR#F28.A07GR", facets: [frying] });
    result.audit.push({
      step: "residuals_cleanup",
      detail: { dropped: [{ ...maizeOil, reason: "implicit" }], kept: [frying] },
    });
    const oil = buildLedger(result).find((r) => r.facet?.code === "A036Y");
    assert.deepEqual(
      { words: oil?.words, outcome: oil?.outcome, by: oil?.by, droppedBy: oil?.droppedBy, gap: oil?.gap },
      { words: "fried in corn oil", outcome: "dropped", by: "place", droppedBy: "implicit", gap: undefined }
    );
  });

  it("marks a descriptor that left the code with no recorded drop as a gap", () => {
    const result = courgette({ code: "A00JR#F28.A07GR", facets: [frying] });
    const oil = buildLedger(result).find((r) => r.facet?.code === "A036Y");
    assert.equal(oil?.outcome, "dropped");
    assert.ok(oil?.gap);
  });

  it("gives free text the finished code already says its reason, not a gap", () => {
    const result = courgette();
    const place = result.audit.find((entry) => entry.step === "residuals_place")!;
    (place.detail.resolutions as unknown[]).push({
      phrase: "courgette",
      placed: "freeText",
      freeText: { label: "attribute", value: "courgette" },
    });
    result.audit.push({
      step: "residuals_free_text",
      detail: { asked: [{ phrase: "courgette", adds: false }], dropped: ["courgette"] },
    });
    const row = buildLedger(result).find((r) => r.words === "courgette");
    assert.equal(row?.outcome, "not_coded");
    assert.equal(row?.by, "said_by_code");
    assert.equal(row?.gap, undefined);
  });

  it("follows the dish route: ingredients by words or name meaning, recall without words, selection drops", () => {
    const tinda = { header: "F04", code: "A0TIN", name: "Tinda" };
    const onion = { header: "F04", code: "A0ONI", name: "Onions" };
    const homemade = { header: "F22", code: "A0HOM", name: "Home made" };
    const fried = { header: "F28", code: "A07GR", name: "Frying" };
    const result: EncodeOk = {
      status: "ok",
      code: "A0VEG#F04.A0TIN$F22.A0HOM",
      baseTerm: { code: "A0VEG", name: "Vegetable dishes" },
      method: "traversal",
      facets: [tinda, homemade],
      freeText: [],
      audit: [
        { step: "input", detail: { input: "Tinda sabzi, homemade" } },
        {
          step: "residuals_dish_ingredients",
          detail: {
            ingredients: ["tinda", "onion"],
            resolutions: [
              { phrase: "tinda", placed: "facet", facet: tinda },
              { phrase: "onion", placed: "facet", facet: onion },
            ],
          },
        },
        { step: "residuals_dish_recall", detail: { added: [homemade, fried] } },
        {
          step: "residuals_dish_words",
          detail: { words: [{ ...homemade, words: "homemade" }, { ...fried, words: null }] },
        },
        { step: "residuals_dish_selection", detail: { kept: ["F04.A0TIN", "F22.A0HOM"], dropped: ["F04.A0ONI", "F28.A07GR"] } },
      ],
    };
    const rows = buildLedger(result).filter((r) => r.outcome !== "base");
    assert.deepEqual(
      rows.map((r) => [
        r.words,
        r.outcome,
        r.facet?.code ?? r.freeText?.label ?? null,
        r.by,
        r.droppedBy ?? null,
        r.gap ?? null,
      ]),
      [
        ["tinda", "facet", "A0TIN", "dish_ingredients", null, null],
        ["onion", "dropped", "A0ONI", "dish_name_meaning", "dish_selection", null],
        ["homemade", "facet", "A0HOM", "dish_recall", null, null],
        [null, "dropped", "A07GR", "dish_recall", "dish_selection", null],
      ]
    );
  });

  it("gives a descriptor in the code with no words a row of its own", () => {
    const other = { header: "F26", code: "A07XE", name: "Other" };
    const result = courgette({ facets: [maizeOil, frying, other] });
    const row = buildLedger(result).find((r) => r.facet?.code === "A07XE");
    assert.equal(row?.words, null);
    assert.ok(row?.gap);
  });
});

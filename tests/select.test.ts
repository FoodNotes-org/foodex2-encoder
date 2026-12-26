/**
 * Deterministic selection helpers (no LLM).
 * Run: npm test
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Catalogue } from "../src/catalogue.js";
import {
  selectableFitTier,
  hierarchyTermsHeldBack,
  tieBreakRank,
  selectScore,
  fitPoints,
  broadShelfScore,
  nearestGenericGroup,
  sameNatureGroup,
  parseMinorAdditions,
  PROCESS_BONUS,
  DETAIL_LEVEL_BONUS,
  narrowestTerms,
  shelfCandidates,
  sameNatureMayApply,
  foodShelvesOverComposite,
} from "../src/encode/select.js";
import { otherSiblingFields, productKindPayload, systemProductKind } from "../src/encode/select-classify.js";
import { TERM_NOTE_GIVEN, classifySystemPrompt, itemGiven } from "../src/encode/classify-ladder.js";
import type { BaseTermCandidate, CandidateFit } from "../src/encode/types.js";
import { descriptionKindForPick } from "../src/encode/base-term.js";

describe("otherSiblingFields", () => {
  const cat = Catalogue.load();

  it("names the parent and the other children for a term called other", () => {
    assert.deepEqual(otherSiblingFields(cat, "A023X", "Cooked other poultry meat"), {
      parent: "Cooked cured (or seasoned) poultry meat",
      siblings: ["Cooked turkey meat", "Corned turkey"],
    });
  });

  it("names the parent and the other children for a term not separately listed", () => {
    const fields = otherSiblingFields(
      cat,
      "A04KT",
      "Cereal and cereal-like flours not separately listed"
    );
    assert.equal(fields?.parent, "Cereal and cereal-like flours");
    assert.equal(fields?.siblings.includes("Wheat flour"), true);
    assert.equal(
      fields?.siblings.includes("Cereal and cereal-like flours not separately listed"),
      false
    );
  });

  it("adds nothing when the name does not say other", () => {
    assert.equal(
      otherSiblingFields(cat, "A023S", "Cooked cured (or seasoned) poultry meat"),
      undefined
    );
  });
});

describe("selectable fit tier", () => {
  it("prefers exact over broad", () => {
    const pool: BaseTermCandidate[] = [
      { code: "A03YJ", name: "Egg based dishes", match: "broad" },
      { code: "A03YL", name: "Eggs benedict", match: "broad" },
    ];
    const byCode = new Map<string, CandidateFit>([
      ["A03YJ", "broad"],
      ["A03YL", "exact"],
    ]);
    const tier = selectableFitTier(byCode, pool);
    assert.equal(tier?.fit, "exact");
    assert.deepEqual([...(tier?.codes ?? [])], ["A03YL"]);
  });

  it("falls back to broad when no exact", () => {
    const pool: BaseTermCandidate[] = [
      { code: "A03YJ", name: "Egg based dishes", match: "broad" },
      { code: "A031R", name: "Hen egg mixed whole", match: "related" },
    ];
    const byCode = new Map<string, CandidateFit>([
      ["A03YJ", "broad"],
      ["A031R", "related"],
    ]);
    const tier = selectableFitTier(byCode, pool);
    assert.equal(tier?.fit, "broad");
    assert.deepEqual([...(tier?.codes ?? [])], ["A03YJ"]);
  });

  it("returns null when only narrow/related/none", () => {
    const pool: BaseTermCandidate[] = [
      { code: "A01RS", name: "Kangaroo fresh meat", match: "narrow" },
      { code: "A03YL", name: "Eggs benedict", match: "related" },
    ];
    const byCode = new Map<string, CandidateFit>([
      ["A01RS", "narrow"],
      ["A03YL", "none"],
    ]);
    assert.equal(selectableFitTier(byCode, pool), null);
  });
});

describe("select score (fit class absolute; C/E/P within class)", () => {
  it("keeps exact ahead of broad even when broad has a detail bonus", () => {
    const cat = Catalogue.load();
    const exactM = selectScore(cat, "A04KS", "exact"); // M
    const broadP = selectScore(cat, "A04KT", "broad"); // P
    assert.equal(exactM.detailLevelBonus, 0);
    assert.equal(broadP.detailLevelBonus, DETAIL_LEVEL_BONUS);
    assert.ok(exactM.fitPoints > broadP.fitPoints);
  });

  it("lets exact+C beat broad+P on both fit points and combined score", () => {
    const cat = Catalogue.load();
    const rice = selectScore(cat, "A003F", "exact"); // C
    const catchAll = selectScore(cat, "A04KT", "broad"); // P
    assert.equal(rice.detailLevelBonus, DETAIL_LEVEL_BONUS);
    assert.equal(catchAll.detailLevelBonus, DETAIL_LEVEL_BONUS);
    assert.ok(rice.fitPoints > catchAll.fitPoints);
    assert.ok(rice.score > catchAll.score);
  });

  it("maps fit classes to points", () => {
    assert.equal(fitPoints("exact"), 4);
    assert.equal(fitPoints("broad"), 3);
    assert.equal(fitPoints("narrow"), 2);
    assert.equal(fitPoints("related"), 3);
    assert.equal(fitPoints("none"), 0);
    assert.equal(fitPoints(null), 0);
  });
});

describe("tie-break within shortlist", () => {
  it("prefers the more specific term among several broad fits", () => {
    const cat = Catalogue.load();
    const parent: BaseTermCandidate = {
      code: "A03YJ",
      name: "Egg based dishes",
      match: "broad",
    };
    const child: BaseTermCandidate = {
      code: "A03YL",
      name: "Eggs benedict",
      match: "broad",
    };
    const shortlist = new Set(["A03YJ", "A03YL"]);
    const parentRank = tieBreakRank(cat, parent, shortlist).rank;
    const childRank = tieBreakRank(cat, child, shortlist).rank;
    assert.ok(childRank[0]! < parentRank[0]!);
  });

  it("prefers non-specific (P) when specificity ties", () => {
    const cat = Catalogue.load();
    const nonSpecific: BaseTermCandidate = {
      code: "A04KT",
      name: "Cereal and cereal-like flours not separately listed",
      match: "broad",
    };
    const generic: BaseTermCandidate = {
      code: "A185Q",
      name: "Pulses flour",
      match: "broad",
    };
    const shortlist = new Set(["A04KT", "A185Q"]);
    const pRank = tieBreakRank(cat, nonSpecific, shortlist);
    const mRank = tieBreakRank(cat, generic, shortlist);
    assert.equal(pRank.moreSpecific, true);
    assert.equal(mRank.moreSpecific, true);
    assert.equal(pRank.nonSpecific, true);
    assert.equal(mRank.nonSpecific, false);
    assert.ok(pRank.rank[1]! < mRank.rank[1]!);
  });
});

describe("narrowest broad terms", () => {
  const cat = Catalogue.load();
  const term = (code: string): BaseTermCandidate => ({
    code,
    name: cat.term(code)?.name ?? code,
    match: "broad",
  });

  it("drops a term that contains another, and keeps terms that cut across", () => {
    const kept = narrowestTerms(cat, [term("A0F1N"), term("A043X"), term("A046F")]);
    assert.deepEqual(
      kept.map((c) => c.code),
      ["A043X", "A046F"]
    );
  });

  it("keeps a single term when the others all contain it", () => {
    const kept = narrowestTerms(cat, [term("A03YJ"), term("A03YL")]);
    assert.deepEqual(
      kept.map((c) => c.code),
      ["A03YL"]
    );
  });
});

describe("shelfCandidates", () => {
  const cat = Catalogue.load();
  const fit = (code: string, name: string, kind: CandidateFit): BaseTermCandidate => ({
    code,
    name,
    match: kind === "exact" ? "exact" : "broad",
  });

  it("keeps an exact dish and a broad commodity when neither contains the other", () => {
    const byCode = new Map<string, CandidateFit>([
      ["A03VJ", "exact"],
      ["A00ZT", "broad"],
    ]);
    const pool = [fit("A03VJ", "Potatoes and meat meal", "exact"), fit("A00ZT", "Potatoes", "broad")];
    assert.deepEqual(
      shelfCandidates(cat, pool, byCode).shelves.map((c) => c.code).sort(),
      ["A00ZT", "A03VJ"]
    );
  });

  it("drops a broader term when a narrower accepted term sits under it", () => {
    const byCode = new Map<string, CandidateFit>([
      ["A011N", "broad"],
      ["A0BYV", "exact"],
    ]);
    const pool = [fit("A011N", "Fries (finger chips)", "broad"), fit("A0BYV", "French fries from cut potato", "exact")];
    assert.deepEqual(
      shelfCandidates(cat, pool, byCode).shelves.map((c) => c.code),
      ["A0BYV"]
    );
  });

  it("leaves out an accepted hierarchy term when another term is accepted", () => {
    const byCode = new Map<string, CandidateFit>([
      ["A01QR", "broad"],
      ["A01SR", "broad"],
    ]);
    const pool = [fit("A01QR", "Meat and meat products", "broad"), fit("A01SR", "Duck fresh meat", "broad")];
    const result = shelfCandidates(cat, pool, byCode);
    assert.deepEqual(result.shelves.map((c) => c.code), ["A01SR"]);
    assert.deepEqual(result.hierarchyHeldBack, ["A01QR"]);
  });

  it("Duck, roasted: the term the roasting was applied to is a shelf, as broad, though rated related", () => {
    const byCode = new Map<string, CandidateFit>([
      ["A01QR", "broad"],
      ["A01SR", "related"],
    ]);
    const pool = [fit("A01QR", "Meat and meat products", "broad"), fit("A01SR", "Duck fresh meat", "broad")];
    const result = shelfCandidates(cat, pool, byCode, [{ code: "A07GY", appliedTo: "A01SR" }]);
    assert.deepEqual(result.shelves.map((c) => c.code), ["A01SR"]);
    assert.equal(result.fits.get("A01SR"), "broad");
    assert.equal(byCode.get("A01SR"), "related");
    assert.deepEqual(result.hierarchyHeldBack, ["A01QR"]);
  });

  it("Pork, ground, raw: mincing makes a new food, so the minced term is the only shelf", () => {
    const byCode = new Map<string, CandidateFit>([
      ["A04AC", "exact"],
      ["A01RG", "broad"],
    ]);
    const pool = [fit("A04AC", "Pig minced meat", "exact"), fit("A01RG", "Pig fresh meat", "broad")];
    const result = shelfCandidates(cat, pool, byCode, [
      { code: "A07KY", appliedTo: "A01RG" },
      { code: "A07HS", appliedTo: "A04AC" },
    ]);
    assert.deepEqual(result.shelves.map((c) => c.code), ["A04AC"]);
    assert.deepEqual(result.processSteps, [{ rule: "carry", kept: ["A04AC"], dropped: ["A01RG"] }]);
  });

  it("chorizo, pan-fried: the fresh sausage the frying was applied to, over the accepted preserved one", () => {
    const byCode = new Map<string, CandidateFit>([
      ["A0EYP", "broad"],
      ["A024G", "related"],
    ]);
    const pool = [
      fit("A0EYP", "Preserved or partly preserved sausages", "broad"),
      fit("A024G", "Fresh raw sausages", "broad"),
    ];
    const result = shelfCandidates(cat, pool, byCode, [{ code: "A07GS", appliedTo: "A024G" }]);
    assert.deepEqual(result.shelves.map((c) => c.code), ["A024G"]);
    assert.deepEqual(result.processSteps.map((step) => step.rule), ["applied_to"]);
  });

  it("a term outside the pool that a process was applied to is not a shelf", () => {
    const byCode = new Map<string, CandidateFit>([["A01SR", "broad"]]);
    const pool = [fit("A01SR", "Duck fresh meat", "broad")];
    const result = shelfCandidates(cat, pool, byCode, [{ code: "A07GY", appliedTo: "A01RG" }]);
    assert.deepEqual(result.shelves.map((c) => c.code), ["A01SR"]);
    assert.equal(result.fits.has("A01RG"), false);
  });
});

describe("sameNatureMayApply", () => {
  const cat = Catalogue.load();

  it("lets the group stand beside an exact composite", () => {
    const byCode = new Map<string, CandidateFit>([
      ["A042C", "exact"],
      ["A042D", "broad"],
    ]);
    assert.equal(sameNatureMayApply(cat, [{ code: "A042C" }, { code: "A042D" }], byCode), true);
  });

  it("keeps the group out when a derivative fits exactly", () => {
    const byCode = new Map<string, CandidateFit>([["A03DB", "exact"]]);
    assert.equal(sameNatureMayApply(cat, [{ code: "A03DB" }], byCode), false);
  });

  it("lets the group stand when every shelf is broad", () => {
    const byCode = new Map<string, CandidateFit>([["A03DB", "broad"]]);
    assert.equal(sameNatureMayApply(cat, [{ code: "A03DB" }], byCode), true);
  });
});

describe("foodShelvesOverComposite", () => {
  const cat = Catalogue.load();
  const kept = (fits: Array<[string, CandidateFit]>) =>
    foodShelvesOverComposite(
      cat,
      fits.map(([code]) => ({ code })),
      new Map(fits)
    ).map((c) => c.code);

  it("keeps the vegetable group over salads when every shelf is broad", () => {
    assert.deepEqual(
      kept([
        ["A042C", "broad"],
        ["A042D", "broad"],
        ["A00KR", "broad"],
      ]),
      ["A00KR"]
    );
  });

  it("keeps candied fruits over chocolate coated confectionery when both are broad", () => {
    assert.deepEqual(
      kept([
        ["A034R", "broad"],
        ["A01PS", "broad"],
      ]),
      ["A01PS"]
    );
  });

  it("keeps every shelf when a composite fits exactly", () => {
    assert.deepEqual(
      kept([
        ["A046D", "broad"],
        ["A045Z", "exact"],
        ["A00ZJ", "broad"],
      ]),
      ["A046D", "A045Z", "A00ZJ"]
    );
  });

  it("keeps the composites when no other shelf is broad", () => {
    assert.deepEqual(
      kept([
        ["A042C", "broad"],
        ["A042D", "broad"],
      ]),
      ["A042C", "A042D"]
    );
  });
});

describe("descriptionKindForPick", () => {
  it("reads a composite dish whose name is not the description as a dish", () => {
    assert.equal(descriptionKindForPick("A03VV", "boeuf bourguignon"), "dish");
  });

  it("reads a composite dish named by the description as a foodstuff", () => {
    assert.equal(descriptionKindForPick("A041P", "Potato soup"), "foodstuff");
  });

  it("reads a composite food outside the composite-dishes class as a dish", () => {
    assert.equal(descriptionKindForPick("A025T", "Saveloy, unbattered, takeaway"), "dish");
  });

  it("reads a raw commodity as a foodstuff", () => {
    assert.equal(descriptionKindForPick("A00JR", "Courgette, fried in corn oil"), "foodstuff");
  });
});

describe("product-kind prompt", () => {
  it("reads item and scope notes in the same words as the matching prompt", () => {
    const kind = systemProductKind(true);
    const match = classifySystemPrompt({ answerKey: "fit", withCountry: true });
    assert.equal(kind.includes(itemGiven(true)), true);
    assert.equal(match.includes(itemGiven(true)), true);
    assert.equal(kind.includes(TERM_NOTE_GIVEN), true);
    assert.equal(match.includes(TERM_NOTE_GIVEN), true);
    assert.equal(kind.includes("what type of food `item` is, by its nature rather than by what it was obtained from"), true);
    assert.equal(kind.includes("processes"), false);
  });

  it("describes directSubcategories in the same words as the matching prompt", () => {
    const words = "`directSubcategories`, if included, are the names of its direct subclasses.";
    assert.equal(systemProductKind(true).includes(words), true);
    assert.equal(classifySystemPrompt({ answerKey: "fit", withCountry: true }).includes(words), true);
  });

  it("does not bring process-table rules into the final pick or the rating prompt", () => {
    const kind = systemProductKind(true);
    const match = classifySystemPrompt({ answerKey: "fit", withCountry: true });
    for (const prompt of [kind, match]) {
      assert.equal(prompt.includes("Tables 4"), false);
      assert.equal(prompt.includes("Table 22"), false);
      assert.equal(prompt.includes("process rule"), false);
      assert.equal(/\brule\b/.test(prompt) && prompt.includes("creates a new food"), false);
    }
  });

  it("gives a group its members and leaves them out for a term without children", () => {
    const cat = Catalogue.load();
    const spreads = productKindPayload(cat, { code: "A04MN", name: "Fruit / vegetable spreads and similar" } as BaseTermCandidate);
    assert.equal(spreads.directSubcategories?.includes("Jam of fruit / vegetables"), true);
    assert.equal(spreads.directSubcategories?.includes("Marmalade"), true);
    const generic = productKindPayload(cat, { code: "A025J", name: "Cooked sausages (generic)" } as BaseTermCandidate);
    assert.equal("directSubcategories" in generic, false);
  });
});

describe("broadShelfScore", () => {
  const cat = Catalogue.load();

  it("puts a generic shelf that carries a process above a core shelf that does not", () => {
    const smokedFish = broadShelfScore(cat, "A0EYS");
    const sturgeon = broadShelfScore(cat, "A029E");
    assert.equal(smokedFish.processBonus, PROCESS_BONUS);
    assert.equal(sturgeon.processBonus, 0);
    assert.ok(smokedFish.score > sturgeon.score);
  });

  it("keeps a core shelf above a generic shelf when both carry a process", () => {
    const milled = broadShelfScore(cat, "A0C0Z");
    const groats = broadShelfScore(cat, "A0BY1");
    assert.equal(milled.processBonus, PROCESS_BONUS);
    assert.equal(groats.processBonus, PROCESS_BONUS);
    assert.ok(milled.score > groats.score);
  });

  it("scores two core shelves that each carry one process as equal", () => {
    const confectionery = broadShelfScore(cat, "A034R");
    const candied = broadShelfScore(cat, "A01PS");
    assert.equal(confectionery.score, candied.score);
  });

  it("counts several processes once", () => {
    const pepperoni = broadShelfScore(cat, "A025B");
    const smokedFish = broadShelfScore(cat, "A0EYS");
    assert.equal(pepperoni.processBonus, smokedFish.processBonus);
  });
});

describe("same nature of a mix", () => {
  const cat = Catalogue.load();
  const leaves =
    "mixed leafy vegetables (Italian corn salads, Roman rocket, lollo rosso, radicchio)";
  const withOutsiders =
    "mixed vegetable salad of carrots, sunflower seeds, Italian corn salads, Roman rocket, lollo rosso and radicchio";

  function named(code: string, fit: "related" | "broad") {
    return { code, name: cat.term(code)?.name ?? code, fit };
  }

  const leafCodes = ["A00KV", "A00LN", "A00LB", "A00LG"];

  it("stops at the generic group, not the heading above it", () => {
    assert.equal(nearestGenericGroup(cat, "A00LB"), "A00KR");
    assert.equal(nearestGenericGroup(cat, "A00QH"), "A00QF");
    assert.notEqual(nearestGenericGroup(cat, "A00QH"), "A00FJ");
  });

  it("uses the generic group the named leaves share", () => {
    const found = sameNatureGroup(
      cat,
      leaves,
      [
        ...leafCodes.map((code) => named(code, "related")),
        named("A00LM", "related"),
        named("A00KR", "broad"),
        named("A042C", "broad"),
      ],
      new Set(["A00KR", "A042C"])
    );
    assert.equal(found?.group, "A00KR");
    assert.deepEqual(found?.outside, []);
  });

  it("keeps a strict majority and reports the foods outside it", () => {
    const found = sameNatureGroup(
      cat,
      withOutsiders,
      [
        ...leafCodes.map((code) => named(code, "related")),
        named("A00QH", "related"),
        named("A015L", "related"),
        named("A00KR", "broad"),
        named("A042D", "broad"),
      ],
      new Set(["A00KR", "A042D"])
    );
    assert.equal(found?.group, "A00KR");
    assert.deepEqual(found?.outside, ["A00QH", "A015L"]);
  });

  it("has no result when the named foods split evenly", () => {
    const found = sameNatureGroup(
      cat,
      "carrots and lollo rosso",
      [named("A00QH", "related"), named("A00LB", "related"), named("A00KR", "broad")],
      new Set(["A00KR", "A00QF"])
    );
    assert.equal(found, null);
  });

  it("has no result when the walk did not accept the generic group", () => {
    const found = sameNatureGroup(
      cat,
      leaves,
      [...leafCodes.map((code) => named(code, "related")), named("A042C", "broad")],
      new Set(["A042C"])
    );
    assert.equal(found, null);
  });
});

describe("parseMinorAdditions", () => {
  it("keeps one judgement per asked food", () => {
    const reply = {
      foods: [
        { name: "Carrots", minor: true },
        { name: "Sunflower seeds", minor: false },
        { name: "Raisins", minor: true },
      ],
    };
    assert.deepEqual(parseMinorAdditions(reply, ["Carrots", "Sunflower seeds"]), [
      { name: "Carrots", minor: true },
      { name: "Sunflower seeds", minor: false },
    ]);
  });

  it("is null for a food the reply leaves out or does not judge", () => {
    assert.deepEqual(parseMinorAdditions({ foods: [{ name: "Carrots", minor: "yes" }] }, ["Carrots", "Salt"]), [
      { name: "Carrots", minor: null },
      { name: "Salt", minor: null },
    ]);
    assert.deepEqual(parseMinorAdditions(null, ["Salt"]), [{ name: "Salt", minor: null }]);
  });
});

describe("hierarchy terms only as a last resort", () => {
  const cat = Catalogue.load();
  const pool: BaseTermCandidate[] = [
    { code: "A01QR", name: "Meat and meat products", match: "broad" },
    { code: "A01SR", name: "Duck fresh meat", match: "broad" },
  ];

  it("holds back Meat and meat products when Duck fresh meat is accepted", () => {
    const byCode = new Map<string, CandidateFit>([
      ["A01QR", "exact"],
      ["A01SR", "broad"],
    ]);
    assert.deepEqual(hierarchyTermsHeldBack(cat, byCode, pool), ["A01QR"]);
  });

  it("keeps the hierarchy term when nothing else is accepted", () => {
    const byCode = new Map<string, CandidateFit>([
      ["A01QR", "broad"],
      ["A01SR", "related"],
    ]);
    assert.deepEqual(hierarchyTermsHeldBack(cat, byCode, pool), []);
  });
});

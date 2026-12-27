import assert from "node:assert/strict";
import { test } from "node:test";
import { Catalogue } from "../src/catalogue.js";
import {
  applyProcessRules,
  buildsInProcess,
  canCarry,
  COATING_PROCESSES,
  decidingProcesses,
  foodBefore,
  isFoodAppliedTo,
  madeFrom,
  type AppliedProcess,
  type ProcessRuleName,
} from "../src/encode/process-rule.js";
import { catalogueLookup } from "../src/rules/catalogue-lookup.js";
import { isTable22Process } from "../src/rules/processes.js";

const cat = Catalogue.load();
const lookup = catalogueLookup(cat);

// Terms
const PIG_FRESH_MEAT = "A01RG";
const PIG_MINCED_MEAT = "A04AC";
const MAMMALS_AND_BIRDS_MEAT = "A0EYH";
const FRESH_RAW_SAUSAGES = "A024G";
const PRESERVED_SAUSAGES = "A0EYP";
const COOKED_SAUSAGES = "A025J";
const FRANKFURTER = "A026C";
const ALMONDS = "A014D";
const CHOCOLATE_COATED_CONFECTIONERY = "A034R";
const CANDIED_FRUITS = "A01PS";
const CITRUS_FRUIT_PEEL = "A01QE";
const CANNED_LEGUMES = "A01AZ";
const LIMA_BEANS_DRY = "A013A";
const CANNED_SPRATS = "A0FBY";
const SMOKED_FISH = "A0EYS";
const SPRAT = "A02DH";
const STURGEON = "A029E";
const MACKEREL = "A02CT";
const SMOKED_MACKEREL = "A16EM";
const SALTED_SEAFOOD = "A0EYX";
const DRIED_SEAFOOD = "A0EYY";
const SMOKED_SEAFOOD = "A0EYZ";
const FERMENTED_FISH = "A16FA";
const HEN_EGGS = "A031G";
const BOILED_EGGS = "A032B";
const FRUIT_COMPOTE_APPLE = "A01PF";
const PICCALILLY_PICKLE = "A045Z";
const PICKLES = "A045Y";
const PICKLED_VEGETABLES = "A00ZJ";
const CUCUMBERS = "A00JM";
const VEGETABLES_AND_VEGETABLE_PRODUCTS = "A00FJ";
const VEGETABLE_JUICES = "A04PQ";
const STOCKFISH = "A02JR";
const DRIED_FISH = "A02JP";
const COD = "A02BV";
const COD_ATLANTIC = "A02BX";
const MARINE_FISH = "A029R";
const HEN_EGG_MIXED_WHOLE = "A031R";
const YOGHURT = "A02NE";
const YOGHURT_DRINKS = "A02NQ";

// Processes
const MINCING = "A07KY";
const GRINDING = "A07LA";
const RAW = "A07HS";
const STEWING = "A07GM";
const COOKING = "A0BA1";
const PAN_FRYING = "A07GS";
const BOILING = "A07GL";
const GRILLING = "A0EJY";
const REHEATING = "A07HD";
const SMOKING = "A07JV";
const CANNING = "A0BYP";
const SALTING = "A07JP";
const DRYING = "A07KG";
const FERMENTATION = "A0CQZ";
const CANDYING = "A07JR";
const CHOCOLATE_COATING = "A07HP";
const MASHING = "A0C6N";
const PICKLING = "A07KC";
const JUICING = "A07LN";
const SOAKING = "A07MS";
const STIRRING = "A0CRK";

function decide(
  terms: readonly string[],
  applied: readonly AppliedProcess[]
): { base: string[]; rules: ProcessRuleName[] } {
  const result = applyProcessRules(
    cat,
    terms.map((code) => ({ code })),
    applied
  );
  return { base: result.candidates.map((term) => term.code), rules: result.steps.map((step) => step.rule) };
}

test("every term and process used here exists", () => {
  for (const code of [
    PIG_FRESH_MEAT, PIG_MINCED_MEAT, MAMMALS_AND_BIRDS_MEAT, FRESH_RAW_SAUSAGES, PRESERVED_SAUSAGES,
    COOKED_SAUSAGES, FRANKFURTER, ALMONDS, CHOCOLATE_COATED_CONFECTIONERY, CANDIED_FRUITS, CITRUS_FRUIT_PEEL,
    CANNED_LEGUMES, LIMA_BEANS_DRY, CANNED_SPRATS, SMOKED_FISH, SPRAT, STURGEON, MACKEREL, SMOKED_MACKEREL,
    SALTED_SEAFOOD, DRIED_SEAFOOD, SMOKED_SEAFOOD, FERMENTED_FISH, HEN_EGGS, BOILED_EGGS, FRUIT_COMPOTE_APPLE,
    PICCALILLY_PICKLE, PICKLES, PICKLED_VEGETABLES, CUCUMBERS, VEGETABLES_AND_VEGETABLE_PRODUCTS, VEGETABLE_JUICES,
    STOCKFISH, DRIED_FISH, COD, COD_ATLANTIC, MARINE_FISH, MINCING, GRINDING, RAW, STEWING, COOKING, PAN_FRYING, BOILING, GRILLING, REHEATING,
    SMOKING, CANNING, SALTING, DRYING, FERMENTATION, CANDYING, CHOCOLATE_COATING, MASHING, PICKLING, JUICING,
    SOAKING, HEN_EGG_MIXED_WHOLE, YOGHURT, YOGHURT_DRINKS, STIRRING,
  ]) {
    assert.ok(cat.term(code), `${code} missing`);
  }
});

test("the coatings are Table 22 processes", () => {
  assert.equal(COATING_PROCESSES.size, 6);
  for (const code of COATING_PROCESSES) {
    assert.ok(cat.term(code), `${code} missing`);
    assert.ok(isTable22Process(lookup, code), `${code} not in Table 22`);
  }
});

test("buildsInProcess: a built-in process covers the narrower ones under it", () => {
  assert.equal(buildsInProcess(cat, FRANKFURTER, PAN_FRYING), true);
  assert.equal(buildsInProcess(cat, PIG_MINCED_MEAT, MINCING), true);
  assert.equal(buildsInProcess(cat, PIG_MINCED_MEAT, GRINDING), false);
  assert.equal(buildsInProcess(cat, FRESH_RAW_SAUSAGES, COOKING), false);
});

test("madeFrom: the one source commodity, else the parent", () => {
  assert.equal(madeFrom(cat, PIG_MINCED_MEAT), PIG_FRESH_MEAT);
  assert.equal(madeFrom(cat, SMOKED_MACKEREL), MACKEREL);
  assert.equal(madeFrom(cat, COOKED_SAUSAGES), PRESERVED_SAUSAGES);
});

test("canCarry: a process that makes a new food of a raw commodity cannot be added to it (BR19)", () => {
  assert.equal(canCarry(cat, PIG_FRESH_MEAT, MINCING), false);
  assert.equal(canCarry(cat, PIG_MINCED_MEAT, MINCING), true);
  assert.equal(canCarry(cat, PIG_FRESH_MEAT, GRINDING), true);
  assert.equal(canCarry(cat, HEN_EGGS, BOILING), false);
});

test("canCarry: a derivative or composite term can take further processes", () => {
  assert.equal(canCarry(cat, CANNED_SPRATS, SMOKING), true);
  assert.equal(canCarry(cat, SMOKED_FISH, CANNING), true);
  assert.equal(canCarry(cat, FRUIT_COMPOTE_APPLE, MASHING), true);
});

test("foodBefore: the term the process was applied to, when the tables can judge the process for it", () => {
  assert.equal(foodBefore(cat, { code: SMOKING, appliedTo: MACKEREL }), MACKEREL);
  assert.equal(foodBefore(cat, { code: SMOKING, appliedTo: null }), null);
  // Canned sprats builds canning in: it is not the food before canning.
  assert.equal(foodBefore(cat, { code: CANNING, appliedTo: CANNED_SPRATS }), null);
  // An exposure-hierarchy grouping term: the tables' food groups cannot place it.
  assert.equal(foodBefore(cat, { code: JUICING, appliedTo: VEGETABLES_AND_VEGETABLE_PRODUCTS }), null);
});

test("decidingProcesses: juicing applied to a term the tables cannot place still decides", () => {
  assert.deepEqual(
    decidingProcesses(cat, VEGETABLE_JUICES, [{ code: JUICING, appliedTo: VEGETABLES_AND_VEGETABLE_PRODUCTS }]),
    [JUICING]
  );
});

test("decidingProcesses: a built-in Table 22 process decides only where it is an exception", () => {
  const notApplied = (code: string) => ({ code, appliedTo: null });
  assert.deepEqual(decidingProcesses(cat, PIG_MINCED_MEAT, [notApplied(MINCING)]), [MINCING]);
  assert.deepEqual(decidingProcesses(cat, COOKED_SAUSAGES, [notApplied(COOKING), notApplied(PAN_FRYING)]), []);
  assert.deepEqual(decidingProcesses(cat, CHOCOLATE_COATED_CONFECTIONERY, [notApplied(CHOCOLATE_COATING)]), []);
  assert.deepEqual(decidingProcesses(cat, SMOKED_MACKEREL, [notApplied(SMOKING)]), [SMOKING]);
});

test("decidingProcesses: a built-in process decides only where it makes a new food of the food it was applied to", () => {
  assert.deepEqual(
    decidingProcesses(cat, PICKLED_VEGETABLES, [{ code: PICKLING, appliedTo: PICCALILLY_PICKLE }]),
    []
  );
  assert.equal(
    decidingProcesses(cat, PICKLED_VEGETABLES, [{ code: PICKLING, appliedTo: CUCUMBERS }]).length,
    1
  );
  assert.deepEqual(decidingProcesses(cat, CANDIED_FRUITS, [{ code: CANDYING, appliedTo: CITRUS_FRUIT_PEEL }]), [
    "A07JQ",
  ]);
});

test("no stated process: nothing is dropped", () => {
  assert.deepEqual(decide([PIG_FRESH_MEAT, PIG_MINCED_MEAT], []), {
    base: [PIG_FRESH_MEAT, PIG_MINCED_MEAT],
    rules: [],
  });
});

test("Pork, ground, raw: mincing makes a new food of pig meat", () => {
  assert.deepEqual(
    decide(
      [PIG_MINCED_MEAT, PIG_FRESH_MEAT],
      [
        { code: MINCING, appliedTo: PIG_FRESH_MEAT },
        { code: RAW, appliedTo: PIG_MINCED_MEAT },
      ]
    ),
    { base: [PIG_MINCED_MEAT], rules: ["carry"] }
  );
});

test("Pork, mince, stewed: stewing is a facet on the minced meat", () => {
  assert.deepEqual(
    decide(
      [PIG_MINCED_MEAT, PIG_FRESH_MEAT],
      [
        { code: MINCING, appliedTo: PIG_FRESH_MEAT },
        { code: STEWING, appliedTo: PIG_MINCED_MEAT },
      ]
    ),
    { base: [PIG_MINCED_MEAT], rules: ["carry"] }
  );
});

test("grinding is a facet on pig meat: the term it was applied to is the base", () => {
  assert.deepEqual(decide([PIG_MINCED_MEAT, PIG_FRESH_MEAT], [{ code: GRINDING, appliedTo: PIG_FRESH_MEAT }]), {
    base: [PIG_FRESH_MEAT],
    rules: ["applied_to"],
  });
});

test("Kabeljauw gekookt: boiling applied to Cod keeps Cod, atlantic, a term inside it", () => {
  assert.deepEqual(
    decide([COD_ATLANTIC, MARINE_FISH, DRIED_FISH, COD], [{ code: BOILING, appliedTo: COD }]),
    { base: [COD_ATLANTIC, COD], rules: ["applied_to"] }
  );
});

test("isFoodAppliedTo: the term named, and a term inside it that builds in no further process", () => {
  const boiled = { code: BOILING, appliedTo: COD };
  assert.equal(isFoodAppliedTo(cat, COD, boiled), true);
  assert.equal(isFoodAppliedTo(cat, COD_ATLANTIC, boiled), true);
  assert.equal(isFoodAppliedTo(cat, MARINE_FISH, boiled), false);
  assert.equal(isFoodAppliedTo(cat, DRIED_FISH, boiled), false);
  assert.equal(isFoodAppliedTo(cat, PIG_MINCED_MEAT, { code: GRINDING, appliedTo: PIG_FRESH_MEAT }), false);
  assert.equal(isFoodAppliedTo(cat, COD_ATLANTIC, { code: BOILING, appliedTo: null }), false);
  assert.equal(isFoodAppliedTo(cat, COD_ATLANTIC, { code: DRYING, appliedTo: COD }), false);
});

test("no term can carry the process: nothing is dropped", () => {
  assert.deepEqual(
    decide([PIG_FRESH_MEAT, MAMMALS_AND_BIRDS_MEAT], [{ code: MINCING, appliedTo: PIG_FRESH_MEAT }]),
    { base: [PIG_FRESH_MEAT, MAMMALS_AND_BIRDS_MEAT], rules: [] }
  );
});

test("chorizo, cooked, pan-fried: cooking a fresh sausage at home leaves it a fresh sausage", () => {
  assert.deepEqual(
    decide(
      [FRESH_RAW_SAUSAGES, PRESERVED_SAUSAGES, COOKED_SAUSAGES],
      [
        { code: COOKING, appliedTo: FRESH_RAW_SAUSAGES },
        { code: PAN_FRYING, appliedTo: FRESH_RAW_SAUSAGES },
      ]
    ),
    { base: [FRESH_RAW_SAUSAGES], rules: ["applied_to"] }
  );
});

test("Frankfurter, pan-fried: the sausage as sold is the base", () => {
  assert.deepEqual(
    decide([FRESH_RAW_SAUSAGES, FRANKFURTER], [{ code: PAN_FRYING, appliedTo: FRANKFURTER }]),
    { base: [FRANKFURTER], rules: ["applied_to"] }
  );
});

test("Smoked mackerel, grilled: smoking makes the new food, grilling is a facet on it", () => {
  assert.deepEqual(
    decide(
      [MACKEREL, SMOKED_MACKEREL],
      [
        { code: SMOKING, appliedTo: MACKEREL },
        { code: GRILLING, appliedTo: SMOKED_MACKEREL },
      ]
    ),
    { base: [SMOKED_MACKEREL], rules: ["carry"] }
  );
});

test("smoked sturgeon: the smoked term over the fish", () => {
  assert.deepEqual(decide([STURGEON, SMOKED_FISH], [{ code: SMOKING, appliedTo: STURGEON }]), {
    base: [SMOKED_FISH],
    rules: ["carry"],
  });
});

test("hen egg, boiled: cooking an egg makes a new food (a Table 22 exception)", () => {
  assert.deepEqual(decide([HEN_EGGS, BOILED_EGGS], [{ code: BOILING, appliedTo: null }]), {
    base: [BOILED_EGGS],
    rules: ["carry"],
  });
});

test("butter beans, canned, re-heated: canning makes the new food", () => {
  assert.deepEqual(
    decide(
      [LIMA_BEANS_DRY, CANNED_LEGUMES],
      [
        { code: CANNING, appliedTo: LIMA_BEANS_DRY },
        { code: REHEATING, appliedTo: CANNED_LEGUMES },
      ]
    ),
    { base: [CANNED_LEGUMES], rules: ["carry"] }
  );
});

test("smoked sprats in a can: the fish goes, then canned before smoked (Table 6)", () => {
  assert.deepEqual(
    decide(
      [SPRAT, SMOKED_FISH, CANNED_SPRATS],
      [
        { code: SMOKING, appliedTo: SPRAT },
        { code: CANNING, appliedTo: CANNED_SPRATS },
      ]
    ),
    { base: [CANNED_SPRATS], rules: ["carry", "table_6"] }
  );
});

test("salted, dried seafood: salted before dried (Table 6)", () => {
  assert.deepEqual(
    decide(
      [DRIED_SEAFOOD, SALTED_SEAFOOD],
      [
        { code: SALTING, appliedTo: null },
        { code: DRYING, appliedTo: null },
      ]
    ),
    { base: [SALTED_SEAFOOD], rules: ["table_6"] }
  );
});

test("fermented fish, smoked: both terms can carry both processes, fermented before smoked (Table 6)", () => {
  assert.deepEqual(
    decide(
      [SMOKED_SEAFOOD, FERMENTED_FISH],
      [
        { code: FERMENTATION, appliedTo: null },
        { code: SMOKING, appliedTo: FERMENTED_FISH },
      ]
    ),
    { base: [FERMENTED_FISH], rules: ["table_6"] }
  );
});

test("chocolate-coated almonds: the term that builds in the coating", () => {
  assert.deepEqual(
    decide([ALMONDS, CHOCOLATE_COATED_CONFECTIONERY], [{ code: CHOCOLATE_COATING, appliedTo: ALMONDS }]),
    { base: [CHOCOLATE_COATED_CONFECTIONERY], rules: ["coating"] }
  );
});

test("candied citrus peel, chocolate-coated: candying makes the new food, before the coating counts", () => {
  assert.deepEqual(
    decide(
      [CITRUS_FRUIT_PEEL, CHOCOLATE_COATED_CONFECTIONERY, CANDIED_FRUITS],
      [
        { code: CANDYING, appliedTo: CITRUS_FRUIT_PEEL },
        { code: CHOCOLATE_COATING, appliedTo: CANDIED_FRUITS },
      ]
    ),
    { base: [CANDIED_FRUITS], rules: ["carry", "built_in"] }
  );
});

test("Piccalilly: pickling is a facet on the relish it was applied to, so the relish stays the base", () => {
  assert.deepEqual(
    decide([PICKLED_VEGETABLES, PICKLES, PICCALILLY_PICKLE], [{ code: PICKLING, appliedTo: PICCALILLY_PICKLE }]),
    { base: [PICCALILLY_PICKLE], rules: ["applied_to"] }
  );
});

test("pickled cucumbers: pickling makes a new food of the vegetable", () => {
  assert.deepEqual(decide([CUCUMBERS, PICKLED_VEGETABLES], [{ code: PICKLING, appliedTo: CUCUMBERS }]), {
    base: [PICKLED_VEGETABLES],
    rules: ["carry"],
  });
});

test("stockfish, soaked: a process in no table leaves the choice of base alone", () => {
  assert.deepEqual(decide([DRIED_FISH, STOCKFISH], [{ code: SOAKING, appliedTo: STOCKFISH }]), {
    base: [DRIED_FISH, STOCKFISH],
    rules: [],
  });
});

// Guidance 5.9: a mechanical action changed the physical state, and a term exists for the new state.
test("stirred yoghurt: the term for the liquid state builds the stirring in", () => {
  assert.deepEqual(decide([YOGHURT, YOGHURT_DRINKS], [{ code: STIRRING, appliedTo: YOGHURT }]), {
    base: [YOGHURT_DRINKS],
    rules: ["built_in"],
  });
});

test("whole egg, beaten: the mixed egg builds the stirring in, whichever egg term it was applied to", () => {
  for (const appliedTo of [HEN_EGGS, HEN_EGG_MIXED_WHOLE, null]) {
    assert.deepEqual(decide([HEN_EGGS, HEN_EGG_MIXED_WHOLE], [{ code: STIRRING, appliedTo }]), {
      base: [HEN_EGG_MIXED_WHOLE],
      rules: ["built_in"],
    });
  }
});

test("each step records what it kept and dropped", () => {
  const result = applyProcessRules(
    cat,
    [{ code: ALMONDS }, { code: CHOCOLATE_COATED_CONFECTIONERY }],
    [{ code: CHOCOLATE_COATING, appliedTo: ALMONDS }]
  );
  assert.deepEqual(result.steps, [
    { rule: "coating", kept: [CHOCOLATE_COATED_CONFECTIONERY], dropped: [ALMONDS] },
  ]);
});

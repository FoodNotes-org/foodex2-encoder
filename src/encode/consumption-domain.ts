/**
 * Codes are for food consumption and food composition data. Facets and
 * descriptors that serve other EFSA domains are not offered, nor descriptors
 * whose content is recorded another way.
 */

/**
 * Risky-ingredient is for microbiological reporting (guidance Table 25); for
 * consumption the food is an ingredient. Purpose-of-raising, reproductive
 * level, animal age class and gender describe live animals.
 */
const OTHER_DOMAIN_FACETS: ReadonlySet<string> = new Set(["F25", "F29", "F30", "F31", "F32"]);

/**
 * Intended-use descriptors about bacterial risk. Ready-to-eat for consumption
 * data is the Qualitative-info descriptor (FoodEx2 maintenance 2015).
 */
const BACTERIAL_RISK_USES = ["A07VP", "A07VQ", "A16XX", "A16XY"];

/**
 * Generic process descriptors that name no process. The catalogue notes say
 * for whom they are: the meaning of Processed (with Batch process and
 * Continuous process under it) and of Unprocessed "is established by the
 * domain-specific regulations depending on the type of data reported";
 * Preserved (unspecified method) is "mainly for use in the microbiological
 * domain". EFSA's rule BR11 discourages Processed and the two under it.
 * Guidance 5.4.1: the generic process descriptors "do not refer to a specific
 * process; therefore, they are not considered". Raw, no heat treatment, in
 * the same catalogue group, states a condition of the food and is offered.
 */
const GENERIC_PROCESS_LABELS = ["A0C0R", "A0CHR", "A0CHS", "A0C0S", "A0CHV"];

/**
 * Intended uses that also say raw: Raw but intended to be eaten cooked, Raw
 * and intended to be eaten raw. Each carries two facts. Raw is recorded by
 * Raw, no heat treatment, in the process facet; the use by Intended to be
 * eaten cooked or Intended to be eaten raw. Offered, "raw" has two places in
 * the code, and a descriptor is recorded that says more than the word
 * (reference round 2026-11, D1 rule 2).
 */
const RAW_AND_USE = ["A07VV", "A07VT"];

const NOT_OFFERED: ReadonlySet<string> = new Set([
  ...BACTERIAL_RISK_USES.map((code) => `F24.${code}`),
  ...RAW_AND_USE.map((code) => `F24.${code}`),
  ...GENERIC_PROCESS_LABELS.map((code) => `F28.${code}`),
]);

export function consumptionFacet(facet: string): boolean {
  return !OTHER_DOMAIN_FACETS.has(facet);
}

export function consumptionDescriptor(facet: string, code: string): boolean {
  return consumptionFacet(facet) && !NOT_OFFERED.has(`${facet}.${code}`);
}

/**
 * A source term the catalogue defines by a purpose of raising or a
 * reproductive level (Dairy cows, Gallus gallus laying hens, breeding flocks)
 * is a class of live animals, not the source of a food: those two facets apply
 * to animals, while age class and gender apply to their primary products as
 * well (guidance Table 20), so Calves (under 1 year) stays a source.
 */
const LIVE_ANIMAL_FACETS: ReadonlySet<string> = new Set(["F29", "F30"]);

/** `impliedFacets`: the implied facets of a source term, as `F29.A0C7N`. */
export function consumptionSource(impliedFacets: readonly string[]): boolean {
  return !impliedFacets.some((key) => LIVE_ANIMAL_FACETS.has(key.slice(0, 3)));
}

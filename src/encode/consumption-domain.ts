/**
 * Codes are for food consumption and food composition data. Facets and
 * descriptors that serve other EFSA domains are not offered.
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
const OTHER_DOMAIN_DESCRIPTORS: ReadonlySet<string> = new Set([
  "F24.A07VP",
  "F24.A07VQ",
  "F24.A16XX",
  "F24.A16XY",
]);

export function consumptionFacet(facet: string): boolean {
  return !OTHER_DOMAIN_FACETS.has(facet);
}

export function consumptionDescriptor(facet: string, code: string): boolean {
  return consumptionFacet(facet) && !OTHER_DOMAIN_DESCRIPTORS.has(`${facet}.${code}`);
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

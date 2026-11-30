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

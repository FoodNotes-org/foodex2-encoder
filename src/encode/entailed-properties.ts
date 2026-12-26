import type { Catalogue } from "../catalogue.js";

/** One characteristic a catalogue class already entails. */
export interface EntailedProperty {
  kind: string;
  name: string;
}

/**
 * The legislative class (F33). It is the food-additives category the class is
 * regulated under, such as "FA-08.1 Fresh meat" or "FA-04.1 Unprocessed fruit
 * and vegetables". It does not limit the class: the catalogue lets a process
 * be added to Duck fresh meat or Courgettes. Shown as a characteristic, it
 * reads as if the class held only unprocessed food.
 */
const LEGISLATIVE_CLASS = "F33";

/**
 * Characteristics the class entails, for a classify payload, without its
 * legislative class. Empty when the term carries none. Callers omit the field
 * in that case.
 */
export function entailedProperties(cat: Catalogue, code: string): EntailedProperty[] {
  const out: EntailedProperty[] = [];
  for (const key of cat.impliedFacets(code)) {
    const dot = key.indexOf(".");
    if (dot <= 0) continue;
    const header = key.slice(0, dot);
    const termCode = key.slice(dot + 1);
    if (termCode === "" || header === LEGISLATIVE_CLASS) continue;
    out.push({
      kind: cat.facetCategory(header)?.label ?? header,
      name: cat.term(termCode)?.name ?? termCode,
    });
  }
  return out;
}

/** The framing every placement prompt shares: the code is a definition. */

export const DEFINITION_CONTEXT =
  "Context: a food description is being expressed in the terms of a food catalogue, for use in dietary exposure assessment. The expression is a definition: a genus, which is a class in the catalogue, with differentiae, which are descriptors from the catalogue's facets.";

export const DEFINITION_GOAL =
  "Goal: a definition that denotes the described food as narrowly as the description and the catalogue allow.";

/** For a prompt that matches words to descriptors, not one that weighs the whole definition. */
export const LOOKUP_GOAL = "Goal: differentiae that say what the description says, no more and no less.";

/**
 * The closing note of each prompt that shows catalogue text: the catalogue is in
 * British English, the description in its country's usage.
 */
export function catalogueSenses(withCountry = true): string {
  return withCountry
    ? "Note: interpret the catalogue's names and notes in their British English senses, and the description in the senses of its country's food nomenclature."
    : "Note: interpret the catalogue's names and notes in their British English senses.";
}

/** The country line for prompts whose payload may carry `country`. */
export const COUNTRY_GIVEN =
  "- `country`, when given: the country whose food nomenclature the description uses.";

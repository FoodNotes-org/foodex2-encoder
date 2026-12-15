/**
 * The food without its stated processes: a second text for recall, so a term
 * the process words would steer the search away from (Courgettes for
 * "Courgette, fried in corn oil") still reaches the pool. Selection always
 * reads the full description.
 */

import { removePhrases, type StatedProcess } from "./base-compare.js";

export interface ProcessText {
  text: string;
  /** The words taken out, as they appear in the description. */
  removed: string[];
  /** Processes named without the words that state them, so left in the text. */
  unworded: string[];
}

/** The description without the words that state these processes. */
export function withoutProcesses(description: string, processes: readonly StatedProcess[]): ProcessText {
  const phrases = processes.flatMap((process) => (process.phrase === null ? [] : [process.phrase]));
  const { text, removed } = removePhrases(description, phrases);
  return {
    text,
    removed,
    unworded: processes.filter((process) => process.phrase === null).map((process) => process.code),
  };
}

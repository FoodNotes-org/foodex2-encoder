/** Scope note up to the repeated part-consumed instruction. */
export function genusScope(note: string | null | undefined): string {
  const text = note?.trim() ?? "";
  const cut = text.search(/The part consumed\/analysed/i);
  return (cut === -1 ? text : text.slice(0, cut)).trim();
}

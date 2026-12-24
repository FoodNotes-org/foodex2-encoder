/**
 * What became of each part of a description: the base term, a facet
 * descriptor, free text, or nothing, with the step or rule that decided.
 * Descriptors in the code with no words behind them get a row of their own.
 * Built from the audit of an encode; no extra model call.
 */

import type { AuditEntry, EncodeOk, FacetDescriptorRef, FreeTextEntry } from "./types.js";

export type LedgerOutcome = "base" | "facet" | "free_text" | "not_coded" | "dropped";

export interface LedgerRow {
  /** The words of the description; null when the row has none behind it. */
  words: string | null;
  outcome: LedgerOutcome;
  facet?: FacetDescriptorRef;
  freeText?: FreeTextEntry;
  /** The step that placed it, or for a part not coded, the reason. */
  by: string;
  /** For a dropped descriptor, the step or rule that dropped it. */
  droppedBy?: string;
  /** Set when the audit cannot say what happened. */
  gap?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function asFacet(value: unknown): FacetDescriptorRef | null {
  if (!isRecord(value)) return null;
  const { header, code, name } = value;
  if (typeof header !== "string" || typeof code !== "string") return null;
  return { header, code, name: typeof name === "string" ? name : code };
}

function asFreeText(value: unknown): FreeTextEntry | null {
  if (!isRecord(value)) return null;
  const { label, value: text } = value;
  if (typeof label !== "string" || typeof text !== "string") return null;
  return { label, value: text };
}

function key(facet: { header: string; code: string }): string {
  return `${facet.header}.${facet.code}`;
}

function entries(audit: AuditEntry[], step: string): Record<string, unknown>[] {
  return audit.filter((entry) => entry.step === step).map((entry) => entry.detail);
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function placementRows(resolution: Record<string, unknown>): LedgerRow[] {
  const words = typeof resolution.phrase === "string" ? resolution.phrase : null;
  const reason = typeof resolution.reason === "string" ? resolution.reason : null;
  const recorded = asFreeText(resolution.freeText);
  if (resolution.placed !== "facet" && recorded !== null) {
    return [{ words, outcome: "free_text", freeText: recorded, by: "place" }];
  }
  switch (resolution.placed) {
    case "facet": {
      const placed = Array.isArray(resolution.facets) ? resolution.facets : [resolution.facet];
      return placed
        .map(asFacet)
        .filter((facet): facet is FacetDescriptorRef => facet !== null)
        .map((facet) => ({ words, outcome: "facet", facet, by: "place" }));
    }
    case "freeText": {
      const freeText = asFreeText(resolution.freeText);
      return [
        freeText !== null
          ? { words, outcome: "free_text", freeText, by: "place" }
          : { words, outcome: "free_text", by: "place" },
      ];
    }
    case "covered":
      return [{ words, outcome: "not_coded", by: reason ?? "covered" }];
    default:
      return [{ words, outcome: "not_coded", by: reason ?? String(resolution.placed ?? "place") }];
  }
}

/** One row per part of the description, then one per descriptor with no words. */
export function buildLedger(result: EncodeOk): LedgerRow[] {
  const rows: LedgerRow[] = [];
  const audit = result.audit;
  const given = entries(audit, "input")[0]?.input;
  const input = typeof given === "string" ? given : "";

  const slots = entries(audit, "residuals_slots").at(-1);
  const food = typeof slots?.food === "string" ? slots.food : (result.food ?? null);
  rows.push({
    words: food,
    outcome: "base",
    by: result.method === "lexical" ? "identical_wording" : "select",
  });
  for (const omitted of list(slots?.omitted)) {
    if (!isRecord(omitted) || typeof omitted.phrase !== "string") continue;
    if (omitted.phrase === food) continue;
    rows.push({
      words: omitted.phrase,
      outcome: "not_coded",
      by: typeof omitted.reason === "string" ? omitted.reason : "omitted",
    });
  }

  for (const named of entries(audit, "residuals_named")) {
    const processes = isRecord(named.named) ? list(named.named.processes) : [];
    const phraseOf = new Map<string, string>();
    for (const process of processes) {
      if (isRecord(process) && typeof process.code === "string" && typeof process.phrase === "string") {
        phraseOf.set(process.code, process.phrase);
      }
    }
    for (const raw of list(named.placed)) {
      const facet = asFacet(raw);
      if (facet === null) continue;
      rows.push({ words: phraseOf.get(facet.code) ?? null, outcome: "facet", facet, by: "named" });
    }
    for (const raw of list(named.skipped)) {
      const facet = asFacet(raw);
      if (facet === null || !isRecord(raw)) continue;
      rows.push({
        words: phraseOf.get(facet.code) ?? null,
        outcome: "dropped",
        facet,
        by: "named",
        droppedBy: typeof raw.reason === "string" ? raw.reason : "skipped",
      });
    }
  }

  for (const step of ["residuals_place", "residuals_dish_ingredients"]) {
    for (const place of entries(audit, step)) {
      for (const raw of list(place.resolutions)) {
        if (!isRecord(raw)) continue;
        const placed = placementRows(raw);
        if (step === "residuals_dish_ingredients") {
          for (const row of placed) {
            if (row.by !== "place") continue;
            const inWords = row.words !== null && input.toLowerCase().includes(row.words.toLowerCase());
            row.by = inWords ? "dish_ingredients" : "dish_name_meaning";
          }
        }
        rows.push(...placed);
      }
    }
  }
  const recalledWords = new Map<string, string>();
  for (const detail of entries(audit, "residuals_dish_words")) {
    for (const raw of list(detail.words)) {
      const facet = asFacet(raw);
      if (facet !== null && isRecord(raw) && typeof raw.words === "string") {
        recalledWords.set(key(facet), raw.words);
      }
    }
  }
  for (const recall of entries(audit, "residuals_dish_recall")) {
    for (const raw of list(recall.added)) {
      const facet = asFacet(raw);
      if (facet === null) continue;
      rows.push({ words: recalledWords.get(key(facet)) ?? null, outcome: "facet", facet, by: "dish_recall" });
    }
  }

  const drops: { facet: FacetDescriptorRef; by: string }[] = [];
  for (const selection of entries(audit, "residuals_dish_selection")) {
    for (const raw of list(selection.dropped)) {
      if (typeof raw !== "string") continue;
      const row = rows.find((r) => r.outcome === "facet" && r.facet && key(r.facet) === raw);
      if (row?.facet) drops.push({ facet: row.facet, by: "dish_selection" });
    }
  }
  for (const check of entries(audit, "residuals_dish_default")) {
    for (const raw of list(check.dropped)) {
      const facet = asFacet(raw);
      if (facet !== null) drops.push({ facet, by: "dish_default" });
    }
  }
  for (const cleanup of entries(audit, "residuals_cleanup")) {
    for (const raw of list(cleanup.dropped)) {
      const facet = asFacet(raw);
      if (facet !== null && isRecord(raw)) {
        drops.push({ facet, by: typeof raw.reason === "string" ? raw.reason : "cleanup" });
      }
    }
  }
  for (const gate of entries(audit, "residuals_definition_gate")) {
    for (const raw of list(gate.drop)) {
      const facet = asFacet(raw);
      if (facet !== null) drops.push({ facet, by: "definition_gate" });
    }
  }
  for (const drop of drops) {
    const row = rows.find((r) => r.outcome === "facet" && r.facet && key(r.facet) === key(drop.facet));
    if (row !== undefined) {
      row.outcome = "dropped";
      row.droppedBy = drop.by;
    } else {
      rows.push({
        words: null,
        outcome: "dropped",
        facet: drop.facet,
        by: "unknown",
        droppedBy: drop.by,
        gap: "no step recorded where it came from",
      });
    }
  }

  const inCode = new Set((result.facets ?? []).map(key));
  for (const row of rows) {
    if (row.outcome === "facet" && row.facet && !inCode.has(key(row.facet))) {
      row.outcome = "dropped";
      row.gap = "not in the code; no step recorded the drop";
    }
  }
  const finalFreeText = new Set((result.freeText ?? []).map((ft) => ft.value));
  const saidByCode = new Set(
    entries(audit, "residuals_free_text").flatMap((detail) => list(detail.dropped))
  );
  for (const row of rows) {
    if (row.outcome !== "free_text") continue;
    const value = row.freeText?.value ?? row.words;
    if (value !== null && !finalFreeText.has(value)) {
      row.outcome = "not_coded";
      if (saidByCode.has(value)) row.by = "said_by_code";
      else row.gap = "free text not in the result; no step recorded why";
    }
  }

  const tracedText = new Set(
    rows.filter((r) => r.outcome === "free_text").map((r) => r.freeText?.value ?? r.words)
  );
  for (const ft of result.freeText ?? []) {
    if (tracedText.has(ft.value)) continue;
    rows.push({ words: ft.value, outcome: "free_text", freeText: ft, by: "unknown", gap: "no step recorded where it came from" });
  }

  const traced = new Set(
    rows.filter((r) => r.outcome === "facet" && r.facet).map((r) => key(r.facet!))
  );
  for (const facet of result.facets ?? []) {
    if (traced.has(key(facet))) continue;
    const f26 = entries(audit, "residuals_f26").some(
      (detail) => detail.applied === true && asFacet(detail.facet) !== null && key(asFacet(detail.facet)!) === key(facet)
    );
    rows.push(
      f26
        ? { words: null, outcome: "facet", facet, by: "generic_term_rule" }
        : { words: null, outcome: "facet", facet, by: "unknown", gap: "no step recorded where it came from" }
    );
  }
  return rows;
}

function outcomeText(row: LedgerRow, baseName: string): string {
  const facet = row.facet ? `${row.facet.name} (${key(row.facet)})` : "";
  switch (row.outcome) {
    case "base":
      return `base term ${baseName}`;
    case "facet":
      return facet;
    case "free_text":
      return row.freeText ? `free text ${row.freeText.label}=${row.freeText.value}` : "free text";
    case "not_coded":
      return "not coded";
    case "dropped":
      return facet !== "" ? `${facet}, dropped` : "dropped";
  }
}

/** Plain-text table for review. */
export function formatLedger(result: EncodeOk, rows: LedgerRow[] = buildLedger(result)): string {
  const lines = [`${result.code ?? result.baseTerm.code}`];
  for (const row of rows) {
    const words = row.words !== null ? `"${row.words}"` : "(no words)";
    const gap = row.gap !== undefined ? `  [gap: ${row.gap}]` : "";
    const dropped = row.droppedBy !== undefined ? `; dropped by ${row.droppedBy}` : "";
    lines.push(`  ${words} → ${outcomeText(row, result.baseTerm.name)}  — ${row.by}${dropped}${gap}`);
  }
  return lines.join("\n");
}

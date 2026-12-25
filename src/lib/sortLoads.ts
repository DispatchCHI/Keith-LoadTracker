import type { Load } from "../types";

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Today / Totals / Search feed order: first dispatched first.
 * Uses createdAt only — cloud upserts bump updatedAt and must not reshuffle the list.
 * Equal timestamps stay deterministic by id so qty batches and ties do not flicker.
 */
export function sortLoads(loads: Load[]): Load[] {
  return [...loads].sort((a, b) => {
    const byCreated = compareStrings(a.createdAt, b.createdAt);
    if (byCreated !== 0) return byCreated;
    return compareStrings(a.id, b.id);
  });
}

/** Today Day loads under Specialty: most recently logged first. */
export function sortLoadsNewestFirst(loads: Load[]): Load[] {
  return [...loads].sort((a, b) => {
    const byCreated = compareStrings(b.createdAt, a.createdAt);
    if (byCreated !== 0) return byCreated;
    return compareStrings(b.id, a.id);
  });
}

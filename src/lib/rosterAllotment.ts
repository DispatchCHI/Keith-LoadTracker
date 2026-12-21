import { addDays, isValidISODate, parseISODate, yearOfISO } from "./chicagoDate";
import type { CallOffLogEntry } from "./callOffLog";
import type { ManualOffsStore } from "./manualCallOffs";
import { nameBelongsToDriver, rosterNameKey } from "./rosterVacation";

export const P_DAY_ALLOTMENT = 5;
export const CALL_OFF_ALLOTMENT = 6;

export type AllotmentKind = "p-day" | "call-off" | "okd-off";

export type AllotmentUse = {
  name: string;
  date: string;
  kind: AllotmentKind;
};

export type DriverAllotment = {
  pDayUsed: number;
  callOffUsed: number;
  /** Calendar-year count of Ok'd Off days (no bank / left). */
  okdOffUsed: number;
  pDayLeft: number;
  callOffLeft: number;
};

/**
 * P-Day / Call Off spend the yearly bank. Ok'd Off is tracked for the yellow
 * roster bubble only (does not reduce P-Day or Call-off left).
 */
export function allotmentKindFromReason(reason: string): AllotmentKind | null {
  const n = reason
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (/\bp\s*days?\b/.test(n) || n === "p day" || n === "pday") return "p-day";
  if (/\bcall\s*offs?\b/.test(n) || n === "co") return "call-off";
  if (/\bok\s*d\s*(day\s*)?off\b/.test(n) || /\bokd\s*(day\s*)?off\b/.test(n)) {
    return "okd-off";
  }
  return null;
}

function expandDays(start: string, end: string | null): string[] {
  if (!isValidISODate(start)) return [];
  const last = end && isValidISODate(end) && end > start ? end : start;
  const out: string[] = [];
  let day = start;
  let guard = 0;
  while (day <= last) {
    out.push(day);
    day = addDays(day, 1);
    guard += 1;
    if (guard > 370) break;
  }
  return out;
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * Same calendar day one year earlier. Feb 29 maps to Feb 28 in a non-leap year.
 */
export function oneYearBefore(iso: string): string {
  const { y, m, d } = parseISODate(iso);
  const year = y - 1;
  const day = m === 2 && d === 29 && !isLeapYear(year) ? 28 : d;
  return `${year}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Rolling 12-month call-off window ending on the as-of day: (asOf - 1 year, asOf].
 * A call-off drops off on its 1-year mark (2026-01-02 is gone on 2027-01-02).
 * Future-dated call-offs still count while they fall in the as-of calendar year,
 * the same as before, so a scheduled call-off later this year is not dropped.
 */
export function callOffCountsAsOf(date: string, asOf: string): boolean {
  if (!isValidISODate(date) || !isValidISODate(asOf)) return false;
  if (date > asOf) return yearOfISO(date) === yearOfISO(asOf);
  return date > oneYearBefore(asOf);
}

/** First day still counted in the rolling call-off window (the day after asOf - 1 year). */
export function callOffWindowStart(asOf: string): string {
  return addDays(oneYearBefore(asOf), 1);
}


function usesFromLogWhere(
  rows: readonly CallOffLogEntry[],
  keep: (date: string, kind: AllotmentKind) => boolean,
): AllotmentUse[] {
  const uses: AllotmentUse[] = [];
  for (const row of rows) {
    const kind = allotmentKindFromReason(row.reason);
    if (!kind) continue;
    const name = row.name.trim();
    if (!name) continue;
    for (const date of expandDays(row.start, row.end)) {
      if (keep(date, kind)) uses.push({ name, date, kind });
    }
  }
  return uses;
}

function usesFromManualsWhere(
  manuals: ManualOffsStore,
  keep: (date: string, kind: AllotmentKind) => boolean,
): AllotmentUse[] {
  const uses: AllotmentUse[] = [];
  for (const [date, list] of Object.entries(manuals)) {
    if (!isValidISODate(date)) continue;
    for (const off of list) {
      if (off.kind !== "p-day" && off.kind !== "call-off" && off.kind !== "okd-off") {
        continue;
      }
      const name = off.name.trim();
      if (!name) continue;
      if (keep(date, off.kind)) uses.push({ name, date, kind: off.kind });
    }
  }
  return uses;
}

export function allotmentUsesFromLog(
  rows: readonly CallOffLogEntry[],
  year: number,
): AllotmentUse[] {
  return usesFromLogWhere(rows, (date) => yearOfISO(date) === year);
}

export function allotmentUsesFromManuals(
  manuals: ManualOffsStore,
  year: number,
): AllotmentUse[] {
  return usesFromManualsWhere(manuals, (date) => yearOfISO(date) === year);
}

export function mergeAllotmentUses(lists: readonly AllotmentUse[][]): AllotmentUse[] {
  const seen = new Set<string>();
  const out: AllotmentUse[] = [];
  for (const list of lists) {
    for (const use of list) {
      const key = `${rosterNameKey(use.name)}|${use.date}|${use.kind}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(use);
    }
  }
  return out;
}

function emptyAllotment(): DriverAllotment {
  return {
    pDayUsed: 0,
    callOffUsed: 0,
    okdOffUsed: 0,
    pDayLeft: P_DAY_ALLOTMENT,
    callOffLeft: CALL_OFF_ALLOTMENT,
  };
}

export function allotmentForName(
  name: string,
  uses: readonly AllotmentUse[],
  /** Roster-wide resolver so Bob Jones never gets Bob Jones Jr's days. */
  resolveName?: (name: string) => string | null,
): DriverAllotment {
  const next = emptyAllotment();
  if (!name.trim()) return next;
  for (const use of uses) {
    if (!nameBelongsToDriver(use.name, name, resolveName)) continue;
    if (use.kind === "p-day") next.pDayUsed += 1;
    else if (use.kind === "call-off") next.callOffUsed += 1;
    else next.okdOffUsed += 1;
  }
  next.pDayLeft = Math.max(0, P_DAY_ALLOTMENT - next.pDayUsed);
  next.callOffLeft = Math.max(0, CALL_OFF_ALLOTMENT - next.callOffUsed);
  return next;
}

export function yearlyAllotmentUses(
  logRows: readonly CallOffLogEntry[],
  manuals: ManualOffsStore,
  year: number,
): AllotmentUse[] {
  return mergeAllotmentUses([
    allotmentUsesFromLog(logRows, year),
    allotmentUsesFromManuals(manuals, year),
  ]);
}

/**
 * Full Roster / Search allotment as of a Chicago day.
 * P-Day (5) and Ok'd Off stay on the calendar year of asOf (reset Jan 1).
 * Call-offs (6) use the rolling 12 months ending on asOf.
 */
export function allotmentUsesAsOf(
  logRows: readonly CallOffLogEntry[],
  manuals: ManualOffsStore,
  asOf: string,
): AllotmentUse[] {
  const year = yearOfISO(asOf);
  const keep = (date: string, kind: AllotmentKind) =>
    kind === "call-off" ? callOffCountsAsOf(date, asOf) : yearOfISO(date) === year;
  return mergeAllotmentUses([
    usesFromLogWhere(logRows, keep),
    usesFromManualsWhere(manuals, keep),
  ]);
}

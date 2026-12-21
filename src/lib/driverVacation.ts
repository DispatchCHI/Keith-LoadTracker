/**
 * Driver vacation days left on Full Roster.
 *
 * There is no existing driver vacation bank in the app. Dispatch crew
 * (Tim / Keith / Mike) uses a different tenure curve and is left alone.
 * Entitlement here follows Keith's completed-year rule, using the same
 * anniversary math as the "yrs" tag (`yearsOfService`):
 *   under 1 year → 0 weeks
 *   1 year → 1 week
 *   3 years → 2 weeks
 *   9 years → 3 weeks
 *   15 years → 4 weeks
 * A week is 5 weekdays (Mon–Fri), the same length as the dispatch vacation
 * bank. A Vacation-board chip spends the weekdays it covers. A full week
 * chip is Sun–Sat, so it spends 5 days. A one-day chip spends 1. Paid-out
 * notes still spend those days. Call-off "Vacation Day" rows add any
 * weekday the board does not already cover.
 */

import { addDays, formatMonthDayYear, isValidISODate, parseISODate, weekdayOfISO } from "./chicagoDate";
import { callOffKindFromReason } from "./driverAvailability";
import type { CallOffLogEntry } from "./callOffLog";
import type { ManualOffsStore } from "./manualCallOffs";
import { yearsOfService } from "./rosterHireDate";
import { nameBelongsToDriver } from "./rosterVacation";
import { vacationSpan, type VacationEntry } from "./vacationBoard";

export const DRIVER_VACATION_DAYS_PER_WEEK = 5;

export function vacationWeeksForCompletedYears(years: number): number {
  if (!Number.isFinite(years) || years < 1) return 0;
  if (years >= 15) return 4;
  if (years >= 9) return 3;
  if (years >= 3) return 2;
  return 1;
}

export type DriverVacationLeft = {
  /** False when the driver has no hire date. */
  known: boolean;
  years: number | null;
  weeks: number;
  grantedDays: number;
  usedDays: number;
  /** Null when the hire date is missing. */
  left: number | null;
  /** Anniversary year the used days were counted in. Null when unknown. */
  periodStart: string | null;
  periodEnd: string | null;
};

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** Hire anniversary in a calendar year. Feb 29 lands on Mar 1 in non-leap years, matching yearsOfService. */
function anniversaryInYear(hireDate: string, year: number): string {
  const { m, d } = parseISODate(hireDate);
  const day = m === 2 && d === 29 && !isLeapYear(year) ? 1 : d;
  const month = m === 2 && d === 29 && !isLeapYear(year) ? 3 : m;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export type VacationAnniversaryYear = {
  /** Inclusive first day of the driver's current vacation year. */
  start: string;
  /** Exclusive end: the next anniversary, when used days reset. */
  end: string;
};

/**
 * Driver vacation year [last anniversary, next anniversary) around asOf.
 * Before the first anniversary the window starts on the hire date.
 */
export function vacationAnniversaryYear(
  hireDate: string | null | undefined,
  asOf: string,
): VacationAnniversaryYear | null {
  if (!hireDate || !isValidISODate(hireDate) || !isValidISODate(asOf)) return null;
  if (hireDate > asOf) {
    return { start: hireDate, end: anniversaryInYear(hireDate, parseISODate(hireDate).y + 1) };
  }
  const years = yearsOfService(hireDate, asOf) ?? 0;
  const hiredYear = parseISODate(hireDate).y;
  const startYear = hiredYear + years;
  const start = years === 0 ? hireDate : anniversaryInYear(hireDate, startYear);
  const end = anniversaryInYear(hireDate, startYear + 1);
  return { start, end };
}

function addWeekdays(
  start: string,
  end: string,
  window: VacationAnniversaryYear,
  into: Set<string>,
): void {
  if (!isValidISODate(start) || !isValidISODate(end)) return;
  const from = start <= end ? start : end;
  const to = start <= end ? end : start;
  let guard = 0;
  for (let day = from; day <= to; day = addDays(day, 1)) {
    guard += 1;
    if (guard > 400) break;
    if (day < window.start || day >= window.end) continue;
    const dow = weekdayOfISO(day);
    if (dow >= 1 && dow <= 5) into.add(day);
  }
}

function belongs(logged: string, driverName: string, resolveName?: (name: string) => string | null): boolean {
  return nameBelongsToDriver(logged, driverName, resolveName);
}

export function vacationDaysLeftForDriver(input: {
  name: string;
  hireDate: string | null | undefined;
  asOf: string;
  entries?: readonly Pick<VacationEntry, "name" | "weekOf" | "startOn" | "endOn" | "note">[];
  logRows?: readonly Pick<CallOffLogEntry, "name" | "start" | "end" | "reason">[];
  manuals?: ManualOffsStore;
  resolveName?: (name: string) => string | null;
}): DriverVacationLeft {
  const years = yearsOfService(input.hireDate, input.asOf);
  if (years == null || !isValidISODate(input.asOf)) {
    return {
      known: false,
      years: null,
      weeks: 0,
      grantedDays: 0,
      usedDays: 0,
      left: null,
      periodStart: null,
      periodEnd: null,
    };
  }
  const window = vacationAnniversaryYear(input.hireDate, input.asOf) ?? {
    start: input.asOf,
    end: input.asOf,
  };
  const weeks = vacationWeeksForCompletedYears(years);
  const grantedDays = weeks * DRIVER_VACATION_DAYS_PER_WEEK;
  const days = new Set<string>();
  for (const entry of input.entries ?? []) {
    if (!belongs(entry.name, input.name, input.resolveName)) continue;
    const span = vacationSpan(entry);
    addWeekdays(span.start, span.end, window, days);
  }
  for (const row of input.logRows ?? []) {
    if (callOffKindFromReason(row.reason) !== "vacation") continue;
    if (!belongs(row.name, input.name, input.resolveName)) continue;
    const end = row.end && isValidISODate(row.end) ? row.end : row.start;
    addWeekdays(row.start, end, window, days);
  }
  for (const [date, list] of Object.entries(input.manuals ?? {})) {
    if (!isValidISODate(date)) continue;
    for (const off of list) {
      if (off.kind !== "vacation") continue;
      if (!belongs(off.name, input.name, input.resolveName)) continue;
      addWeekdays(date, date, window, days);
    }
  }
  const usedDays = days.size;
  return {
    known: true,
    years,
    weeks,
    grantedDays,
    usedDays,
    left: Math.max(0, grantedDays - usedDays),
    periodStart: window.start,
    periodEnd: window.end,
  };
}

/** Tooltip for Vac Left: anniversary-year window, e.g. "Jun 15, 2026 – Jun 14, 2027". */
export function vacationLeftTitle(
  vacation: Pick<
    DriverVacationLeft,
    "known" | "usedDays" | "grantedDays" | "weeks" | "years" | "periodStart" | "periodEnd"
  >,
  detail = true,
): string {
  if (!vacation.known) return "No start date — vacation days can't be calculated.";
  const window =
    vacation.periodStart && vacation.periodEnd
      ? ` (${formatMonthDayYear(vacation.periodStart)} – ${formatMonthDayYear(addDays(vacation.periodEnd, -1))})`
      : "";
  const base = `Vacation days left this anniversary year${window}: ${vacation.usedDays} of ${vacation.grantedDays} used`;
  if (!detail) return base;
  const years = vacation.years ?? 0;
  return `${base}. ${vacation.weeks} week${vacation.weeks === 1 ? "" : "s"} after ${years} completed year${years === 1 ? "" : "s"}. A week is 5 weekdays. Paid-out weeks count as used. Resets on the hire anniversary.`;
}

/**
 * Out Of Town tab → Full Roster auto-OOT (derived, not persisted).
 *
 * Same idea as the Vacation tab → auto-VAC link in `rosterVacation`: while an
 * Out Of Town trip covers the day being viewed (start and end inclusive), the
 * matching Full Roster driver shows OOT and counts as unavailable on the Full
 * Roster, Sat Roster and Today. Nothing is written to the roster `status`, so
 * the day after the trip ends the driver is back to whatever mark is stored
 * (normally Available) on its own, and no roster/Out Of Town sync write can loop.
 *
 * Matching: the trip's employee number (`emp`) against the roster EMP #
 * (`truckNumber`) first — Out Of Town names are often nicknames ("Wojo Kubala"
 * = "Wojciech Kubala", "Ricky Yok" = "Reaksmey Yok"). Only when the emp number
 * is missing or not on the roster, fall back to the roster name matcher, and
 * only when it fits exactly one hired driver.
 *
 * Precedence: Vacation wins (as it already wins over stored marks); a stored
 * manual mark other than OOT (FMLA, WC, Sick, …) is kept; otherwise OOT.
 */

import {
  DRIVER_ROSTER_YARDS,
  entriesForRoster,
  rosterStatusRemovesFromAvailable,
  type DriverRosterEntry,
  type DriverRosterStore,
} from "./driverRoster";
import {
  effectiveRosterStatus,
  rosterNameKey,
  rosterNamesMatch,
  type EffectiveRosterStatus,
} from "./rosterVacation";
import type { OutOfTownTrip } from "./outOfTown";

export type OutOfTownRosterTrip = Pick<
  OutOfTownTrip,
  "emp" | "driver" | "start" | "end" | "deleted"
>;

/** Trips (not soft-deleted) whose start..end range covers `date`, inclusive. */
export function outOfTownTripsOnDate(
  trips: readonly OutOfTownRosterTrip[],
  date: string,
): OutOfTownRosterTrip[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
  return trips.filter((t) => !t.deleted && t.start <= date && date <= t.end);
}

function empKey(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  if (!/^\d+$/.test(s)) return null;
  return s.replace(/^0+(?=\d)/, "");
}

/** Hired Full Roster rows across every yard (duplicates collapsed like the pages do). */
export function fullRosterEntriesAllYards(roster: DriverRosterStore): DriverRosterEntry[] {
  const out: DriverRosterEntry[] = [];
  for (const yard of DRIVER_ROSTER_YARDS) out.push(...entriesForRoster(roster, "full", yard));
  return out;
}

/**
 * Full Roster entries that are out of town on `date`. Returns the entries
 * themselves so callers can key by id (and read the roster name for Today).
 */
export function outOfTownRosterEntriesOnDate(
  roster: DriverRosterStore,
  trips: readonly OutOfTownRosterTrip[],
  date: string,
): DriverRosterEntry[] {
  const covering = outOfTownTripsOnDate(trips, date);
  if (!covering.length) return [];
  const full = fullRosterEntriesAllYards(roster);
  const byEmp = new Map<string, DriverRosterEntry[]>();
  for (const entry of full) {
    const key = empKey(entry.truckNumber);
    if (!key) continue;
    const list = byEmp.get(key);
    if (list) list.push(entry);
    else byEmp.set(key, [entry]);
  }
  const hits = new Map<string, DriverRosterEntry>();
  for (const trip of covering) {
    const key = empKey(trip.emp);
    const byNumber = key ? byEmp.get(key) : undefined;
    if (byNumber?.length) {
      for (const entry of byNumber) hits.set(entry.id, entry);
      continue;
    }
    if (!trip.driver?.trim()) continue;
    const named = full.filter((entry) => rosterNamesMatch(entry.name, trip.driver));
    const people = new Set(named.map((entry) => rosterNameKey(entry.name)));
    // Exact name wins over a looser fuzzy hit when both exist.
    const exact = named.filter((entry) => rosterNameKey(entry.name) === rosterNameKey(trip.driver));
    if (exact.length) {
      for (const entry of exact) hits.set(entry.id, entry);
    } else if (people.size === 1) {
      for (const entry of named) hits.set(entry.id, entry);
    }
  }
  return [...hits.values()];
}

export function outOfTownRosterIdsOnDate(
  roster: DriverRosterStore,
  trips: readonly OutOfTownRosterTrip[],
  date: string,
): Set<string> {
  return new Set(outOfTownRosterEntriesOnDate(roster, trips, date).map((entry) => entry.id));
}

/**
 * Is this roster row out of town on the day? Full rows match by id. Sat rows
 * carry no mark of their own, so they follow the same-yard Full row (exact
 * name, as `rosterAvailability` already does) or, failing that, any Full row
 * with the same name / EMP #.
 */
export function rosterEntryOutOfTown(
  entry: Pick<DriverRosterEntry, "id" | "kind" | "yard" | "name" | "truckNumber">,
  outIds: ReadonlySet<string>,
  outEntries: readonly DriverRosterEntry[],
): boolean {
  if (!outIds.size) return false;
  if (entry.kind !== "sat") return outIds.has(entry.id);
  const name = entry.name.trim().toLowerCase();
  const emp = empKey(entry.truckNumber);
  return outEntries.some(
    (full) =>
      (full.yard === entry.yard && full.name.trim().toLowerCase() === name) ||
      (emp !== null && empKey(full.truckNumber) === emp) ||
      rosterNamesMatch(full.name, entry.name),
  );
}

export type EffectiveRosterStatusWithOot = Omit<EffectiveRosterStatus, "source"> & {
  /** Trip covers the day (even when Vacation or a stored mark is shown instead). */
  onOutOfTown: boolean;
  source: EffectiveRosterStatus["source"] | "out-of-town";
};

export function effectiveRosterStatusWithOutOfTown(
  entry: Pick<DriverRosterEntry, "name" | "status">,
  vacationNames: readonly string[],
  onOutOfTown: boolean,
): EffectiveRosterStatusWithOot {
  const base = effectiveRosterStatus(entry, vacationNames);
  if (base.onVacation || !onOutOfTown) return { ...base, onOutOfTown };
  const stored = base.storedStatus;
  if (
    stored &&
    stored.trim().toLowerCase() !== "oot" &&
    rosterStatusRemovesFromAvailable(stored)
  ) {
    // Keep a manual FMLA / WC / Sick / … mark; the driver is already out.
    return { ...base, onOutOfTown };
  }
  return {
    status: "oot",
    source: "out-of-town",
    storedStatus: stored,
    onVacation: false,
    onOutOfTown: true,
  };
}

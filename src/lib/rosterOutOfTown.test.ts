import { describe, expect, it } from "vitest";
import {
  addRosterEntry,
  emptyDriverRosterStore,
  type DriverRosterStore,
} from "./driverRoster";
import { computeAvailability } from "./driverDays";
import {
  chicagoFullRosterTally,
  chicagoSatRosterTally,
  liveSheetFromRoster,
  rosterOotNames,
  rosterUnavailableEntries,
} from "./rosterAvailability";
import { addVacationEntry, emptyVacationStore } from "./vacationBoard";
import {
  effectiveRosterStatusWithOutOfTown,
  outOfTownRosterEntriesOnDate,
  outOfTownTripsOnDate,
  type OutOfTownRosterTrip,
} from "./rosterOutOfTown";
import { seedTrips } from "./outOfTown";

type Row = {
  yard?: "burnham" | "rockford" | "pontiac" | "arc" | "zion";
  kind?: "full" | "sat";
  name: string;
  emp?: string | null;
  status?: string | null;
};

function rosterWith(rows: Row[]): DriverRosterStore {
  let store = emptyDriverRosterStore();
  for (const row of rows) {
    store = addRosterEntry(store, {
      kind: row.kind ?? "full",
      yard: row.yard ?? "burnham",
      name: row.name,
      truckNumber: row.emp ?? null,
      status: row.status ?? null,
    }).store;
  }
  return store;
}

function trip(
  driver: string,
  emp: number | null,
  start: string,
  end: string,
  deleted = false,
): OutOfTownRosterTrip {
  return { driver, emp, start, end, ...(deleted ? { deleted: true } : {}) };
}

const names = (entries: { name: string }[]) => entries.map((e) => e.name).sort();

const ROSTER = rosterWith([
  { name: "Wojciech Kubala", emp: "34298" },
  { name: "Reaksmey Yok", emp: "36686", yard: "arc" },
  { name: "Jeffrey Haynes", emp: "37818" },
  { name: "David Smith-Zook", emp: "33124" },
  { name: "John Cannon", emp: "38806" },
  { name: "Working One", emp: "11111" },
  { name: "Rockford Guy", emp: "22222", yard: "rockford" },
]);

describe("Out Of Town trips covering a day", () => {
  const trips = [trip("John Cannon", 38806, "2026-12-20", "2026-12-24")];
  it("includes the start and end days (inclusive) and nothing outside", () => {
    expect(outOfTownTripsOnDate(trips, "2026-12-19")).toHaveLength(0);
    expect(outOfTownTripsOnDate(trips, "2026-12-20")).toHaveLength(1);
    expect(outOfTownTripsOnDate(trips, "2026-12-22")).toHaveLength(1);
    expect(outOfTownTripsOnDate(trips, "2026-12-24")).toHaveLength(1);
    expect(outOfTownTripsOnDate(trips, "2026-12-25")).toHaveLength(0);
  });
  it("ignores soft-deleted trips", () => {
    const gone = [trip("John Cannon", 38806, "2026-12-20", "2026-12-24", true)];
    expect(outOfTownRosterEntriesOnDate(ROSTER, gone, "2026-12-22")).toHaveLength(0);
  });
  it("handles a one-day trip", () => {
    const one = [trip("John Cannon", 38806, "2026-12-21", "2026-12-21")];
    expect(outOfTownRosterEntriesOnDate(ROSTER, one, "2026-12-21")).toHaveLength(1);
    expect(outOfTownRosterEntriesOnDate(ROSTER, one, "2026-12-20")).toHaveLength(0);
    expect(outOfTownRosterEntriesOnDate(ROSTER, one, "2026-12-22")).toHaveLength(0);
  });
});

describe("matching Out Of Town drivers to the Full Roster", () => {
  it("matches by employee number even when the names differ (nicknames)", () => {
    const trips = [
      trip("Wojo Kubala", 34298, "2026-12-18", "2026-12-20"),
      trip("Ricky Yok", 36686, "2026-12-18", "2026-12-20"),
      trip("Jeff Haynes", 37818, "2026-12-18", "2026-12-20"),
      trip("David Zook", 33124, "2026-12-18", "2026-12-20"),
    ];
    expect(names(outOfTownRosterEntriesOnDate(ROSTER, trips, "2026-12-19"))).toEqual([
      "David Smith-Zook",
      "Jeffrey Haynes",
      "Reaksmey Yok",
      "Wojciech Kubala",
    ]);
  });
  it("falls back to the name only when the emp number is missing or not on the roster", () => {
    expect(names(outOfTownRosterEntriesOnDate(ROSTER, [trip("Jeff Haynes", null, "2026-12-18", "2026-12-20")], "2026-12-19"))).toEqual([
      "Jeffrey Haynes",
    ]);
    expect(names(outOfTownRosterEntriesOnDate(ROSTER, [trip("John Cannon", 99999, "2026-12-18", "2026-12-20")], "2026-12-19"))).toEqual([
      "John Cannon",
    ]);
  });
  it("does not guess when a name fits more than one driver", () => {
    const roster = rosterWith([
      { name: "Mike Smith", emp: "1" },
      { name: "Michael Smith", emp: "2", yard: "rockford" },
    ]);
    expect(outOfTownRosterEntriesOnDate(roster, [trip("Mik Smith", null, "2026-12-18", "2026-12-20")], "2026-12-19")).toHaveLength(0);
  });
  it("leaves trips for drivers who are not on the roster unmatched", () => {
    expect(outOfTownRosterEntriesOnDate(ROSTER, [trip("Nobody Here", 55555, "2026-12-18", "2026-12-20")], "2026-12-19")).toHaveLength(0);
  });
  it("matches the real seed trips that are out now or coming up to a roster by emp number", () => {
    const seed = seedTrips();
    const hits = outOfTownRosterEntriesOnDate(ROSTER, seed, "2026-12-19");
    expect(names(hits)).toEqual(["David Smith-Zook", "Jeffrey Haynes", "John Cannon"]);
  });
});

describe("effective Full Roster status with Out Of Town", () => {
  const e = (status: string | null) => ({ name: "John Cannon", status });
  it("shows OOT when the stored mark is empty", () => {
    const r = effectiveRosterStatusWithOutOfTown(e(null), [], true);
    expect(r.status).toBe("oot");
    expect(r.source).toBe("out-of-town");
  });
  it("keeps a stored manual mark such as WC or Sick", () => {
    expect(effectiveRosterStatusWithOutOfTown(e("wc"), [], true).status).toBe("wc");
    expect(effectiveRosterStatusWithOutOfTown(e("sick"), [], true).source).toBe("manual");
  });
  it("lets Vacation win, like it already wins over stored marks", () => {
    const r = effectiveRosterStatusWithOutOfTown(e(null), ["John Cannon"], true);
    expect(r.status).toBe("vac");
    expect(r.onOutOfTown).toBe(true);
  });
  it("changes nothing when no trip covers the day", () => {
    expect(effectiveRosterStatusWithOutOfTown(e(null), [], false).status).toBeNull();
    expect(effectiveRosterStatusWithOutOfTown(e("fmla"), [], false).status).toBe("fmla");
  });
});

describe("availability impact", () => {
  const trips = [
    trip("Wojo Kubala", 34298, "2026-12-18", "2026-12-20"),
    trip("John Cannon", 38806, "2026-12-20", "2026-12-24"),
  ];
  const vacation = emptyVacationStore();

  it("Full Roster tally subtracts drivers out of town that day", () => {
    expect(chicagoFullRosterTally(ROSTER, vacation, "2026-12-19")).toEqual({ hired: 7, unavailable: 0, available: 7 });
    expect(chicagoFullRosterTally(ROSTER, vacation, "2026-12-19", trips)).toEqual({ hired: 7, unavailable: 1, available: 6 });
    expect(chicagoFullRosterTally(ROSTER, vacation, "2026-12-20", trips)).toEqual({ hired: 7, unavailable: 2, available: 5 });
  });

  it("trip ended -> no longer forced OOT", () => {
    expect(chicagoFullRosterTally(ROSTER, vacation, "2026-12-21", trips).unavailable).toBe(1);
    expect(chicagoFullRosterTally(ROSTER, vacation, "2026-12-24", trips).unavailable).toBe(1);
    expect(chicagoFullRosterTally(ROSTER, vacation, "2026-12-25", trips).unavailable).toBe(0);
    expect(rosterOotNames(ROSTER, trips, "2026-12-25")).toEqual([]);
  });

  it("Today live sheet lowers the base and lists the roster names under Out of town", () => {
    // Weekday (Friday) so the Full Roster base is used.
    const live = liveSheetFromRoster({
      roster: ROSTER,
      vacation,
      date: "2026-12-18",
      offs: [],
      saturdayUsesWeekdayBase: true,
      outOfTown: trips,
    });
    expect(live.base).toBe(6);
    expect(live.ootNames).toEqual(["Wojciech Kubala"]);
    expect(computeAvailability(live, "2026-12-18").available).toBe(6);
    const before = liveSheetFromRoster({
      roster: ROSTER,
      vacation,
      date: "2026-12-18",
      offs: [],
      saturdayUsesWeekdayBase: true,
    });
    expect(before.base).toBe(7);
    expect(before.ootNames).toEqual([]);
  });

  it("does not double count a driver already stored as OOT, and keeps stored OOT names", () => {
    const roster = rosterWith([
      { name: "John Cannon", emp: "38806", status: "oot" },
      { name: "Glen Barker", emp: "2521", status: "oot" },
      { name: "Working One", emp: "11111" },
    ]);
    const live = liveSheetFromRoster({
      roster,
      vacation,
      date: "2026-12-21",
      offs: [],
      saturdayUsesWeekdayBase: true,
      outOfTown: trips,
    });
    expect(live.base).toBe(1);
    expect(live.ootNames).toEqual(["Glen Barker", "John Cannon"]);
  });

  it("a stored WC mark stays WC in the unavailable list but the driver is still out", () => {
    const roster = rosterWith([
      { name: "John Cannon", emp: "38806", status: "wc" },
      { name: "Working One", emp: "11111" },
    ]);
    const unavailable = rosterUnavailableEntries(roster, vacation, "2026-12-21", { outOfTown: trips });
    expect(unavailable.map((e) => [e.name, e.status])).toEqual([["John Cannon", "wc"]]);
  });

  it("Vacation still wins over Out Of Town and counts once", () => {
    let vac = emptyVacationStore();
    vac = addVacationEntry(vac, "2026-12-20", "John Cannon", { yard: "chicago" }).store;
    const unavailable = rosterUnavailableEntries(ROSTER, vac, "2026-12-21", { outOfTown: trips });
    expect(unavailable.map((e) => [e.name, e.status])).toEqual([["John Cannon", "vac"]]);
    expect(chicagoFullRosterTally(ROSTER, vac, "2026-12-21", trips).unavailable).toBe(1);
  });

  it("Saturday: Sat Roster follows the Full Roster driver's Out Of Town trip", () => {
    const roster = rosterWith([
      { name: "Wojciech Kubala", emp: "34298" },
      { name: "Working One", emp: "11111" },
      { kind: "sat", name: "Wojciech Kubala", emp: "34298" },
      { kind: "sat", name: "Working One", emp: "11111" },
    ]);
    // 2026-12-19 is a Saturday.
    expect(chicagoSatRosterTally(roster, vacation, "2026-12-19")).toEqual({ hired: 2, unavailable: 0, available: 2 });
    expect(chicagoSatRosterTally(roster, vacation, "2026-12-19", trips)).toEqual({ hired: 2, unavailable: 1, available: 1 });
    const live = liveSheetFromRoster({
      roster,
      vacation,
      date: "2026-12-19",
      offs: [],
      saturdayUsesWeekdayBase: false,
      outOfTown: trips,
    });
    expect(live.base).toBe(1);
  });

  it("never writes the roster: input store is unchanged", () => {
    const before = JSON.stringify(ROSTER);
    chicagoFullRosterTally(ROSTER, vacation, "2026-12-20", trips);
    liveSheetFromRoster({ roster: ROSTER, vacation, date: "2026-12-20", offs: [], saturdayUsesWeekdayBase: true, outOfTown: trips });
    expect(JSON.stringify(ROSTER)).toBe(before);
  });
});

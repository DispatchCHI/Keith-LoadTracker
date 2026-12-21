import { describe, expect, it } from "vitest";
import { vacationDaysLeftForDriver } from "./driverVacation";
import { makeRosterNameResolver, nameBelongsToDriver, rosterNamesMatch } from "./rosterVacation";

/** Active Full Roster names from the live snapshot (2026-12-21), shortened to the relevant drivers plus look-alikes. */
const ACTIVE = [
  "Adam Erickson",
  "Adam Hernandez",
  "Augustin Baca Guzman",
  "Bill Sinks",
  "Bill Vrtis",
  "Brandon Smith",
  "Dan Kasprzycki",
  "David Smith-Zook",
  "Gerald Orr",
  "Jazhiel Maciel",
  "Jonaton Garcia",
  "Juan Alvarez",
  "Juan Garcia (Yogi)",
  "Juan Gonzalez",
  "Laurentino Mendoza",
  "Leslie Erickson",
  "Mario Mendoza",
  "Michael Schroeder",
  "Patrick Baxter",
  "Patrick Hochstein",
  "Reaksmey Yok",
  "Sergio Valadez",
  "Stephen Miller",
  "Steve Skiniotes",
  "Terry Miller",
  "Timothy Fields",
  "Wayne Smith",
  "Wojciech Kubala",
  "Zachary Valadez",
];

/** Gone-list names that must never be pulled onto a different active driver. */
const GONE_DISTINCT = [
  "Jim Schroeder",
  "Mark Kubala",
  "Michael Smith",
  "Bob Renfrow",
  "Carlos Estrada",
  "Doug Lautwein",
  "Virgil Ryan",
];

const CONFIRMED: [string, string][] = [
  ["Pat Baxter", "Patrick Baxter"],
  ["Les Erickson", "Leslie Erickson"],
  ["Wojo Kubala", "Wojciech Kubala"],
  ["Jerry Orr", "Gerald Orr"],
  ["Jonathan Garcia", "Jonaton Garcia"],
  ["Yogi Garcia", "Juan Garcia (Yogi)"],
  ["Tim Fields", "Timothy Fields"],
  ["Zach Valadez", "Zachary Valadez"],
  ["Dave zook", "David Smith-Zook"],
  ["Tino Mendoza", "Laurentino Mendoza"],
  ["Steve Miller", "Stephen Miller"],
  ["Jay Maciel", "Jazhiel Maciel"],
  ["Ricky Yok", "Reaksmey Yok"],
  ["Shakey Sinks", "Bill Sinks"],
  ["Austin baca Guzman", "Augustin Baca Guzman"],
  ["Mickey Schroeder", "Michael Schroeder"],
  ["Adam Hochstein", "Patrick Hochstein"],
  ["Adam Hochsetin", "Patrick Hochstein"],
];

describe("1.1.91 Vacation board nickname / alias matching", () => {
  const resolve = makeRosterNameResolver(ACTIVE);

  it.each(CONFIRMED)("resolves %s to %s", (board, driver) => {
    expect(resolve(board)).toBe(driver);
    expect(rosterNamesMatch(board, driver)).toBe(true);
    expect(nameBelongsToDriver(board, driver, resolve)).toBe(true);
    // ...and to no other active driver.
    for (const other of ACTIVE) {
      if (other !== driver) expect(rosterNamesMatch(board, other)).toBe(false);
    }
  });

  it("also matches spelling variants of the confirmed nicknames", () => {
    expect(resolve("Micky Schroeder")).toBe("Michael Schroeder");
    expect(resolve("Gerry Orr")).toBe("Gerald Orr");
    expect(resolve("Zack Valadez")).toBe("Zachary Valadez");
    expect(resolve("Wojo Kubla")).toBe("Wojciech Kubala");
    // Same employee # (33124) as David Smith-Zook: gone as "David Zook", rehired.
    expect(resolve("David Zook")).toBe("David Smith-Zook");
  });

  it("keeps every active roster name resolving to itself", () => {
    for (const name of ACTIVE) expect(resolve(name)).toBe(name);
  });

  it("does not match distinct drivers", () => {
    expect(rosterNamesMatch("Jim Schroeder", "Michael Schroeder")).toBe(false);
    expect(rosterNamesMatch("Mickey Schroeder", "Jim Schroeder")).toBe(false);
    expect(resolve("Jim Schroeder")).toBeNull();
    expect(resolve("Mark Kubala")).toBeNull();
    expect(rosterNamesMatch("Mark Kubala", "Wojciech Kubala")).toBe(false);
    expect(rosterNamesMatch("Mario Mendoza", "Laurentino Mendoza")).toBe(false);
    expect(rosterNamesMatch("Adam Erickson", "Leslie Erickson")).toBe(false);
    expect(rosterNamesMatch("Les Erickson", "Adam Erickson")).toBe(false);
    expect(rosterNamesMatch("Sergio Valadez", "Zachary Valadez")).toBe(false);
    expect(rosterNamesMatch("Terry Miller", "Stephen Miller")).toBe(false);
    expect(rosterNamesMatch("Steve Skiniotes", "Stephen Miller")).toBe(false);
    expect(rosterNamesMatch("Jonaton Garcia", "Juan Garcia (Yogi)")).toBe(false);
    expect(rosterNamesMatch("Yogi Garcia", "Jonaton Garcia")).toBe(false);
    expect(rosterNamesMatch("Adam Hochstein", "Adam Erickson")).toBe(false);
    expect(rosterNamesMatch("Adam Hochstein", "Adam Hernandez")).toBe(false);
    // Leading half of a hyphenated surname is not enough.
    expect(rosterNamesMatch("David Smith", "David Smith-Zook")).toBe(false);
    expect(rosterNamesMatch("Wayne Smith", "David Smith-Zook")).toBe(false);
    expect(rosterNamesMatch("Smith-Jones", "Smith-Zook")).toBe(false);
    for (const gone of GONE_DISTINCT) expect(resolve(gone)).toBeNull();
  });

  it("only uses a parenthetical nickname when the surname matches", () => {
    expect(rosterNamesMatch("Yogi Garcia", "Juan Garcia (Yogi)")).toBe(true);
    expect(rosterNamesMatch("Juan Garcia", "Juan Garcia (Yogi)")).toBe(true);
    expect(rosterNamesMatch("Yogi Alvarez", "Juan Garcia (Yogi)")).toBe(false);
    // Single-letter parentheticals are not nicknames.
    expect(rosterNamesMatch("G Smith", "Greg (G) Cellarius")).toBe(false);
  });

  it("keeps generational suffixes distinct with the new nicknames", () => {
    expect(rosterNamesMatch("Pat Jones Jr", "Patrick Jones")).toBe(false);
    expect(rosterNamesMatch("Pat Jones Jr", "Patrick Jones Jr")).toBe(true);
  });

  it("deducts nickname vacation weeks inside the driver's anniversary year", () => {
    const entries = [
      { name: "Pat Baxter", weekOf: "2026-03-01" },
      { name: "Pat Baxter", weekOf: "2026-04-05" },
      { name: "Pat Baxter", weekOf: "2026-06-07" },
      { name: "Pat Baxter", weekOf: "2026-08-16" },
      { name: "Jim Schroeder", weekOf: "2026-09-06" },
    ];
    const pat = vacationDaysLeftForDriver({
      name: "Patrick Baxter",
      hireDate: "2006-03-01",
      asOf: "2026-12-21",
      entries,
      resolveName: resolve,
    });
    expect(pat.periodStart).toBe("2026-03-01");
    expect(pat.grantedDays).toBe(20);
    expect(pat.usedDays).toBe(20);
    expect(pat.left).toBe(0);

    const mickey = vacationDaysLeftForDriver({
      name: "Michael Schroeder",
      hireDate: "2016-08-29",
      asOf: "2026-12-21",
      entries: [
        { name: "Mickey Schroeder", weekOf: "2026-09-06" },
        { name: "Jim Schroeder", weekOf: "2026-09-13" },
      ],
      resolveName: resolve,
    });
    expect(mickey.usedDays).toBe(5);

    const zook = vacationDaysLeftForDriver({
      name: "David Smith-Zook",
      hireDate: "2024-05-28",
      asOf: "2026-12-21",
      entries: [{ name: "Dave zook", weekOf: "2026-08-09" }],
      resolveName: resolve,
    });
    expect(zook.usedDays).toBe(5);
    expect(zook.left).toBe(0);
  });
});

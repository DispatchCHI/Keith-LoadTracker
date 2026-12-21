import { describe, expect, it } from "vitest";
import { vacationDaysLeftForDriver, vacationWeeksForCompletedYears } from "./driverVacation";

const AS_OF = "2026-11-10";

function entry(
  name: string,
  weekOf: string,
  note = "",
  startOn: string | null = null,
  endOn: string | null = null,
) {
  return { name, weekOf, startOn, endOn, note };
}

describe("driver vacation weeks", () => {
  it("follows completed years: 0 / 1 / 2 / 3 / 4 weeks", () => {
    expect(vacationWeeksForCompletedYears(0)).toBe(0);
    expect(vacationWeeksForCompletedYears(0.9)).toBe(0);
    expect(vacationWeeksForCompletedYears(1)).toBe(1);
    expect(vacationWeeksForCompletedYears(2)).toBe(1);
    expect(vacationWeeksForCompletedYears(3)).toBe(2);
    expect(vacationWeeksForCompletedYears(8)).toBe(2);
    expect(vacationWeeksForCompletedYears(9)).toBe(3);
    expect(vacationWeeksForCompletedYears(14)).toBe(3);
    expect(vacationWeeksForCompletedYears(15)).toBe(4);
    expect(vacationWeeksForCompletedYears(27)).toBe(4);
  });
});

describe("vacation days left", () => {
  it("is 0 weeks before the first anniversary and 1 week on it", () => {
    const before = vacationDaysLeftForDriver({
      name: "New Driver",
      hireDate: "2025-11-11",
      asOf: AS_OF,
    });
    expect(before).toMatchObject({ known: true, years: 0, weeks: 0, grantedDays: 0, left: 0 });
    const onDay = vacationDaysLeftForDriver({
      name: "New Driver",
      hireDate: "2025-11-10",
      asOf: AS_OF,
    });
    expect(onDay).toMatchObject({ years: 1, weeks: 1, grantedDays: 5, usedDays: 0, left: 5 });
  });

  it("steps up at 3, 9, and 15 completed years", () => {
    expect(
      vacationDaysLeftForDriver({ name: "A", hireDate: "2023-11-10", asOf: AS_OF }).grantedDays,
    ).toBe(10);
    expect(
      vacationDaysLeftForDriver({ name: "A", hireDate: "2017-11-10", asOf: AS_OF }).grantedDays,
    ).toBe(15);
    expect(
      vacationDaysLeftForDriver({ name: "A", hireDate: "2011-11-10", asOf: AS_OF }).grantedDays,
    ).toBe(20);
  });

  it("spends a normal week, a paid-out week, and a single weekday", () => {
    const normal = vacationDaysLeftForDriver({
      name: "Samuel Feliciano",
      hireDate: "2025-11-10",
      asOf: AS_OF,
      entries: [entry("Samuel Feliciano", "2026-11-15")],
    });
    expect(normal.usedDays).toBe(5);
    expect(normal.left).toBe(0);

    const paid = vacationDaysLeftForDriver({
      name: "Samuel Feliciano",
      hireDate: "2023-11-10",
      asOf: AS_OF,
      entries: [entry("Samuel Feliciano", "2026-11-15", "paid out")],
    });
    expect(paid.grantedDays).toBe(10);
    expect(paid.usedDays).toBe(5);
    expect(paid.left).toBe(5);

    const oneDay = vacationDaysLeftForDriver({
      name: "Samuel Feliciano",
      hireDate: "2025-11-10",
      asOf: AS_OF,
      entries: [entry("Samuel Feliciano", "2026-11-15", "", "2026-11-16", "2026-11-16")],
    });
    expect(oneDay.usedDays).toBe(1);
    expect(oneDay.left).toBe(4);
  });

  it("counts a Vacation Day that is not already on the board", () => {
    const tally = vacationDaysLeftForDriver({
      name: "Samuel Feliciano",
      hireDate: "2025-11-10",
      asOf: AS_OF,
      entries: [entry("Samuel Feliciano", "2026-11-15", "", "2026-11-16", "2026-11-16")],
      logRows: [{ name: "Samuel Feliciano", start: "2026-11-16", end: null, reason: "Vacation Day" }, { name: "Samuel Feliciano", start: "2026-11-17", end: null, reason: "Vacation Day" }],
    });
    expect(tally.usedDays).toBe(2);
    expect(tally.left).toBe(3);
  });

  it("shows unknown instead of zero when the hire date is missing", () => {
    const tally = vacationDaysLeftForDriver({
      name: "Samuel Feliciano",
      hireDate: null,
      asOf: AS_OF,
      entries: [entry("Samuel Feliciano", "2026-11-15", "paid out")],
    });
    expect(tally.known).toBe(false);
    expect(tally.left).toBeNull();
  });
});

import { vacationAnniversaryYear, vacationLeftTitle } from "./driverVacation";

describe("1.1.90 anniversary vacation year", () => {
  const hired = "2018-06-15";
  const entries = [
    entry("Ann Lee", "2026-08-02"), // Aug 2-8 2026 week, 5 weekdays
    entry("Ann Lee", "2026-12-27"), // Dec 27 2026 - Jan 2 2027, spans New Year (5 weekdays)
    entry("Ann Lee", "2026-03-01"), // before the 2026 anniversary: prior vacation year
    entry("Ann Lee", "2027-07-04"), // after the 2027 anniversary
  ];
  const used = (asOf: string, hireDate = hired) =>
    vacationDaysLeftForDriver({ name: "Ann Lee", hireDate, asOf, entries });

  it("runs anniversary to anniversary", () => {
    expect(vacationAnniversaryYear(hired, "2026-12-21")).toEqual({ start: "2026-06-15", end: "2027-06-15" });
    expect(vacationAnniversaryYear(hired, "2027-01-04")).toEqual({ start: "2026-06-15", end: "2027-06-15" });
    expect(vacationAnniversaryYear(hired, "2027-06-14")).toEqual({ start: "2026-06-15", end: "2027-06-15" });
    expect(vacationAnniversaryYear(hired, "2027-06-15")).toEqual({ start: "2027-06-15", end: "2028-06-15" });
  });

  it("keeps vacation taken after the 2026 anniversary counted on Jan 4 2027", () => {
    const dec = used("2026-12-21");
    expect(dec.usedDays).toBe(10);
    const jan = used("2027-01-04");
    expect(jan.usedDays).toBe(10);
    expect(jan.grantedDays).toBe(10);
    expect(jan.left).toBe(0);
  });

  it("resets used days and steps up the allowance on the 2027 anniversary", () => {
    const before = used("2027-06-14");
    expect(before.usedDays).toBe(10);
    const on = used("2027-06-15");
    expect(on.years).toBe(9);
    expect(on.grantedDays).toBe(15);
    expect(on.usedDays).toBe(5);
    expect(on.left).toBe(10);
  });

  it("keeps a vacation week spanning New Year whole in one anniversary year", () => {
    const only = [entry("Ann Lee", "2026-12-27")];
    for (const asOf of ["2026-12-28", "2027-01-04", "2027-06-14"]) {
      expect(
        vacationDaysLeftForDriver({ name: "Ann Lee", hireDate: hired, asOf, entries: only }).usedDays,
      ).toBe(5);
    }
    expect(
      vacationDaysLeftForDriver({ name: "Ann Lee", hireDate: hired, asOf: "2027-06-15", entries: only }).usedDays,
    ).toBe(0);
  });

  it("filters Call-Off log Vacation Day rows and Today vacation marks by the anniversary year", () => {
    const t = vacationDaysLeftForDriver({
      name: "Ann Lee",
      hireDate: hired,
      asOf: "2027-01-04",
      logRows: [
        { name: "Ann Lee", start: "2026-09-10", end: null, reason: "Vacation Day" },
        { name: "Ann Lee", start: "2026-02-10", end: null, reason: "Vacation Day" },
        { name: "Ann Lee", start: "2027-02-10", end: null, reason: "Vacation Day" },
      ],
      manuals: {
        "2026-10-12": [{ name: "Ann Lee", kind: "vacation" }],
        "2026-04-12": [{ name: "Ann Lee", kind: "vacation" }],
      },
    });
    expect(t.usedDays).toBe(3);
  });

  it("splits a week that crosses the anniversary", () => {
    // Jun 15 2027 is a Tuesday. Week Sun Jun 13 - Sat Jun 19 2027: Mon before, Tue-Fri after.
    const wk = [entry("Ann Lee", "2027-06-13")];
    expect(vacationDaysLeftForDriver({ name: "Ann Lee", hireDate: hired, asOf: "2027-06-14", entries: wk }).usedDays).toBe(1);
    expect(vacationDaysLeftForDriver({ name: "Ann Lee", hireDate: hired, asOf: "2027-06-16", entries: wk }).usedDays).toBe(4);
  });

  it("handles a Feb 29 hire date", () => {
    const leap = "2020-02-29";
    expect(vacationAnniversaryYear(leap, "2026-12-21")).toEqual({ start: "2026-03-01", end: "2027-03-01" });
    expect(vacationAnniversaryYear(leap, "2027-02-28")).toEqual({ start: "2026-03-01", end: "2027-03-01" });
    expect(vacationAnniversaryYear(leap, "2027-03-01")).toEqual({ start: "2027-03-01", end: "2028-02-29" });
    expect(vacationAnniversaryYear(leap, "2028-02-28")).toEqual({ start: "2027-03-01", end: "2028-02-29" });
    expect(vacationAnniversaryYear(leap, "2028-02-29")).toEqual({ start: "2028-02-29", end: "2029-03-01" });
    const feb = [
      entry("Ann Lee", "2027-02-21"), // Feb 21-27 2027, still in the 2026 anniversary year
      entry("Ann Lee", "2026-02-15"), // Feb 2026, prior vacation year
    ];
    const before = vacationDaysLeftForDriver({ name: "Ann Lee", hireDate: leap, asOf: "2027-02-28", entries: feb });
    expect(before.usedDays).toBe(5);
    const after = vacationDaysLeftForDriver({ name: "Ann Lee", hireDate: leap, asOf: "2027-03-01", entries: feb });
    expect(after.usedDays).toBe(0);
  });

  it("labels Vac Left with the anniversary year", () => {
    const t = used("2027-01-04");
    expect(vacationLeftTitle(t)).toContain(
      "Vacation days left this anniversary year (Jun 15, 2026 – Jun 14, 2027): 10 of 10 used",
    );
    expect(vacationLeftTitle({ ...t, known: false })).toBe("No start date — vacation days can't be calculated.");
  });
});

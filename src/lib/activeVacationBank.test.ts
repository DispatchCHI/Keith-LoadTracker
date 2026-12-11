import { describe, expect, it } from "vitest";
import {
  activeVacationBankYear,
  addVacationDay,
  boardForYear,
  ensureDispatchVacationSeed,
  latestOpenedVacationBankYear,
  seedBoard,
  type DispatchPerson,
  type DispatchStore,
} from "./saturdayCrew";

const TODAY = "2026-12-11";

function seededStore(): DispatchStore {
  return ensureDispatchVacationSeed({ version: 1, years: {} });
}

function withDays(store: DispatchStore, year: number, person: DispatchPerson, dates: string[]): DispatchStore {
  let board = boardForYear(store, year);
  for (const date of dates) board = addVacationDay(board, person, date);
  return { ...store, years: { ...store.years, [String(year)]: board } };
}

function reader(store: DispatchStore) {
  return (year: number) => boardForYear(store, year);
}

describe("activeVacationBankYear", () => {
  it("moves Keith to 2026 (15 days) once his 2025 bank is used up", () => {
    // Keith 2025 bank = 2 weeks = 10 days. Seed has 7; add 3 more to use it up.
    const store = withDays(seededStore(), 2025, "keith", ["2026-09-10", "2026-09-11", "2026-10-02"]);
    const boardFor = reader(store);
    expect(activeVacationBankYear("keith", TODAY, boardFor)).toBe(2026);
    expect(boardFor(2026).vacations.filter((use) => use.person === "keith")).toHaveLength(0);
  });

  it("keeps Tim on 2025 while he has a 2025 day left, then moves him to 2026", () => {
    // Tim 2025 bank = 3 weeks = 15 days. Seed has 12.
    let store = withDays(seededStore(), 2025, "tim", ["2026-10-09", "2026-10-16"]);
    expect(activeVacationBankYear("tim", TODAY, reader(store))).toBe(2025);
    store = withDays(store, 2025, "tim", ["2026-11-06"]);
    expect(activeVacationBankYear("tim", TODAY, reader(store))).toBe(2026);
  });

  it("keeps Mike on 2026 because his 2027 bank has not opened", () => {
    const store = seededStore();
    expect(activeVacationBankYear("mike", TODAY, reader(store))).toBe(2026);
    expect(latestOpenedVacationBankYear("mike", TODAY, reader(store))).toBe(2026);
  });

  it("does not move to a bank whose anniversary has not opened yet", () => {
    const store = withDays(seededStore(), 2025, "keith", ["2026-09-10", "2026-09-11", "2026-10-02"]);
    expect(activeVacationBankYear("keith", "2026-05-11", reader(store))).toBe(2025);
    expect(activeVacationBankYear("keith", "2026-05-12", reader(store))).toBe(2026);
  });

  it("shows the latest opened bank when every opened bank is used up", () => {
    let store = withDays(seededStore(), 2025, "keith", ["2026-09-10", "2026-09-11", "2026-10-02"]);
    const days2026 = Array.from({ length: 15 }, (_, i) => `2026-06-${String(i + 1).padStart(2, "0")}`);
    store = withDays(store, 2026, "keith", days2026);
    expect(activeVacationBankYear("keith", TODAY, reader(store))).toBe(2026);
    // 2027 opens on Keith's 2027-05-12 anniversary.
    expect(activeVacationBankYear("keith", "2027-05-12", reader(store))).toBe(2027);
  });

  it("skips a used-up middle bank to the next opened bank with days left", () => {
    let store = withDays(seededStore(), 2025, "keith", ["2026-09-10", "2026-09-11", "2026-10-02"]);
    const days2026 = Array.from({ length: 15 }, (_, i) => `2026-06-${String(i + 1).padStart(2, "0")}`);
    store = withDays(store, 2026, "keith", days2026);
    store = { ...store, years: { ...store.years, "2027": seedBoard(2027) } };
    expect(activeVacationBankYear("keith", "2027-06-01", reader(store))).toBe(2027);
  });

  it("leaves earlier bank data untouched", () => {
    const before = seededStore();
    const snapshot = JSON.stringify(before.years["2025"]);
    activeVacationBankYear("keith", TODAY, reader(before));
    activeVacationBankYear("tim", TODAY, reader(before));
    expect(JSON.stringify(before.years["2025"])).toBe(snapshot);
  });
});

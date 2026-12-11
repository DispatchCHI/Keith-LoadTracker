import { describe, expect, it } from "vitest";
import { pickupPieSlices, yearMonthlySeries } from "./analytics";
import type { Load } from "../types";
import type { RankRow } from "./totals";

function load(date: string, i = 0): Load {
  return {
    id: `${date}-${i}`,
    truck: "1",
    pickup: "Arc",
    commodity: "Trash (MSW)",
    destination: "Rockford",
    stationId: "arc",
    date,
    createdAt: `${date}T12:00:00.000Z`,
    updatedAt: `${date}T12:00:00.000Z`,
  };
}

function many(date: string, n: number): Load[] {
  return Array.from({ length: n }, (_, i) => load(date, i));
}

function row(label: string, count: number): RankRow {
  return { key: label.toLowerCase(), label, count, trashCount: count };
}

describe("yearMonthlySeries", () => {
  it("totals each month, marks the current month partial, and leaves unlogged months null", () => {
    const loads = [
      ...many("2026-09-10", 3),
      ...many("2026-10-01", 2),
      ...many("2026-12-11", 1),
      ...many("2026-12-12", 5), // after today: ignored
      load("0005-11-28"),
    ];
    const s = yearMonthlySeries(loads, "2026-12-11");
    expect(s.year).toBe(2026);
    expect(s.priorYear).toBe(2025);
    expect(s.months).toHaveLength(12);
    expect(s.months.slice(0, 8).every((m) => m.current === null)).toBe(true);
    expect(s.months[8].current).toBe(3);
    expect(s.months[9].current).toBe(2);
    expect(s.months[10].current).toBeNull();
    expect(s.months[11]).toMatchObject({ current: 1, partial: true });
    expect(s.firstMonth).toBe(9);
    expect(s.ytd).toBe(6);
    expect(s.hasPrior).toBe(false);
    expect(s.priorYtd).toBe(0);
  });

  it("lines up last year by month and compares YTD through the same date", () => {
    const loads = [
      ...many("2025-01-15", 4),
      ...many("2025-12-05", 2),
      ...many("2025-12-20", 3),
      ...many("2026-01-10", 5),
      ...many("2026-12-01", 1),
    ];
    const s = yearMonthlySeries(loads, "2026-12-11");
    expect(s.hasPrior).toBe(true);
    expect(s.firstPriorMonth).toBe(1);
    expect(s.months[0]).toMatchObject({ current: 5, prior: 4 });
    expect(s.months[11].prior).toBe(5);
    expect(s.ytd).toBe(6);
    expect(s.priorYtd).toBe(6);
  });
});

describe("pickupPieSlices options", () => {
  const rows = Array.from({ length: 12 }, (_, i) => row(`Site ${i + 1}`, 100 - i * 5));

  it("keeps the top 8 and folds the rest into Other", () => {
    const slices = pickupPieSlices(rows, { maxNamed: 8, colors: ["#111"], otherColor: "#999" });
    expect(slices).toHaveLength(9);
    expect(slices[8]).toMatchObject({ key: "other", label: "Other", color: "#999" });
    expect(slices[8].count).toBe(rows.slice(8).reduce((sum, r) => sum + r.count, 0));
    expect(slices.reduce((sum, s) => sum + s.pct, 0)).toBe(100);
  });

  it("keeps the top 10 when asked", () => {
    const slices = pickupPieSlices(rows, { maxNamed: 10 });
    expect(slices).toHaveLength(11);
    expect(slices[10].key).toBe("other");
  });

  it("keeps the old 6-slice default", () => {
    expect(pickupPieSlices(rows)).toHaveLength(7);
  });
});

describe("formatSharePct", () => {
  it("shows whole percents at 1% and up, one decimal under 1%, and <0.1% for the tiniest", async () => {
    const { formatSharePct } = await import("../components/AnalyticsCharts");
    expect(formatSharePct(0.1208)).toBe("12%");
    expect(formatSharePct(0.0211)).toBe("2%");
    expect(formatSharePct(0.0072)).toBe("0.7%");
    expect(formatSharePct(0.0037)).toBe("0.4%");
    expect(formatSharePct(0.0004)).toBe("<0.1%");
  });
});

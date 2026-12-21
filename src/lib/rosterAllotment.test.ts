import { describe, expect, it } from "vitest";
import type { CallOffLogEntry } from "./callOffLog";
import {
  allotmentForName,
  allotmentKindFromReason,
  yearlyAllotmentUses,
} from "./rosterAllotment";

function log(
  name: string,
  start: string,
  reason: string,
  end: string | null = null,
): CallOffLogEntry {
  return {
    id: `${name}-${start}-${reason}`,
    name,
    start,
    end,
    reason,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("allotmentKindFromReason", () => {
  it("classifies P-Day, Call Off, and Ok'd Off", () => {
    expect(allotmentKindFromReason("P-Day")).toBe("p-day");
    expect(allotmentKindFromReason("Call Off")).toBe("call-off");
    expect(allotmentKindFromReason("ok'd off")).toBe("okd-off");
    expect(allotmentKindFromReason("Ok'd Off")).toBe("okd-off");
    expect(allotmentKindFromReason("Vacation Day")).toBeNull();
    expect(allotmentKindFromReason("FMLA Day")).toBeNull();
    expect(allotmentKindFromReason("NCNS")).toBeNull();
    expect(allotmentKindFromReason("Late/Early")).toBeNull();
  });
});

describe("yearly allotment", () => {
  it("starts every driver at 5 P-Days and 6 call-offs", () => {
    const tally = allotmentForName("Dave Vanderbilt", []);
    expect(tally).toEqual({
      pDayUsed: 0,
      callOffUsed: 0,
      okdOffUsed: 0,
      pDayLeft: 5,
      callOffLeft: 6,
    });
  });

  it("deducts a Today P-Day and a Call-off log day, once", () => {
    const uses = yearlyAllotmentUses(
      [log("Dave Vanderbilt", "2026-03-02", "P-Day")],
      {
        "2026-03-02": [{ name: "Dave Vanderbilt", kind: "p-day" }],
        "2026-04-10": [{ name: "Dave Vanderbilt", kind: "call-off" }],
      },
      2026,
    );
    const tally = allotmentForName("Dave Vanderbilt", uses);
    expect(tally.pDayUsed).toBe(1);
    expect(tally.callOffUsed).toBe(1);
    expect(tally.pDayLeft).toBe(4);
    expect(tally.callOffLeft).toBe(5);
  });

  it("counts each day in a through-date range in the current year", () => {
    const uses = yearlyAllotmentUses(
      [log("James Carter", "2025-12-31", "Call Off", "2026-01-02")],
      {},
      2026,
    );
    expect(allotmentForName("James Carter", uses).callOffUsed).toBe(2);
  });

  it("counts Ok'd Off for the year without spending P-Day / Call-off banks", () => {
    const uses = yearlyAllotmentUses(
      [
        log("Kevin Bray", "2026-02-01", "ok'd off"),
        log("Kevin Bray", "2026-03-15", "Ok'd Off"),
        log("Kevin Bray", "2025-11-01", "P-Day"),
      ],
      {
        "2025-12-01": [{ name: "Kevin Bray", kind: "call-off" }],
        "2026-04-01": [{ name: "Kevin Bray", kind: "okd-off" }],
      },
      2026,
    );
    expect(allotmentForName("Kevin Bray", uses)).toEqual({
      pDayUsed: 0,
      callOffUsed: 0,
      okdOffUsed: 3,
      pDayLeft: 5,
      callOffLeft: 6,
    });
  });
});

import {
  allotmentUsesAsOf,
  callOffCountsAsOf,
  callOffWindowStart,
  oneYearBefore,
} from "./rosterAllotment";

describe("1.1.90 allotment windows", () => {
  const rows = [
    log("Ann Lee", "2026-02-10", "P-Day"),
    log("Ann Lee", "2026-03-03", "ok'd off"),
    log("Ann Lee", "2026-01-02", "Call Off"),
    log("Ann Lee", "2026-11-20", "Call Off"),
    log("Ann Lee", "2026-12-15", "Call Off"),
  ];
  const manuals = {
    "2026-10-05": [{ name: "Ann Lee", kind: "call-off" as const }],
    "2026-05-01": [{ name: "Ann Lee", kind: "p-day" as const }],
  };

  it("on Dec 21 2026 matches the calendar-year counts", () => {
    const t = allotmentForName("Ann Lee", allotmentUsesAsOf(rows, manuals, "2026-12-21"));
    expect(t).toEqual({ pDayUsed: 2, callOffUsed: 4, okdOffUsed: 1, pDayLeft: 3, callOffLeft: 2 });
  });

  it("Jan 1 2027 resets P-days to 5 and OK'd Off to 0 but keeps 2026 call-offs in the rolling year", () => {
    const t = allotmentForName("Ann Lee", allotmentUsesAsOf(rows, manuals, "2027-01-01"));
    expect(t.pDayLeft).toBe(5);
    expect(t.okdOffUsed).toBe(0);
    expect(t.callOffUsed).toBe(4);
    expect(t.callOffLeft).toBe(2);
  });

  it("drops a call-off on its 1-year mark", () => {
    expect(callOffWindowStart("2027-01-02")).toBe("2026-01-03");
    expect(callOffCountsAsOf("2026-01-02", "2027-01-01")).toBe(true);
    expect(callOffCountsAsOf("2026-01-02", "2027-01-02")).toBe(false);
    expect(callOffCountsAsOf("2026-01-03", "2027-01-02")).toBe(true);
    const t = allotmentForName("Ann Lee", allotmentUsesAsOf(rows, manuals, "2027-01-02"));
    expect(t.callOffUsed).toBe(3);
    const later = allotmentForName("Ann Lee", allotmentUsesAsOf(rows, manuals, "2027-12-16"));
    expect(later.callOffUsed).toBe(0);
  });

  it("keeps future-dated call-offs later in the same calendar year", () => {
    expect(callOffCountsAsOf("2026-12-30", "2026-12-21")).toBe(true);
    expect(callOffCountsAsOf("2027-01-05", "2026-12-21")).toBe(false);
    expect(callOffCountsAsOf("2027-03-01", "2027-01-04")).toBe(true);
  });

  it("handles leap days cleanly", () => {
    expect(oneYearBefore("2025-02-28")).toBe("2024-02-28");
    expect(oneYearBefore("2028-02-29")).toBe("2027-02-28");
    // Feb 29 2024 call-off is still inside on Feb 28 2025 and gone on Mar 1 2025.
    expect(callOffCountsAsOf("2024-02-29", "2025-02-28")).toBe(true);
    expect(callOffCountsAsOf("2024-02-29", "2025-03-01")).toBe(false);
    expect(callOffCountsAsOf("2024-03-01", "2025-02-28")).toBe(true);
    // Window ending on a leap day.
    expect(callOffWindowStart("2028-02-29")).toBe("2027-03-01");
    expect(callOffCountsAsOf("2027-02-28", "2028-02-29")).toBe(false);
    expect(callOffCountsAsOf("2027-03-01", "2028-02-29")).toBe(true);
  });

  it("counts only the days of a multi-day call-off inside the rolling window", () => {
    const uses = allotmentUsesAsOf(
      [log("Ann Lee", "2025-12-30", "Call Off", "2026-01-03")],
      {},
      "2026-12-31",
    );
    expect(allotmentForName("Ann Lee", uses).callOffUsed).toBe(3);
  });
});

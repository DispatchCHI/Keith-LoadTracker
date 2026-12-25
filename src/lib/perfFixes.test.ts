import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CUSTOM_ID, STATIONS } from "../data/stations";
import { countPickupsByPlaceName, rankPickupChoices } from "./pickupRank";
import { enqueueDelete, enqueueUpsert, enqueueUpserts, QUEUE_KEY, readQueue } from "./queue";
import { sortLoads, sortLoadsNewestFirst } from "./sortLoads";
import { pushCustomerBrandOverridesIfLocalNewer } from "./customerBrandOverridesCloud";
import {
  applyCustomerBrandOverrides,
} from "./customerBrands";
import { pushCustomNamesIfLocalNewer } from "./specialtyCustomNamesCloud";
import { applyCustomSpecialtyNames } from "./customSpecialty";
import type { Load } from "../types";

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function makeLoad(overrides: Partial<Load> & { id: string }): Load {
  return {
    truck: "207",
    pickup: "Medill",
    commodity: "Trash (MSW)",
    destination: "Newton County",
    stationId: "medill",
    date: "2026-12-25",
    createdAt: "2026-12-25T12:00:00.000Z",
    updatedAt: "2026-12-25T12:00:00.000Z",
    ...overrides,
  };
}

describe("1.1.92 performance & sync fixes", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", makeMemoryStorage());
  });

  describe("countPickupsByPlaceName & rankPickupChoices", () => {
    it("weights recent loads 3x, current-year loads 1x, and ignores prior-year loads", () => {
      const counts = countPickupsByPlaceName(
        [
          { stationId: "medill", pickup: "Medill", date: "2026-12-20" }, // recent: +3
          { stationId: "medill", pickup: "Medill", date: "2026-02-10" }, // this year: +1
          { stationId: "medill", pickup: "Medill", date: "2025-12-31" }, // prior year: 0
          { stationId: CUSTOM_ID, pickup: "Custom Yard", date: "2026-12-24" }, // recent: +3
          { stationId: CUSTOM_ID, pickup: "Custom Yard", date: "2024-06-01" }, // prior year: 0
        ],
        { asOf: "2026-12-25", recentDays: 45 },
      );
      expect(counts.get("medill")).toBe(4);
      expect(counts.get("custom yard")).toBe(3);
    });

    it("ranks stations and custom lanes identically with cached station/pickup keys", () => {
      const subset = STATIONS.slice(0, 3);
      const loads = [
        { stationId: subset[2]!.id, pickup: subset[2]!.name, date: "2026-12-24" },
        { stationId: subset[2]!.id, pickup: subset[2]!.name, date: "2026-12-23" },
        { stationId: subset[0]!.id, pickup: subset[0]!.name, date: "2026-12-24" },
      ];
      const ranked = rankPickupChoices(subset, ["Alpha Custom"], loads, { asOf: "2026-12-25" });
      expect(ranked[0]?.kind === "station" && ranked[0].station.id).toBe(subset[2]!.id);
      expect(ranked[1]?.kind === "station" && ranked[1].station.id).toBe(subset[0]!.id);
    });
  });

  describe("enqueueUpserts batching", () => {
    it("enqueues multiple truck loads in a single localStorage write and preserves existing opIds", () => {
      const l1 = makeLoad({ id: "l1", truck: "207" });
      const l2 = makeLoad({ id: "l2", truck: "214" });
      const l3 = makeLoad({ id: "l3", truck: "305" });

      enqueueUpsert(l1);
      const originalOpId = readQueue()[0]!.opId;
      enqueueDelete("l2", { explicit: true });

      const setSpy = vi.spyOn(localStorage, "setItem");
      const updatedL1 = { ...l1, destination: "Laraway" };
      const next = enqueueUpserts([updatedL1, l2, l3]);

      expect(setSpy).toHaveBeenCalledTimes(1);
      expect(setSpy).toHaveBeenCalledWith(QUEUE_KEY, expect.any(String));
      expect(next).toHaveLength(3);
      expect(next[0]).toMatchObject({ opId: originalOpId, kind: "upsert", load: updatedL1 });
      expect(next.filter((op) => op.kind === "delete")).toHaveLength(0);
      expect(next.map((op) => (op.kind === "upsert" ? op.load.id : op.loadId))).toEqual([
        "l1",
        "l2",
        "l3",
      ]);
    });
  });

  describe("sortLoads code-unit ordering", () => {
    it("sorts ISO createdAt ascending/descending with deterministic id tie-breaker", () => {
      const a = makeLoad({ id: "b", createdAt: "2026-12-25T10:00:00.000Z" });
      const b = makeLoad({ id: "a", createdAt: "2026-12-25T10:00:00.000Z" });
      const c = makeLoad({ id: "c", createdAt: "2026-12-25T11:00:00.000Z" });
      expect(sortLoads([c, a, b]).map((x) => x.id)).toEqual(["a", "b", "c"]);
      expect(sortLoadsNewestFirst([b, a, c]).map((x) => x.id)).toEqual(["c", "b", "a"]);
    });
  });

  describe("equal-timestamp cloud upsert guards", () => {
    it("customerBrandOverridesCloud does not upsert when remote updated_at equals local stamp", async () => {
      const stamp = "2026-12-24T15:00:00.000Z";
      applyCustomerBrandOverrides({ "test-cust": "wm" }, stamp);
      const upsert = vi.fn().mockResolvedValue({ error: null });
      const supabase = {
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { updated_at: stamp }, error: null }),
            }),
          }),
          upsert,
        }),
      } as unknown as Parameters<typeof pushCustomerBrandOverridesIfLocalNewer>[0];

      await pushCustomerBrandOverridesIfLocalNewer(supabase, "user-1");
      expect(upsert).not.toHaveBeenCalled();
    });

    it("specialtyCustomNamesCloud does not upsert when remote updated_at equals local stamp", async () => {
      const stamp = "2026-12-24T15:00:00.000Z";
      applyCustomSpecialtyNames({ "spec-1": ["Extra A"] }, stamp);
      const upsert = vi.fn().mockResolvedValue({ error: null });
      const supabase = {
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { updated_at: stamp }, error: null }),
            }),
          }),
          upsert,
        }),
      } as unknown as Parameters<typeof pushCustomNamesIfLocalNewer>[0];

      await pushCustomNamesIfLocalNewer(supabase, "user-1");
      expect(upsert).not.toHaveBeenCalled();
    });
  });

  describe("LogLoadScreen & LoadsContext batching and memo decoupling", () => {
    const logSrc = readFileSync(new URL("../screens/LogLoadScreen.tsx", import.meta.url), "utf8");
    const loadsCtxSrc = readFileSync(new URL("../store/LoadsContext.tsx", import.meta.url), "utf8");

    it("LogLoadScreen.finishSave uses batched saveLoads once instead of saveLoad in a loop", () => {
      const start = logSrc.indexOf("const finishSave");
      const end = logSrc.indexOf("const commit", start);
      const finish = logSrc.slice(start, end);
      expect(finish).toContain("saveLoads(batch)");
      expect(finish).not.toContain("saveLoad(");
    });

    it("LoadsContext memoizes sortedLoads separately from syncStatus/queuedCount and skips empty incremental persist", () => {
      expect(loadsCtxSrc).toContain("const sortedLoads = useMemo(() => sortLoads(allLoads(store)), [store]);");
      expect(loadsCtxSrc).toContain("if (!fullReconcile && remote.length === 0 && loadStorageHealthy())");
    });
  });
});

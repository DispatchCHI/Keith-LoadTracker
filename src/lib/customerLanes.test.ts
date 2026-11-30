import { describe, expect, it } from "vitest";
import {
  cascadeCustomerLaneRoute,
  commoditiesForCustomer,
  commoditiesMatch,
  currentLanesByCustomer,
  defaultCustomerLaneRoute,
  destinationsForCustomer,
  mergeSeededLanes,
  reconcileCustomerLanes,
  seedLaneId,
  laneDestinationsMatch,
  placesMatch,
  rateForLoad,
  removeCustomerByName,
  renameCustomerLanes,
  seededCustomerLaneStore,
  customersWithRealLanes,
  customersWithSpecialtyLanes,
  isSpecialtyBoardCommodity,
  upsertCustomerLane,
  shouldSkipEmptyCustomerLanePull,
  isAccidentalCustomerLaneWipeTombstone,
  purgeAccidentalCustomerLaneWipeTombstones,
  MAX_CUSTOMER_LANE_RECONCILE_DELETES,
  CUSTOMER_LANES_STORE_KEY,
  CUSTOMER_LANES_STORE_KEY_V1,
  readCustomerLanePersisted,
  writeCustomerLanePersisted,
  type CustomerLaneStore,
} from "./customerLanes";

describe("place matching", () => {
  it("treats DeKalb / Dekalb / dekalb as the same dest", () => {
    expect(placesMatch("DeKalb", "Dekalb")).toBe(true);
    expect(placesMatch("Melrose Trash Loads", "Melrose")).toBe(true);
    expect(placesMatch("Hooker Street", "Hooker")).toBe(true);
    expect(placesMatch("Rockford", "DeKalb")).toBe(false);
  });

  it("does not treat DeKalb as Dekalb Sanitary", () => {
    expect(placesMatch("DeKalb", "Dekalb Sanitary")).toBe(true);
    expect(laneDestinationsMatch("DeKalb", "Dekalb")).toBe(true);
    expect(laneDestinationsMatch("DeKalb", "dekalb")).toBe(true);
    expect(laneDestinationsMatch("Dekalb San", "Dekalb Sanitary")).toBe(true);
    expect(laneDestinationsMatch("DeKalb", "Dekalb Sanitary")).toBe(false);
    expect(laneDestinationsMatch("Dekalb", "Rochelle WWTP")).toBe(false);
  });

  it("buckets Trash (MSW) together", () => {
    expect(commoditiesMatch("Trash (MSW)", "MSW")).toBe(true);
    expect(commoditiesMatch("Trash (MSW)", "Leachate (tanker)")).toBe(false);
  });
});

describe("seeded rate book", () => {
  const store = seededCustomerLaneStore();

  it("pays Melrose → DeKalb Trash at the current contract", () => {
    const lane = rateForLoad(store, "Melrose", "DeKalb", "Trash (MSW)", "2026-09-16");
    expect(lane?.tier1).toBe(114.57);
    expect(lane?.tier5).toBe(126.41);
  });

  it("does not invent pay for an unpriced dest", () => {
    expect(rateForLoad(store, "Melrose", "Covanta", "Trash (MSW)", "2026-09-16")).toBeNull();
    expect(rateForLoad(store, "LRS", "Pontiac", "Trash (MSW)", "2026-09-16")).toBeNull();
  });

  it("uses the newest contract that is already in force", () => {
    const next = upsertCustomerLane(store, {
      customer: "Melrose",
      destination: "DeKalb",
      commodity: "Trash (MSW)",
      effectiveDate: "2026-01-01",
      tier1: 200,
      tier2: 200,
      tier3: 200,
      tier4: 200,
      tier5: 200,
    }).store;
    expect(rateForLoad(next, "Melrose", "DeKalb", "Trash (MSW)", "2025-12-31")?.tier1).toBe(114.57);
    expect(rateForLoad(next, "Melrose", "DeKalb", "Trash (MSW)", "2026-01-01")?.tier1).toBe(200);
  });

  it("keeps unpriced shells so they show on Customers", () => {
    const names = currentLanesByCustomer(store, "2026-09-16").map((row) => row.customer);
    expect(names).toContain("LRS");
    expect(names).toContain("Ford");
    expect(names).toContain("Melrose");
  });
});

describe("renameCustomerLanes", () => {
  it("renames the customer and keeps lane ids, dests, and rates", () => {
    const store = seededCustomerLaneStore();
    const before = Object.values(store.lanes).filter((lane) => lane.customer === "Melrose");
    expect(before.length).toBeGreaterThan(1);
    const sample = before.find((lane) => lane.destination === "DeKalb" && lane.tier1 != null);
    expect(sample).toBeTruthy();
    const renamed = renameCustomerLanes(store, "melrose", "Melrose Yard", "2026-09-29T00:00:00.000Z");
    expect(renamed.status).toBe("ok");
    const after = Object.values(renamed.store.lanes).filter((lane) => lane.customer === "Melrose Yard");
    expect(after.map((lane) => lane.id).sort()).toEqual(before.map((lane) => lane.id).sort());
    const kept = after.find((lane) => lane.id === sample!.id);
    expect(kept?.destination).toBe(sample!.destination);
    expect(kept?.commodity).toBe(sample!.commodity);
    expect(kept?.effectiveDate).toBe(sample!.effectiveDate);
    expect(kept?.tier1).toBe(sample!.tier1);
    expect(kept?.tier5).toBe(sample!.tier5);
    expect(kept?.updatedAt).toBe("2026-09-29T00:00:00.000Z");
    expect(Object.values(renamed.store.lanes).some((lane) => lane.customer === "Melrose")).toBe(false);
    expect(Object.values(renamed.store.lanes).some((lane) => lane.customer === "Batavia")).toBe(true);
  });

  it("does not resurrect the old name from seed after a rename", () => {
    const store = seededCustomerLaneStore();
    const beforeIds = Object.values(store.lanes)
      .filter((lane) => lane.customer === "Melrose")
      .map((lane) => lane.id);
    const renamed = renameCustomerLanes(store, "Melrose", "Melrose Yard");
    const merged = mergeSeededLanes(renamed.store);
    expect(Object.values(merged.lanes).some((lane) => lane.customer === "Melrose")).toBe(false);
    expect(
      Object.values(merged.lanes)
        .filter((lane) => lane.customer === "Melrose Yard")
        .map((lane) => lane.id)
        .sort(),
    ).toEqual([...beforeIds].sort());
  });

  it("refuses a name that already belongs to a different customer", () => {
    const store = seededCustomerLaneStore();
    const result = renameCustomerLanes(store, "Melrose", "Batavia");
    expect(result.status).toBe("collision");
    expect(result.store).toBe(store);
    expect(result.lanes).toEqual([]);
  });

  it("leaves lanes alone when the display name is unchanged", () => {
    const store = seededCustomerLaneStore();
    const result = renameCustomerLanes(store, "Melrose", "Melrose");
    expect(result.status).toBe("unchanged");
    expect(result.lanes).toEqual([]);
    expect(result.store).toBe(store);
  });

  it("is empty for a blank name and missing for an unknown customer", () => {
    const store = seededCustomerLaneStore();
    expect(renameCustomerLanes(store, "Melrose", "   ").status).toBe("empty");
    expect(renameCustomerLanes(store, "No Such Yard", "Other Yard").status).toBe("missing");
  });
});

describe("removeCustomerByName", () => {
  it("removes every lane for the matching customer and returns ids", () => {
    const store = seededCustomerLaneStore();
    const before = Object.values(store.lanes).filter((lane) => lane.customer === "Melrose");
    expect(before.length).toBeGreaterThan(0);
    const { store: next, removedIds } = removeCustomerByName(store, "melrose");
    expect(removedIds.length).toBe(before.length);
    expect(Object.values(next.lanes).some((lane) => lane.customer === "Melrose")).toBe(false);
    expect(Object.values(next.lanes).some((lane) => lane.customer === "Batavia")).toBe(true);
    for (const id of removedIds) expect(next.lanes[id]).toBeUndefined();
  });

  it("is a no-op for unknown names", () => {
    const store = seededCustomerLaneStore();
    const { store: next, removedIds } = removeCustomerByName(store, "No Such Yard");
    expect(removedIds).toEqual([]);
    expect(Object.keys(next.lanes).length).toBe(Object.keys(store.lanes).length);
  });
});

describe("mergeSeededLanes tombstones", () => {
  it("does not resurrect a deleted customer from seed", () => {
    const store = seededCustomerLaneStore();
    const wiped = removeCustomerByName(store, "Melrose").store;
    const merged = mergeSeededLanes(wiped, undefined, ["Melrose"]);
    expect(Object.values(merged.lanes).some((lane) => lane.customer === "Melrose")).toBe(false);
    expect(Object.values(merged.lanes).some((lane) => lane.customer === "Batavia")).toBe(true);
  });

  it("does not put a deleted Medill lane back from seed", () => {
    const willow = seedLaneId("Medill", "Willow Ranch", "Yard Waste", "2021-01-01");
    const store = seededCustomerLaneStore();
    expect(store.lanes[willow]?.destination).toBe("Willow Ranch");
    const lanes = { ...store.lanes };
    delete lanes[willow];
    const merged = mergeSeededLanes({ lanes }, undefined, [], [willow]);
    expect(merged.lanes[willow]).toBeUndefined();
    expect(merged.lanes[seedLaneId("Medill", "Organix", "Yard Waste", "2021-01-01")]).toBeTruthy();
  });
});

describe("reconcileCustomerLanes", () => {
  const willow = () => seedLaneId("Medill", "Willow Ranch", "Yard Waste", "2021-01-01");

  it("deletes a tombstoned lane that is still on the cloud and does not upload it", () => {
    const id = willow();
    const store = seededCustomerLaneStore();
    const lane = store.lanes[id];
    const local = { lanes: { ...store.lanes } };
    delete local.lanes[id];
    const result = reconcileCustomerLanes({
      local,
      remote: { lanes: { [id]: lane } },
      seenRemoteIds: [id],
      deletedCustomerNames: [],
      deletedLaneIds: [id],
    });
    expect(result.lanes[id]).toBeUndefined();
    expect(result.upload.some((row) => row.id === id)).toBe(false);
    expect(result.deleteIds).toContain(id);
  });

  it("does not re-upload a lane that disappeared from the cloud", () => {
    const id = willow();
    const store = seededCustomerLaneStore();
    const result = reconcileCustomerLanes({
      local: store,
      remote: { lanes: {} },
      seenRemoteIds: [id],
      deletedCustomerNames: [],
      deletedLaneIds: [],
    });
    expect(result.lanes[id]).toBeUndefined();
    expect(result.upload.some((row) => row.id === id)).toBe(false);
    expect(result.deletedLaneIds).toContain(id);
  });

  it("still uploads a lane that has never been on the cloud", () => {
    const created = upsertCustomerLane(
      { lanes: {} },
      {
        customer: "Medill",
        destination: "Homewood",
        commodity: "Trash (MSW)",
        effectiveDate: "2026-10-03",
        tier1: 10,
      },
    );
    const lane = created.lane;
    expect(lane).toBeTruthy();
    const result = reconcileCustomerLanes({
      local: created.store,
      remote: { lanes: {} },
      seenRemoteIds: [],
      deletedCustomerNames: [],
      deletedLaneIds: [],
    });
    expect(result.upload.some((row) => row.id === lane?.id)).toBe(true);
    expect(result.lanes[lane!.id]).toBeTruthy();
  });
});

describe("upsertCustomerLane natural key", () => {
  it("updates existing lane when add matches natural key", () => {
    let store: CustomerLaneStore = { lanes: {} };
    const first = upsertCustomerLane(store, {
      customer: "GraysLake",
      destination: "CID",
      commodity: "Leachate (tanker)",
      effectiveDate: "2025-01-01",
      tier1: null,
    });
    store = first.store;
    const second = upsertCustomerLane(store, {
      customer: "GraysLake",
      destination: "CID",
      commodity: "Leachate (tanker)",
      effectiveDate: "2025-01-01",
      tier1: 155.21,
      tier2: 157.87,
      tier3: 160.57,
      tier4: 163.22,
      tier5: 171.26,
    });
    expect(second.lane?.id).toBe(first.lane?.id);
    expect(Object.keys(second.store.lanes)).toHaveLength(1);
    expect(second.lane?.tier1).toBe(155.21);
  });
});

describe("customersWithRealLanes", () => {
  it("skips stubs and lists customers with a destination", () => {
    let store: CustomerLaneStore = { lanes: {} };
    store = upsertCustomerLane(store, {
      customer: "LRS",
      destination: "",
      commodity: "Trash (MSW)",
      effectiveDate: "2025-01-01",
    }).store;
    store = upsertCustomerLane(store, {
      customer: "GraysLake",
      destination: "CID",
      commodity: "Leachate (tanker)",
      effectiveDate: "2025-01-01",
      tier1: 155.21,
    }).store;
    expect(customersWithRealLanes(store)).toEqual(["GraysLake"]);
  });
});

describe("customersWithSpecialtyLanes", () => {
  it("keeps WF-class and leachate customers; skips trash-only", () => {
    let store: CustomerLaneStore = { lanes: {} };
    store = upsertCustomerLane(store, {
      customer: "Melrose",
      destination: "DeKalb",
      commodity: "Trash (MSW)",
      effectiveDate: "2025-01-01",
      tier1: 100,
    }).store;
    store = upsertCustomerLane(store, {
      customer: "GraysLake",
      destination: "CID",
      commodity: "Leachate (tanker)",
      effectiveDate: "2025-01-01",
      tier1: 155,
    }).store;
    store = upsertCustomerLane(store, {
      customer: "Wheeling",
      destination: "Hodgkins",
      commodity: "Recycle",
      effectiveDate: "2025-01-01",
      tier1: 90,
    }).store;
    store = upsertCustomerLane(store, {
      customer: "Northlake",
      destination: "Hodgkins",
      commodity: "Yard Waste",
      effectiveDate: "2025-01-01",
      tier1: 80,
    }).store;
    expect(isSpecialtyBoardCommodity("Trash (MSW)")).toBe(false);
    expect(isSpecialtyBoardCommodity("Leachate (tanker)")).toBe(true);
    expect(isSpecialtyBoardCommodity("Recycle")).toBe(true);
    expect(isSpecialtyBoardCommodity("Yard Waste")).toBe(true);
    expect(isSpecialtyBoardCommodity("Residual")).toBe(true);
    expect(customersWithSpecialtyLanes(store).sort()).toEqual([
      "GraysLake",
      "Northlake",
      "Wheeling",
    ]);
  });
});

describe("lane-book commodities and destinations", () => {
  it("lists only that customer's commodities and destinations", () => {
    const store = seededCustomerLaneStore();
    const commodities = commoditiesForCustomer(store, "Melrose", "2026-09-16");
    expect(commodities.length).toBeGreaterThan(0);
    expect(commodities.every((c) => typeof c === "string")).toBe(true);
    // Melrose trash goes to DeKalb in seed — not every station catalog dest
    const dests = destinationsForCustomer(store, "Melrose", "Trash (MSW)", "2026-09-16");
    expect(dests.some((d) => placesMatch(d, "DeKalb"))).toBe(true);
    expect(destinationsForCustomer(store, "Melrose", "Leachate (tanker)", "2026-09-16")).toEqual([]);
  });

  it("cascades commodity then destination from the lane book", () => {
    const store = seededCustomerLaneStore();
    const empty = cascadeCustomerLaneRoute(store, "Melrose", "", "", "2026-09-16");
    expect(empty.commodity).toBeTruthy();
    expect(empty.destination).toBeTruthy();
    const keep = cascadeCustomerLaneRoute(
      store,
      "Melrose",
      empty.commodity,
      empty.destination,
      "2026-09-16",
    );
    expect(commoditiesMatch(keep.commodity, empty.commodity)).toBe(true);
    expect(placesMatch(keep.destination, empty.destination)).toBe(true);
    const bad = cascadeCustomerLaneRoute(
      store,
      "Melrose",
      "Not A Real Commodity",
      "Nowhere",
      "2026-09-16",
    );
    expect(bad.commodity).toBe(empty.commodity);
    expect(placesMatch(bad.destination, empty.destination)).toBe(true);
  });

  it("ignores stubs and future effective dates", () => {
    let store: CustomerLaneStore = { lanes: {} };
    store = upsertCustomerLane(store, {
      customer: "Acme Yard",
      destination: "",
      commodity: "Trash (MSW)",
      effectiveDate: "2025-01-01",
    }).store;
    store = upsertCustomerLane(store, {
      customer: "Acme Yard",
      destination: "CID",
      commodity: "Recycle",
      effectiveDate: "2027-01-01",
      tier1: 50,
    }).store;
    store = upsertCustomerLane(store, {
      customer: "Acme Yard",
      destination: "Pontiac",
      commodity: "Yard Waste",
      effectiveDate: "2025-06-01",
      tier1: 70,
    }).store;
    expect(commoditiesForCustomer(store, "Acme Yard", "2026-09-16")).toEqual(["Yard Waste"]);
    expect(destinationsForCustomer(store, "Acme Yard", "Yard Waste", "2026-09-16")).toEqual([
      "Pontiac",
    ]);
  });
});

describe("defaultCustomerLaneRoute", () => {
  it("prefers Trash when there is no load history", () => {
    let store: CustomerLaneStore = { lanes: {} };
    store = upsertCustomerLane(store, {
      customer: "Arc",
      destination: "Organix",
      commodity: "Yard Waste",
      effectiveDate: "2025-01-01",
      tier1: 80,
    }).store;
    store = upsertCustomerLane(store, {
      customer: "Arc",
      destination: "Winnebago",
      commodity: "Trash (MSW)",
      effectiveDate: "2025-01-01",
      tier1: 100,
    }).store;
    store = upsertCustomerLane(store, {
      customer: "Arc",
      destination: "Hodgkins",
      commodity: "Recycle",
      effectiveDate: "2025-01-01",
      tier1: 90,
    }).store;
    const route = defaultCustomerLaneRoute(store, "Arc", "2026-09-16");
    expect(commoditiesMatch(route.commodity, "Trash (MSW)")).toBe(true);
    expect(placesMatch(route.destination, "Winnebago")).toBe(true);
  });

  it("defaults to the most-logged valid combo for that pickup", () => {
    let store: CustomerLaneStore = { lanes: {} };
    store = upsertCustomerLane(store, {
      customer: "Arc",
      destination: "Organix",
      commodity: "Yard Waste",
      effectiveDate: "2025-01-01",
      tier1: 80,
    }).store;
    store = upsertCustomerLane(store, {
      customer: "Arc",
      destination: "Winnebago",
      commodity: "Trash (MSW)",
      effectiveDate: "2025-01-01",
      tier1: 100,
    }).store;
    store = upsertCustomerLane(store, {
      customer: "Arc",
      destination: "Rockford",
      commodity: "Trash (MSW)",
      effectiveDate: "2025-01-01",
      tier1: 95,
    }).store;
    const loads = [
      { pickup: "Arc", commodity: "Yard Waste", destination: "Organix" },
      { pickup: "Arc", commodity: "Trash (MSW)", destination: "Winnebago" },
      { pickup: "Arc", commodity: "Trash (MSW)", destination: "Winnebago" },
      { pickup: "Arc", commodity: "Trash (MSW)", destination: "Rockford" },
      // Invalid / other pickup — ignored
      { pickup: "Arc", commodity: "Cardboard", destination: "DuPage" },
      { pickup: "Elgin", commodity: "Trash (MSW)", destination: "DeKalb" },
    ];
    const route = defaultCustomerLaneRoute(store, "Arc", "2026-09-16", loads);
    expect(commoditiesMatch(route.commodity, "Trash (MSW)")).toBe(true);
    expect(placesMatch(route.destination, "Winnebago")).toBe(true);
  });

  it("Elgin seed has Trash only — never invents Cardboard→DuPage", () => {
    const store = seededCustomerLaneStore();
    expect(commoditiesForCustomer(store, "Elgin", "2026-09-16")).toEqual([
      "Trash (MSW)",
    ]);
    expect(
      destinationsForCustomer(store, "Elgin", "Cardboard", "2026-09-16"),
    ).toEqual([]);
    expect(
      destinationsForCustomer(store, "Elgin", "Trash (MSW)", "2026-09-16").sort(),
    ).toEqual(["DeKalb", "Rockford"]);
    const route = defaultCustomerLaneRoute(store, "Elgin", "2026-09-16");
    expect(commoditiesMatch(route.commodity, "Trash (MSW)")).toBe(true);
    expect(["DeKalb", "Rockford"].some((d) => placesMatch(d, route.destination))).toBe(
      true,
    );
  });
});

describe("cascade prefers Trash when current commodity is invalid", () => {
  it("picks Trash over alphabetically-first Yard Waste", () => {
    let store: CustomerLaneStore = { lanes: {} };
    store = upsertCustomerLane(store, {
      customer: "Arc",
      destination: "Organix",
      commodity: "Yard Waste",
      effectiveDate: "2025-01-01",
      tier1: 80,
    }).store;
    store = upsertCustomerLane(store, {
      customer: "Arc",
      destination: "Winnebago",
      commodity: "Trash (MSW)",
      effectiveDate: "2025-01-01",
      tier1: 100,
    }).store;
    const route = cascadeCustomerLaneRoute(store, "Arc", "", "", "2026-09-16");
    expect(commoditiesMatch(route.commodity, "Trash (MSW)")).toBe(true);
    expect(placesMatch(route.destination, "Winnebago")).toBe(true);
  });
});

describe("Medill seed lanes (Log Load regression)", () => {
  it("is a real lane customer with station-catalog Trash and Yard dests", () => {
    const store = seededCustomerLaneStore();
    expect(customersWithRealLanes(store).some((n) => placesMatch(n, "Medill"))).toBe(
      true,
    );
    expect(commoditiesForCustomer(store, "Medill", "2026-09-28").sort()).toEqual([
      "Trash (MSW)",
      "Yard Waste",
    ]);
    expect(
      destinationsForCustomer(store, "Medill", "Trash (MSW)", "2026-09-28").sort(),
    ).toEqual(["Newton County", "Pontiac"]);
    expect(
      destinationsForCustomer(store, "Medill", "Yard Waste", "2026-09-28").sort(),
    ).toEqual(["Organix", "Willow Ranch"]);
    // Recycle stays empty — do not invent catalog leftovers.
    expect(
      destinationsForCustomer(store, "Medill", "Recycle", "2026-09-28"),
    ).toEqual([]);
    const route = defaultCustomerLaneRoute(store, "Medill", "2026-09-28", [
      { pickup: "Medill", commodity: "Trash (MSW)", destination: "Newton County" },
      { pickup: "Medill", commodity: "Trash (MSW)", destination: "Newton County" },
      { pickup: "Medill", commodity: "Trash (MSW)", destination: "Pontiac" },
    ]);
    expect(commoditiesMatch(route.commodity, "Trash (MSW)")).toBe(true);
    expect(placesMatch(route.destination, "Newton County")).toBe(true);
  });

  it("mergeSeededLanes upgrades an old Medill stub store with real routes", () => {
    let store: CustomerLaneStore = { lanes: {} };
    store = upsertCustomerLane(store, {
      customer: "Medill",
      destination: "",
      commodity: "Trash (MSW)",
      effectiveDate: "2021-01-01",
    }).store;
    expect(customersWithRealLanes(store)).toEqual([]);
    store = mergeSeededLanes(store);
    expect(customersWithRealLanes(store).some((n) => placesMatch(n, "Medill"))).toBe(
      true,
    );
    expect(
      destinationsForCustomer(store, "Medill", "Trash (MSW)", "2026-09-28"),
    ).toEqual(expect.arrayContaining(["Newton County", "Pontiac"]));
  });

  it("stub-only customers stay off the Log Load chip list (Custom path)", () => {
    const store = seededCustomerLaneStore();
    // LRS remains a stub in seed — Custom is how you log it until lanes exist.
    expect(customersWithRealLanes(store).some((n) => placesMatch(n, "LRS"))).toBe(
      false,
    );
  });
});

describe("shouldSkipEmptyCustomerLanePull", () => {
  it("skips a blank cloud pull when this desk has already seen lanes", () => {
    expect(shouldSkipEmptyCustomerLanePull(0, 131)).toBe(true);
    expect(shouldSkipEmptyCustomerLanePull(0, 1)).toBe(true);
  });

  it("allows a truly empty project and a normal pull with rows", () => {
    expect(shouldSkipEmptyCustomerLanePull(0, 0)).toBe(false);
    expect(shouldSkipEmptyCustomerLanePull(131, 131)).toBe(false);
    expect(shouldSkipEmptyCustomerLanePull(130, 131)).toBe(false);
  });
});

describe("accidental customer-lane wipe tombstones", () => {
  it("recognizes the 2026-11-30 20:27 UTC wipe window", () => {
    expect(isAccidentalCustomerLaneWipeTombstone("2026-11-30 20:27:47.52+00")).toBe(true);
    expect(isAccidentalCustomerLaneWipeTombstone("2026-11-30T20:27:47.520+00:00")).toBe(true);
    expect(isAccidentalCustomerLaneWipeTombstone("2026-11-30T20:27:00.000Z")).toBe(true);
    expect(isAccidentalCustomerLaneWipeTombstone("2026-11-30T20:28:59.999Z")).toBe(true);
    expect(isAccidentalCustomerLaneWipeTombstone("2026-11-30T20:26:59.999Z")).toBe(false);
    expect(isAccidentalCustomerLaneWipeTombstone("2026-11-30T20:29:00.000Z")).toBe(false);
    expect(isAccidentalCustomerLaneWipeTombstone("2026-10-09T22:40:00.000Z")).toBe(false);
    expect(isAccidentalCustomerLaneWipeTombstone(undefined)).toBe(false);
  });

  it("purges wipe-window tombs and keeps October ones", () => {
    const purged = purgeAccidentalCustomerLaneWipeTombstones(
      ["keep-oct", "wipe-1", "wipe-2"],
      {
        "keep-oct": "2026-10-09T12:00:00.000Z",
        "wipe-1": "2026-11-30 20:27:47.52+00",
        "wipe-2": "2026-11-30T20:27:47.520Z",
      },
    );
    expect(purged.deletedLaneIds).toEqual(["keep-oct"]);
    expect(purged.deletedLaneAt).toEqual({ "keep-oct": "2026-10-09T12:00:00.000Z" });
  });

  it("ignores wipe-window remote tombs so they cannot delete restored lanes", () => {
    const id = seedLaneId("Medill", "Willow Ranch", "Yard Waste", "2021-01-01");
    const fresh = seededCustomerLaneStore();
    const result = reconcileCustomerLanes({
      local: fresh,
      remote: { lanes: { ...fresh.lanes } },
      seenRemoteIds: Object.keys(fresh.lanes),
      deletedCustomerNames: [],
      deletedLaneIds: [id],
      deletedLaneAt: { [id]: "2026-11-30T20:27:47.520Z" },
      remoteTombstones: { [id]: "2026-11-30 20:27:47.52+00" },
    });
    expect(result.deleteIds).not.toContain(id);
    expect(result.lanes[id]).toBeTruthy();
    expect(result.deletedLaneIds).not.toContain(id);
    expect(result.tombstonesToPush).toEqual({});
  });

  it("refuses a reconcile that would delete more than a few lanes in one pass", () => {
    const fresh = seededCustomerLaneStore();
    const ids = Object.keys(fresh.lanes);
    expect(ids.length).toBeGreaterThan(MAX_CUSTOMER_LANE_RECONCILE_DELETES);
    const tombs: Record<string, string> = {};
    for (const id of ids) tombs[id] = "2026-10-09T12:00:00.000Z";
    const result = reconcileCustomerLanes({
      local: { lanes: {} },
      remote: fresh,
      seenRemoteIds: ids,
      deletedCustomerNames: [],
      deletedLaneIds: ids,
      deletedLaneAt: tombs,
      remoteTombstones: {},
    });
    expect(result.deleteIds).toEqual([]);
    for (const id of ids) expect(result.lanes[id]).toBeTruthy();
    expect(result.tombstonesToPush).toEqual({});
  });

  it("still deletes a single tombstoned lane", () => {
    const id = seedLaneId("Medill", "Willow Ranch", "Yard Waste", "2021-01-01");
    const fresh = seededCustomerLaneStore();
    const result = reconcileCustomerLanes({
      local: { lanes: {} },
      remote: fresh,
      seenRemoteIds: [id],
      deletedCustomerNames: [],
      deletedLaneIds: [id],
      deletedLaneAt: { [id]: "2026-10-09T12:00:00.000Z" },
      remoteTombstones: {},
      sessionDeletedLaneIds: [id],
    });
    expect(result.deleteIds).toContain(id);
    expect(result.lanes[id]).toBeUndefined();
    expect(result.tombstonesToPush[id]).toBe("2026-10-09T12:00:00.000Z");
  });
});

describe("customer lane persist key v2", () => {
  it("discards v1 tombstones on load but keeps lanes and seen ids", () => {
    const memory = new Map<string, string>();
    const store = {
      clear() { memory.clear(); },
      getItem(key: string) { return memory.has(key) ? memory.get(key)! : null; },
      setItem(key: string, value: string) { memory.set(key, value); },
      removeItem(key: string) { memory.delete(key); },
    };
    Object.defineProperty(globalThis, "localStorage", { value: store, configurable: true });
    store.clear();
    const id = seedLaneId("Medill", "Willow Ranch", "Yard Waste", "2021-01-01");
    const fresh = seededCustomerLaneStore();
    store.setItem(
      CUSTOMER_LANES_STORE_KEY_V1,
      JSON.stringify({
        version: 1,
        lanes: { [id]: fresh.lanes[id] },
        seenRemoteIds: [id],
        seededAt: "2026-09-16T12:00:00.000Z",
        deletedCustomerNames: [],
        deletedLaneIds: [id, "wipe-x"],
        deletedLaneAt: {
          [id]: "2026-11-30T20:27:47.520Z",
          "wipe-x": "2026-11-30 20:27:47.52+00",
        },
      }),
    );
    const read = readCustomerLanePersisted();
    expect(CUSTOMER_LANES_STORE_KEY).toBe("chitrader.load-tracker.customer-lanes.v2");
    expect(read.lanes[id]).toBeTruthy();
    expect(read.seenRemoteIds).toEqual([id]);
    expect(read.deletedLaneIds).toEqual([]);
    expect(read.deletedLaneAt).toEqual({});
    writeCustomerLanePersisted(read);
    expect(store.getItem(CUSTOMER_LANES_STORE_KEY)).toBeTruthy();
    store.clear();
  });
});

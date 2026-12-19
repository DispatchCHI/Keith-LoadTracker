import { describe, expect, it } from "vitest";
import {
  docToBoard,
  mergeDocs,
  normalizeDoc,
  seedDoc,
  seedTrips,
  withSeed,
  type OutOfTownDoc,
} from "./outOfTown";
import {
  canonicalTrips,
  createAutoUploadGuard,
  planRefresh,
  planUpload,
  sameTrips,
} from "./outOfTownSync";
import {
  dispatchBoardEventYear,
  isDispatchBoardRowEvent,
} from "./cloudRefresh";

/** Postgres jsonb reorders object keys (by length, then bytewise). */
function jsonb<T>(value: T): T {
  if (Array.isArray(value)) return value.map(jsonb) as unknown as T;
  if (value && typeof value === "object") {
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(src).sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0))) {
      out[k] = jsonb(src[k]);
    }
    return out as T;
  }
  return value;
}

type Client = { local: OutOfTownDoc; dirty: boolean };

/** A cloud row shared by simulated desks; counts writes. */
class Cloud {
  board: unknown;
  writes = 0;
  constructor(doc: OutOfTownDoc | null) {
    this.board = doc ? jsonb(docToBoard(doc)) : null;
  }
  read(): OutOfTownDoc | null {
    return this.board ? normalizeDoc(this.board) : null;
  }
  write(doc: OutOfTownDoc) {
    this.board = jsonb(docToBoard(doc));
    this.writes++;
  }
}

/** Mirrors OutOfTownContext.refreshInner + upload (fixed version). */
function refreshFixed(client: Client, cloud: Cloud): void {
  const pulled = cloud.read();
  if (!pulled) {
    const up = planUpload(client.local, null, client.local);
    if (up.write) cloud.write(up.write);
    return;
  }
  const plan = planRefresh(client.local, pulled);
  if (plan.adoptMerged) client.local = plan.merged;
  if (!plan.upload) return;
  const next = { ...plan.merged, updatedAt: new Date().toISOString() };
  const up = planUpload(next, cloud.read(), client.local);
  if (up.adopt) client.local = up.adopt;
  if (up.write) cloud.write(up.write);
}

/** Mirrors the pre-1.1.88 refreshInner + upload (raw JSON.stringify compare). */
function refreshOld(client: Client, cloud: Cloud): void {
  const pulled = cloud.read();
  if (!pulled) {
    cloud.write(client.local);
    return;
  }
  const remote = withSeed(pulled);
  const merged = mergeDocs(client.local, remote);
  const differs = JSON.stringify(merged.trips) !== JSON.stringify(remote.trips);
  if (JSON.stringify(merged.trips) !== JSON.stringify(client.local.trips)) client.local = merged;
  if (!(differs || client.dirty)) return;
  const next = { ...merged, updatedAt: new Date().toISOString() };
  const p2 = cloud.read();
  let toWrite = next;
  if (p2) {
    const m2 = mergeDocs(next, withSeed(p2));
    toWrite = { ...m2, updatedAt: next.updatedAt };
  }
  cloud.write(toWrite);
}

/** Run `cycles` refresh rounds; each write echoes through realtime into another refresh. */
function runLoop(
  refresh: (c: Client, cloud: Cloud) => void,
  client: Client,
  cloud: Cloud,
  cycles: number,
): number {
  const before = cloud.writes;
  for (let i = 0; i < cycles; i++) {
    const w = cloud.writes;
    refresh(client, cloud);
    // realtime self-echo: the write triggers another refresh
    if (cloud.writes > w) refresh(client, cloud);
  }
  return cloud.writes - before;
}

/** What the cloud looked like: trips as last written by a raw-seed desk (un-normalized end dates). */
function rawSeedCloud(): OutOfTownDoc {
  return seedDoc();
}

/** Cloud as stored after normal reads/writes: normalized trips, jsonb key order. */
function normalizedCloud(): OutOfTownDoc {
  return normalizeDoc(jsonb(docToBoard(seedDoc())))!;
}

describe("Out Of Town seed vs normalization", () => {
  it("has seed trips whose end precedes the start (the loop trigger)", () => {
    const bad = seedTrips().filter((t) => t.end < t.start).map((t) => t.id);
    expect(bad.length).toBeGreaterThan(0);
    expect(bad).toContain("oot-583");
  });
});

describe("canonical trip comparison", () => {
  it("treats raw seed trips and their normalized cloud copy as the same", () => {
    const raw = seedDoc();
    const normalized = normalizedCloud();
    expect(JSON.stringify(raw.trips)).not.toBe(JSON.stringify(normalized.trips));
    expect(sameTrips(raw.trips, normalized.trips)).toBe(true);
  });

  it("ignores trip key order and trip-map key order (jsonb reordering)", () => {
    const doc = normalizedCloud();
    const shuffled: Record<string, unknown> = {};
    for (const id of Object.keys(doc.trips).reverse()) {
      const t = doc.trips[id] as unknown as Record<string, unknown>;
      const rt: Record<string, unknown> = {};
      for (const k of Object.keys(t).reverse()) rt[k] = t[k];
      shuffled[id] = rt;
    }
    const reordered = normalizeDoc({ kind: "out-of-town", trips: shuffled })!;
    expect(sameTrips(doc.trips, reordered.trips)).toBe(true);
    expect(canonicalTrips(doc.trips)).toBe(canonicalTrips(reordered.trips));
  });

  it("is stable across normalize -> store -> read round trips", () => {
    const a = normalizedCloud();
    const b = normalizeDoc(JSON.parse(JSON.stringify(jsonb(docToBoard(a)))))!;
    const c = normalizeDoc(JSON.parse(JSON.stringify(docToBoard(b))))!;
    expect(canonicalTrips(a.trips)).toBe(canonicalTrips(b.trips));
    expect(canonicalTrips(b.trips)).toBe(canonicalTrips(c.trips));
  });

  it("still sees real differences (edit, day color, delete, new trip)", () => {
    const base = normalizedCloud();
    const id = Object.keys(base.trips)[0];
    const edited = { ...base, trips: { ...base.trips, [id]: { ...base.trips[id], notes: "changed" } } };
    expect(sameTrips(base.trips, edited.trips)).toBe(false);
    const colored = {
      ...base,
      trips: { ...base.trips, [id]: { ...base.trips[id], pay: { [base.trips[id].start]: "green" as const } } },
    };
    expect(sameTrips(base.trips, colored.trips)).toBe(false);
    const deleted = { ...base, trips: { ...base.trips, [id]: { ...base.trips[id], deleted: true } } };
    expect(sameTrips(base.trips, deleted.trips)).toBe(false);
    const added = {
      ...base,
      trips: { ...base.trips, "oot-new-x": { ...base.trips[id], id: "oot-new-x" } },
    };
    expect(sameTrips(base.trips, added.trips)).toBe(false);
  });
});

describe("refresh pull -> merge -> compare", () => {
  it("reproduces the old loop: fresh raw-seed desk uploads on every pull", () => {
    const cloud = new Cloud(rawSeedCloud());
    const client: Client = { local: seedDoc(), dirty: false };
    const writes = runLoop(refreshOld, client, cloud, 5);
    expect(writes).toBeGreaterThanOrEqual(5);
  });

  it("fixed: fresh raw-seed desk does not upload when the cloud holds the same trips", () => {
    const cloud = new Cloud(rawSeedCloud());
    const client: Client = { local: seedDoc(), dirty: false };
    expect(runLoop(refreshFixed, client, cloud, 10)).toBe(0);
  });

  it("fixed: fresh raw-seed desk vs normalized cloud does not upload", () => {
    const cloud = new Cloud(normalizedCloud());
    const client: Client = { local: seedDoc(), dirty: false };
    expect(runLoop(refreshFixed, client, cloud, 10)).toBe(0);
  });

  it("fixed: desk holding a normalized local copy does not upload", () => {
    const cloud = new Cloud(rawSeedCloud());
    const client: Client = { local: withSeed(normalizedCloud()), dirty: false };
    expect(runLoop(refreshFixed, client, cloud, 10)).toBe(0);
  });

  it("fixed: stuck dirty flag with identical content does not upload", () => {
    const cloud = new Cloud(rawSeedCloud());
    const client: Client = { local: seedDoc(), dirty: true };
    expect(runLoop(refreshFixed, client, cloud, 10)).toBe(0);
  });

  it("fixed: realtime self-echo after our own upload does not write again", () => {
    const cloud = new Cloud(normalizedCloud());
    const id = "oot-583";
    const local = normalizedCloud();
    const edited: OutOfTownDoc = {
      ...local,
      trips: { ...local.trips, [id]: { ...local.trips[id], notes: "edited here", updatedAt: "2026-12-19T12:00:00.000Z" } },
      updatedAt: "2026-12-19T12:00:00.000Z",
    };
    const up = planUpload(edited, cloud.read(), edited);
    expect(up.write).not.toBeNull();
    cloud.write(up.write!);
    const client: Client = { local: edited, dirty: false };
    // echo of our own write, then more echoes
    expect(runLoop(refreshFixed, client, cloud, 5)).toBe(0);
    expect(cloud.writes).toBe(1);
  });

  it("fixed: a real unsynced local edit is still uploaded once", () => {
    const cloud = new Cloud(normalizedCloud());
    const local = normalizedCloud();
    const id = Object.keys(local.trips)[3];
    const edited: OutOfTownDoc = {
      ...local,
      trips: {
        ...local.trips,
        [id]: { ...local.trips[id], location: "Peoria, IL", updatedAt: "2026-12-19T13:00:00.000Z" },
      },
    };
    const client: Client = { local: edited, dirty: true };
    expect(runLoop(refreshFixed, client, cloud, 5)).toBe(1);
    expect(cloud.read()!.trips[id].location).toBe("Peoria, IL");
  });

  it("fixed: a newer edit from another desk is adopted, not overwritten", () => {
    const remote = normalizedCloud();
    const id = Object.keys(remote.trips)[5];
    remote.trips[id] = { ...remote.trips[id], notes: "other desk", updatedAt: "2026-12-19T14:00:00.000Z" };
    const cloud = new Cloud(remote);
    const client: Client = { local: normalizedCloud(), dirty: false };
    expect(runLoop(refreshFixed, client, cloud, 3)).toBe(0);
    expect(client.local.trips[id].notes).toBe("other desk");
  });

  it("fixed: missing cloud row is seeded once", () => {
    const cloud = new Cloud(null);
    const client: Client = { local: seedDoc(), dirty: false };
    refreshFixed(client, cloud);
    expect(cloud.writes).toBe(1);
    runLoop(refreshFixed, client, cloud, 5);
    expect(cloud.writes).toBe(1);
  });

  it("withSeed treats a seed trip missing from the cloud as present on both sides (unchanged behavior, no upload)", () => {
    const partial = normalizedCloud();
    const ids = Object.keys(partial.trips);
    delete partial.trips[ids[10]];
    const cloud = new Cloud(partial);
    const client: Client = { local: normalizedCloud(), dirty: false };
    expect(planRefresh(client.local, cloud.read()!).upload).toBe(false);
    expect(runLoop(refreshFixed, client, cloud, 5)).toBe(0);
  });
});

describe("automatic upload guard", () => {
  it("pauses after repeated automatic uploads and resumes after the pause or a user edit", () => {
    let t = 0;
    const guard = createAutoUploadGuard({ limit: 3, windowMs: 60_000, pauseMs: 600_000, now: () => t });
    expect(guard.allow()).toBe(true);
    expect(guard.allow()).toBe(true);
    expect(guard.allow()).toBe(true);
    expect(guard.allow()).toBe(false);
    t += 120_000;
    expect(guard.allow()).toBe(false);
    guard.reset();
    expect(guard.allow()).toBe(true);
    guard.reset();
    for (let i = 0; i < 3; i++) expect(guard.allow()).toBe(true);
    expect(guard.allow()).toBe(false);
    t += 600_001;
    expect(guard.allow()).toBe(true);
  });

  it("does not trip for occasional automatic uploads", () => {
    let t = 0;
    const guard = createAutoUploadGuard({ limit: 3, windowMs: 60_000, pauseMs: 600_000, now: () => t });
    for (let i = 0; i < 10; i++) {
      expect(guard.allow()).toBe(true);
      t += 30_000;
    }
  });
});

describe("dispatch_board realtime row filter", () => {
  it("reads the row year from new or old payloads", () => {
    expect(dispatchBoardEventYear({ new: { year: -1 }, old: {} })).toBe(-1);
    expect(dispatchBoardEventYear({ new: {}, old: { year: -1 } })).toBe(-1);
    expect(dispatchBoardEventYear({ new: { year: 2026 } })).toBe(2026);
    expect(dispatchBoardEventYear({ new: {}, old: {} })).toBeNull();
  });

  it("dispatch listener ignores Out Of Town row changes and keeps board changes", () => {
    expect(isDispatchBoardRowEvent({ eventType: "UPDATE", new: { year: -1 }, old: { year: -1 } })).toBe(false);
    expect(isDispatchBoardRowEvent({ eventType: "DELETE", new: {}, old: { year: -1 } })).toBe(false);
    expect(isDispatchBoardRowEvent({ eventType: "UPDATE", new: { year: 2026 }, old: { year: 2026 } })).toBe(true);
    expect(isDispatchBoardRowEvent({ eventType: "UPDATE", new: { year: 0 }, old: { year: 0 } })).toBe(true);
    expect(isDispatchBoardRowEvent({ new: {}, old: {} })).toBe(true);
  });
});

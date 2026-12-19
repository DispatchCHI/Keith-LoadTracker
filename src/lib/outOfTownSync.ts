/**
 * Out Of Town sync decisions (pure, so they can be unit tested).
 *
 * Why this exists: the refresh used to decide "cloud is out of date" with a raw
 * JSON.stringify comparison of trip maps. Seeded trips are not normalized, and four
 * seed rows have an end date before their start (normalizeTrip clamps those to the
 * start). A desk whose local copy was still the raw seed (fresh browser / cleared
 * storage) therefore saw merged !== remote on every pull, uploaded, and its own
 * realtime echo pulled again: an endless write loop (~every 2 s).
 *
 * Fix: compare trips in canonical form (normalized exactly like a cloud read, keys
 * sorted), and never upload when the cloud row already holds the same trips.
 */
import {
  mergeDocs,
  normalizeTrip,
  withSeed,
  type OutOfTownDoc,
  type OutOfTownTrip,
} from "./outOfTown";

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * Canonical text for one trip: the same shape a cloud read produces (normalizeTrip),
 * independent of key order. Trips normalizeTrip rejects are compared as stored.
 */
export function canonicalTrip(trip: OutOfTownTrip, id: string): string {
  return stableStringify(normalizeTrip(trip, id) ?? trip);
}

/** Canonical text for a trip map (trip ids sorted, each trip canonical). */
export function canonicalTrips(trips: Record<string, OutOfTownTrip>): string {
  const ids = Object.keys(trips).sort();
  return `{${ids.map((id) => `${JSON.stringify(id)}:${canonicalTrip(trips[id], id)}`).join(",")}}`;
}

/** True when two trip maps hold the same trips, ignoring key order and normalization-only differences. */
export function sameTrips(
  a: Record<string, OutOfTownTrip>,
  b: Record<string, OutOfTownTrip>,
): boolean {
  if (a === b) return true;
  return canonicalTrips(a) === canonicalTrips(b);
}

export type RefreshPlan = {
  /** Remote trips with any missing seed trips added. */
  remote: OutOfTownDoc;
  /** Per-trip merge of local and remote. */
  merged: OutOfTownDoc;
  /** Merged trips differ from local trips: adopt merged locally. */
  adoptMerged: boolean;
  /** Merged trips differ from what the cloud holds: the cloud needs an upload. */
  upload: boolean;
};

/** Decide what a refresh should do after pulling the cloud row. */
export function planRefresh(local: OutOfTownDoc, pulled: OutOfTownDoc): RefreshPlan {
  const remote = withSeed(pulled);
  const merged = mergeDocs(local, remote);
  return {
    remote,
    merged,
    adoptMerged: !sameTrips(merged.trips, local.trips),
    upload: !sameTrips(merged.trips, remote.trips),
  };
}

export type UploadPlan = {
  /** What to store locally (merged with anything new in the cloud), or null when local already matches. */
  adopt: OutOfTownDoc | null;
  /** Document to write, or null when the cloud row already holds these trips. */
  write: OutOfTownDoc | null;
};

/**
 * Decide what an upload should do. `next` is the document we want in the cloud;
 * `pulled` is the cloud row re-read just before writing (null = row missing).
 */
export function planUpload(
  next: OutOfTownDoc,
  pulled: OutOfTownDoc | null,
  current: OutOfTownDoc,
): UploadPlan {
  if (!pulled) return { adopt: null, write: next };
  const remote = withSeed(pulled);
  const merged = mergeDocs(next, remote);
  const adopt = current === next && !sameTrips(merged.trips, next.trips) ? merged : null;
  if (sameTrips(merged.trips, remote.trips)) return { adopt, write: null };
  return { adopt, write: { ...merged, updatedAt: next.updatedAt } };
}

/**
 * Backstop against any future refresh/echo loop: limits uploads that were not caused
 * by a user edit in this tab. Trips over the limit pause automatic uploads for a while.
 */
export function createAutoUploadGuard(options?: {
  limit?: number;
  windowMs?: number;
  pauseMs?: number;
  now?: () => number;
}) {
  const limit = options?.limit ?? 6;
  const windowMs = options?.windowMs ?? 60_000;
  const pauseMs = options?.pauseMs ?? 10 * 60_000;
  const now = options?.now ?? (() => Date.now());
  let stamps: number[] = [];
  let pausedUntil = 0;
  return {
    /** Call before an automatic upload. False = paused, do not upload. */
    allow(): boolean {
      const t = now();
      if (t < pausedUntil) return false;
      stamps = stamps.filter((s) => t - s < windowMs);
      if (stamps.length >= limit) {
        pausedUntil = t + pauseMs;
        stamps = [];
        return false;
      }
      stamps.push(t);
      return true;
    },
    /** A user edit in this tab lifts a pause. */
    reset(): void {
      stamps = [];
      pausedUntil = 0;
    },
    paused(): boolean {
      return now() < pausedUntil;
    },
  };
}

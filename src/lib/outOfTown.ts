/**
 * Out Of Town trips (drivers working or delivering away from the yard).
 *
 * Seeded once from the "Out of Town" tab of Tim's To-do list (633 trips, Apr 2023 – Dec 2026).
 * Stored and synced as one document in the existing `dispatch_board` table, row
 * year = -1 (no new table). Dispatch-board code ignores that row because its JSON
 * has no numeric `year`, so normalizeBoard() skips it on old and new builds.
 */
import seedRows from "../data/outOfTownSeed.json" with { type: "json" };

export const OUT_OF_TOWN_ROW_YEAR = -1;
export const OUT_OF_TOWN_KIND = "out-of-town";
export const OUT_OF_TOWN_STORE_KEY = "chitrader.load-tracker.out-of-town.v1";

export type OutOfTownTrip = {
  id: string;
  emp: number | null;
  driver: string;
  location: string;
  /** ISO yyyy-mm-dd */
  start: string;
  /** ISO yyyy-mm-dd */
  end: string;
  reason: string;
  notes: string;
  /** Travel notes typed into the sheet's day grid ("Personal", "Flew", "Drove"). */
  travel: string[];
  /**
   * Extra-pay status per trip day (ISO date -> color), imported once from the sheet's day grid.
   * Missing day = not entered yet, "green" = extra pay entered, "yellow" = processed.
   */
  pay?: Record<string, DayPay>;
  updatedAt: string;
  /** Soft delete: hidden everywhere, kept in the document so the removal syncs. */
  deleted?: boolean;
};

export type DayPay = "green" | "yellow";

export type OutOfTownDoc = {
  version: 1;
  trips: Record<string, OutOfTownTrip>;
  updatedAt: string;
};

export const SEED_STAMP = "2026-12-18T00:00:00.000Z";

type SeedRow = {
  id: string;
  emp?: number | null;
  driver: string;
  location: string;
  start: string;
  end: string;
  reason?: string;
  notes?: string;
  travel?: string[];
  pay?: Record<string, string>;
};

export function seedTrips(): OutOfTownTrip[] {
  return (seedRows as SeedRow[]).map((row) => ({
    id: row.id,
    emp: typeof row.emp === "number" ? row.emp : null,
    driver: row.driver,
    location: row.location,
    start: row.start,
    end: row.end,
    reason: row.reason ?? "",
    notes: row.notes ?? "",
    travel: Array.isArray(row.travel) ? row.travel : [],
    ...payField(normalizePay(row.pay)),
    updatedAt: SEED_STAMP,
  }));
}

export function seedDoc(): OutOfTownDoc {
  const trips: Record<string, OutOfTownTrip> = {};
  for (const trip of seedTrips()) trips[trip.id] = trip;
  return { version: 1, trips, updatedAt: SEED_STAMP };
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;

function normalizePay(value: unknown): Record<string, DayPay> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, DayPay> = {};
  for (const [day, v] of Object.entries(value as Record<string, unknown>)) {
    if (ISO.test(day) && (v === "green" || v === "yellow")) out[day] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

function payField(pay: Record<string, DayPay> | undefined): { pay?: Record<string, DayPay> } {
  return pay ? { pay } : {};
}

export function dayPay(trip: Pick<OutOfTownTrip, "pay">, day: string): DayPay | null {
  return trip.pay?.[day] ?? null;
}

/** Click cycle, like the Vacation tab status click: not entered -> green -> yellow -> not entered. */
export function nextDayPay(cur: DayPay | null): DayPay | null {
  if (cur === null) return "green";
  if (cur === "green") return "yellow";
  return null;
}

export function dayPayLabel(cur: DayPay | null): string {
  return cur === "green" ? "Extra pay entered" : cur === "yellow" ? "Processed" : "Not entered yet";
}

/** Trip with one day's extra-pay status changed (null clears it). */
export function withDayPay(trip: OutOfTownTrip, day: string, value: DayPay | null): OutOfTownTrip {
  const pay: Record<string, DayPay> = { ...(trip.pay ?? {}) };
  if (value) pay[day] = value;
  else delete pay[day];
  const next: OutOfTownTrip = { ...trip };
  delete next.pay;
  return { ...next, ...payField(Object.keys(pay).length ? pay : undefined) };
}

/** Every day of the trip, start through end. */
export function tripDays(trip: Pick<OutOfTownTrip, "start" | "end">): string[] {
  const n = dayCount(trip.start, trip.end);
  return Array.from({ length: Math.max(0, n) }, (_, i) => addDaysIso(trip.start, i));
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function normalizeTrip(value: unknown, id: string): OutOfTownTrip | null {
  if (!value || typeof value !== "object") return null;
  const r = value as Record<string, unknown>;
  const start = str(r.start);
  const end = str(r.end) || start;
  if (!ISO.test(start) || !ISO.test(end)) return null;
  const driver = str(r.driver).trim();
  if (!driver) return null;
  return {
    id,
    emp: typeof r.emp === "number" && Number.isFinite(r.emp) ? r.emp : null,
    driver,
    location: str(r.location).trim(),
    start,
    end: end < start ? start : end,
    reason: str(r.reason).trim(),
    notes: str(r.notes).trim(),
    travel: Array.isArray(r.travel) ? r.travel.filter((x): x is string => typeof x === "string") : [],
    ...payField(normalizePay(r.pay)),
    updatedAt: str(r.updatedAt) || SEED_STAMP,
    ...(r.deleted === true ? { deleted: true } : {}),
  };
}

/** Accepts the stored document, or null when the value is not an Out Of Town document. */
export function normalizeDoc(value: unknown): OutOfTownDoc | null {
  if (!value || typeof value !== "object") return null;
  const r = value as Record<string, unknown>;
  if (r.kind !== OUT_OF_TOWN_KIND || !r.trips || typeof r.trips !== "object") return null;
  const trips: Record<string, OutOfTownTrip> = {};
  for (const [id, raw] of Object.entries(r.trips as Record<string, unknown>)) {
    const trip = normalizeTrip(raw, id);
    if (trip) trips[id] = trip;
  }
  return { version: 1, trips, updatedAt: str(r.updatedAt) || SEED_STAMP };
}

export function docToBoard(doc: OutOfTownDoc): Record<string, unknown> {
  // Deliberately no numeric `year`, so dispatch-board normalizeBoard() skips this row.
  return { kind: OUT_OF_TOWN_KIND, version: 1, trips: doc.trips, updatedAt: doc.updatedAt };
}

/** Per-trip last-writer-wins, so edits from two desks to different trips both survive. */
export function mergeDocs(a: OutOfTownDoc, b: OutOfTownDoc): OutOfTownDoc {
  const trips: Record<string, OutOfTownTrip> = { ...a.trips };
  for (const [id, trip] of Object.entries(b.trips)) {
    const cur = trips[id];
    if (!cur || trip.updatedAt > cur.updatedAt) trips[id] = trip;
  }
  return { version: 1, trips, updatedAt: a.updatedAt > b.updatedAt ? a.updatedAt : b.updatedAt };
}

/** Adds any seeded trip the document has never seen (older docs from before the seed). */
export function withSeed(doc: OutOfTownDoc): OutOfTownDoc {
  let changed = false;
  const trips = { ...doc.trips };
  for (const trip of seedTrips()) {
    if (!trips[trip.id]) {
      trips[trip.id] = trip;
      changed = true;
    }
  }
  return changed ? { ...doc, trips } : doc;
}

export function visibleTrips(doc: OutOfTownDoc): OutOfTownTrip[] {
  return Object.values(doc.trips).filter((t) => !t.deleted);
}

export function sortTrips(trips: OutOfTownTrip[]): OutOfTownTrip[] {
  return [...trips].sort(
    (a, b) => b.start.localeCompare(a.start) || b.end.localeCompare(a.end) || a.driver.localeCompare(b.driver),
  );
}

/* ---------- display helpers ---------- */

export type ReasonKind = "working" | "delivery" | "both" | "none" | "other";

export function reasonKind(reason: string): ReasonKind {
  const t = reason.trim().toLowerCase();
  if (!t) return "none";
  const dlv = /deliv|deliver|delivr|deiliv|bring|trail|traielr|trailer|equip|stack|picking up|dropping|swapping|running tanker|part/.test(t);
  const wrk = /work/.test(t);
  if (dlv && wrk) return "both";
  if (dlv) return "delivery";
  if (wrk) return "working";
  return "other";
}

export function reasonLabel(reason: string): string {
  const kind = reasonKind(reason);
  if (kind === "working") return "Working";
  if (kind === "none") return "—";
  const raw = reason.trim();
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

const LOC_FIX: Record<string, string> = {
  "st. louis": "St. Louis, MO",
  "st, louis, mo": "St. Louis, MO",
  "st.louis, mo": "St. Louis, MO",
  "st. louis, mo": "St. Louis, MO",
  lamar: "Lamar, MO",
  "lamar, mo": "Lamar, MO",
  nashville: "Nashville, TN",
  knoxville: "Knoxville, TN",
  columbus: "Columbus, OH",
  "lily ky": "Lily, KY",
  "salt lake city": "Salt Lake City, UT",
  "fayetteville, ak": "Fayetteville, AR",
  "little rock, ak": "Little Rock, AR",
  "leeland, mi": "Zeeland, MI",
  "leland, mi": "Zeeland, MI",
  "paducky, ky": "Paducah, KY",
};

/** Standard spelling for a typed location, e.g. "st, louis, mo" -> "St. Louis, MO". */
export function normalizeLocation(value: string): string {
  const t = value.trim().replace(/\s+/g, " ");
  const key = t.toLowerCase();
  if (LOC_FIX[key]) return LOC_FIX[key];
  const m = /^(.*),\s*([A-Za-z]{2})$/.exec(t);
  if (m) return `${m[1].trim()}, ${m[2].toUpperCase()}`;
  return t;
}

/** Known drivers (standardized names) with their employee numbers, for the Add trip form. */
export function knownDrivers(trips: OutOfTownTrip[]): { driver: string; emp: number | null }[] {
  const map = new Map<string, number | null>();
  for (const t of trips) if (!map.has(t.driver)) map.set(t.driver, t.emp);
  return [...map.entries()].map(([driver, emp]) => ({ driver, emp })).sort((a, b) => a.driver.localeCompare(b.driver));
}

export function knownLocations(trips: OutOfTownTrip[]): string[] {
  return [...new Set(trips.map((t) => t.location).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const MONTH_NAMES = ["January","February","March","April","May","June","July","August","September","October","November","December"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function parts(iso: string): { y: number; m: number; d: number; wd: number } {
  const [y, m, d] = iso.split("-").map(Number);
  return { y, m, d, wd: new Date(Date.UTC(y, m - 1, d)).getUTCDay() };
}

export function md(iso: string): string {
  const p = parts(iso);
  return `${MONTHS[p.m - 1]} ${p.d}`;
}

export function mwd(iso: string): string {
  const p = parts(iso);
  return `${WEEKDAYS[p.wd]} ${MONTHS[p.m - 1]} ${p.d}`;
}

export function rangeLabel(a: string, b: string): string {
  const pa = parts(a);
  const pb = parts(b);
  if (a === b) return md(a);
  if (pa.m === pb.m && pa.y === pb.y) return `${MONTHS[pa.m - 1]} ${pa.d}–${pb.d}`;
  return `${md(a)} – ${md(b)}`;
}

export function dayCount(a: string, b: string): number {
  const pa = parts(a);
  const pb = parts(b);
  return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / 86400000) + 1;
}

export function addDaysIso(iso: string, n: number): string {
  const p = parts(iso);
  const d = new Date(Date.UTC(p.y, p.m - 1, p.d + n));
  return d.toISOString().slice(0, 10);
}

export function weekdayOf(iso: string): number {
  return parts(iso).wd;
}

export function initials(name: string): string {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p.length > 1 ? p[p.length - 1][0] : "")).toUpperCase();
}

export type TripStatus = "out" | "upcoming" | "back";

export function tripStatus(t: OutOfTownTrip, today: string): TripStatus {
  if (t.start <= today && today <= t.end) return "out";
  if (t.start > today) return "upcoming";
  return "back";
}

export function daysBetween(a: string, b: string): number {
  return dayCount(a, b) - 1;
}

export function travelLabel(value: string): string {
  const t = value.trim().toLowerCase();
  if (t === "fly" || t === "flying from syracuse") return t === "fly" ? "Flew" : "Flying from Syracuse";
  if (t === "drove") return "Drove";
  if (t.startsWith("personal")) return t.includes("vehicle") ? "Personal vehicle" : "Personal";
  return value.trim();
}

export function notesLabel(t: OutOfTownTrip): string {
  const out: string[] = [];
  if (t.notes) out.push(/^[\d,\s]+$/.test(t.notes) ? `Trailer/unit ${t.notes}` : t.notes);
  for (const g of t.travel) out.push(travelLabel(g));
  return out.join(" · ");
}

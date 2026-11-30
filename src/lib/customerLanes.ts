/** Customer lanes + 5-year contract rate books. Local persist + Supabase. */

import { CUSTOMER_LANE_SEED } from "../data/customerLaneSeed";
import { canonicalDestination } from "../data/stations";
import { isValidISODate } from "./chicagoDate";
import { isIsoAfter } from "./isoTime";
import { commodityRankLabel, tallyLabel } from "./commodity";
import { safeSetItem } from "./localStorageSafe";

/** Current persist key. v1 is read once for lanes only; its tombstones are dropped. */
export const CUSTOMER_LANES_STORE_KEY = "chitrader.load-tracker.customer-lanes.v2";
export const CUSTOMER_LANES_STORE_KEY_V1 = "chitrader.load-tracker.customer-lanes.v1";
export const CUSTOMER_LANES_TABLE = "customer_lanes";

/** Accidental board-wipe window (UTC). Matches the server-side insert trigger. */
export const ACCIDENTAL_LANE_WIPE_DELETED_AT_START_MS = Date.parse("2026-11-30T20:27:00.000Z");
export const ACCIDENTAL_LANE_WIPE_DELETED_AT_END_MS = Date.parse("2026-11-30T20:28:59.999Z");

/** Skip a reconcile that would delete more than this many lanes in one pass. */
export const MAX_CUSTOMER_LANE_RECONCILE_DELETES = 3;

export const LANE_COMMODITIES = [
  "Yard Waste",
  "Residual",
  "Recycle",
  "Cardboard",
  "Glass",
  "C&D",
  "Wood",
  "Tires",
  "Leachate (tanker)",
  "Trash (MSW)",
] as const;
export type LaneCommodity = (typeof LANE_COMMODITIES)[number];

export type CustomerLane = {
  id: string;
  customer: string;
  destination: string;
  commodity: string;
  effectiveDate: string;
  tier1: number | null;
  tier2: number | null;
  tier3: number | null;
  tier4: number | null;
  tier5: number | null;
  createdAt: string;
  updatedAt: string;
};

export type CustomerLaneInput = {
  id?: string;
  customer: string;
  destination?: string;
  commodity?: string;
  effectiveDate: string;
  tier1?: number | null;
  tier2?: number | null;
  tier3?: number | null;
  tier4?: number | null;
  tier5?: number | null;
};

export type CustomerLaneStore = {
  lanes: Record<string, CustomerLane>;
};

export type CustomerLanePersisted = {
  version: 2;
  lanes: Record<string, CustomerLane>;
  seenRemoteIds: string[];
  seededAt: string | null;
  deletedCustomerNames: string[];
  /** Lane ids the dispatcher deleted. Seed and cloud refresh must not put them back. */
  deletedLaneIds: string[];
  /** When each lane delete happened (ISO). Ids without a time are legacy deletes. */
  deletedLaneAt?: Record<string, string>;
};

/** Supabase table holding lane deletes so every desk (even a brand-new one) knows them. */
export const CUSTOMER_LANE_TOMBSTONES_TABLE = "customer_lane_tombstones";

/** updatedAt stamped on built-in (seed) lanes. */
export const SEED_LANE_STAMP = "2026-09-16T12:00:00.000Z";

/**
 * Effective time of a legacy delete (no recorded time): just after the
 * built-in stamp. It still beats an untouched built-in a stale desk
 * re-uploaded, but never a lane someone saved after the built-ins shipped.
 */
export const LEGACY_LANE_DELETE_AT = "2026-09-16T12:00:00.001Z";

export type CustomerLaneRow = {
  id: string;
  customer: string;
  destination: string | null;
  commodity: string | null;
  effective_date: string;
  tier1: number | string | null;
  tier2: number | string | null;
  tier3: number | string | null;
  tier4: number | string | null;
  tier5: number | string | null;
  created_at: string;
  updated_at: string;
};

function nowIso(at?: string): string {
  return at ?? new Date().toISOString();
}

function newId(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return `cl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function dollarsToCents(raw: number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (!Number.isFinite(raw) || raw < 0) return null;
  return Math.round(raw * 100);
}

export function centsToDollars(cents: number): number {
  return cents / 100;
}

export function parseMoney(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
    return Math.round(raw * 100) / 100;
  }
  if (typeof raw === "string" && raw.trim()) {
    const n = Number(raw.replace(/[$,\s]/g, ""));
    if (Number.isFinite(n) && n >= 0) return Math.round(n * 100) / 100;
  }
  return null;
}

export function cleanPlaceName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/\s+/g, " ").trim();
}

export function normalizePlaceName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\bde kalb\b/g, "dekalb")
    .replace(/\bdek alb\b/g, "dekalb")
    .replace(/\bwinnebego\b/g, "winnebago")
    .replace(/\bnewton county\b/g, "newton")
    .replace(/\bchristiansen farms\b/g, "christiansen")
    .replace(/\btrash loads?\b/g, " ")
    .replace(/\bmsw\b/g, " ")
    .replace(/\bstreet\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function placesMatch(a: string, b: string): boolean {
  const ka = normalizePlaceName(a);
  const kb = normalizePlaceName(b);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  if (ka.startsWith(kb) || kb.startsWith(ka)) return ka.length >= 3 && kb.length >= 3;
  return false;
}

/**
 * Same destination for chip highlight and lane cascade.
 * Case, aliases (Dekalb San / Dekalb Sanitary), and normalized equivalents
 * match. A shorter name is not a longer one: DeKalb is not Dekalb Sanitary.
 */
export function laneDestinationsMatch(a: string, b: string): boolean {
  const left = canonicalDestination(a);
  const right = canonicalDestination(b);
  if (!left.trim() || !right.trim()) return false;
  if (left === right) return true;
  const ka = normalizePlaceName(left);
  const kb = normalizePlaceName(right);
  return Boolean(ka && ka === kb);
}

export function laneCommodityKey(raw: string): string {
  const label = tallyLabel(raw);
  if (label === "LEACHATE") return "leachate";
  if (
    label === "WOOD" ||
    label === "RECYCLE" ||
    label === "YARD" ||
    label === "RESIDUAL" ||
    label === "CARDBOARD" ||
    label === "GLASS" ||
    label === "C&D" ||
    label === "TIRES" ||
    /walking|\bwf\b|recycle|yard|residual|residue|cardboard|glass|wood/.test(
      raw.toLowerCase(),
    )
  ) {
    return "walking-floor";
  }
  if (label === "TRASH") return "trash";
  return normalizePlaceName(raw);
}

export function commoditiesMatch(a: string, b: string): boolean {
  return laneCommodityKey(a) === laneCommodityKey(b);
}

export function commodityChipKey(raw: string): string {
  const label = tallyLabel(raw);
  if (label) return label;
  return normalizePlaceName(raw);
}

export function commoditiesSameChip(a: string, b: string): boolean {
  const ka = commodityChipKey(a);
  const kb = commodityChipKey(b);
  if (!ka || !kb) return false;
  return ka === kb;
}

export function isLaneStub(lane: CustomerLane): boolean {
  return !lane.destination.trim();
}

export function laneHasRates(lane: CustomerLane): boolean {
  return [lane.tier1, lane.tier2, lane.tier3, lane.tier4, lane.tier5].some(
    (n) => n !== null && n !== undefined,
  );
}

export function tierDollars(lane: CustomerLane, tier: 1 | 2 | 3 | 4 | 5): number | null {
  if (tier === 1) return lane.tier1;
  if (tier === 2) return lane.tier2;
  if (tier === 3) return lane.tier3;
  if (tier === 4) return lane.tier4;
  return lane.tier5;
}

export function emptyCustomerLaneStore(): CustomerLaneStore {
  return { lanes: {} };
}

/**
 * An empty cloud pull is not a board wipe when this desk has already
 * seen lanes in Supabase. An unauthenticated or RLS-empty read returns
 * the same [] as a truly empty table, and treating it as "every lane
 * was deleted" will tombstone the local copy and then delete the cloud
 * rows on the next signed-in refresh.
 */
export function shouldSkipEmptyCustomerLanePull(remoteLaneCount: number, seenRemoteCount: number): boolean {
  return remoteLaneCount === 0 && seenRemoteCount > 0;
}

/** True when deleted_at falls in the 2026-11-30 20:27–20:28 UTC wipe window. */
export function isAccidentalCustomerLaneWipeTombstone(deletedAt: string | null | undefined): boolean {
  if (!deletedAt) return false;
  const ms = Date.parse(deletedAt);
  if (!Number.isFinite(ms)) return false;
  return ms >= ACCIDENTAL_LANE_WIPE_DELETED_AT_START_MS && ms <= ACCIDENTAL_LANE_WIPE_DELETED_AT_END_MS;
}

/** Drop wipe-window tombstones. Ids with no time, or a time outside the window, are kept. */
export function purgeAccidentalCustomerLaneWipeTombstones(
  deletedLaneIds: Iterable<string>,
  deletedLaneAt: Record<string, string> | undefined,
): { deletedLaneIds: string[]; deletedLaneAt: Record<string, string> } {
  const atIn = deletedLaneAt ?? {};
  const keptAt: Record<string, string> = {};
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const id of deletedLaneIds) {
    if (!id || seen.has(id)) continue;
    if (isAccidentalCustomerLaneWipeTombstone(atIn[id])) continue;
    seen.add(id);
    ids.push(id);
    if (atIn[id]) keptAt[id] = atIn[id];
  }
  for (const [id, at] of Object.entries(atIn)) {
    if (!id || seen.has(id)) continue;
    if (isAccidentalCustomerLaneWipeTombstone(at)) continue;
    seen.add(id);
    ids.push(id);
    keptAt[id] = at;
  }
  return { deletedLaneIds: ids, deletedLaneAt: keptAt };
}

export function purgeWipeTombstoneMap(
  tombs: Record<string, string> | null | undefined,
): Record<string, string> {
  if (!tombs) return {};
  const out: Record<string, string> = {};
  for (const [id, at] of Object.entries(tombs)) {
    if (!id || isAccidentalCustomerLaneWipeTombstone(at)) continue;
    out[id] = at;
  }
  return out;
}


export function seedLaneId(customer: string, destination: string, commodity: string, effectiveDate: string): string {
  const slug = (s: string) =>
    normalizePlaceName(s).replace(/\s+/g, "-") || "stub";
  return `cl-${slug(customer)}-${slug(destination)}-${laneCommodityKey(commodity)}-${effectiveDate}`;
}

export function lanesFromSeed(at = SEED_LANE_STAMP): CustomerLane[] {
  return CUSTOMER_LANE_SEED.map((row) => {
    const customer = cleanPlaceName(row.customer);
    const destination = cleanPlaceName(row.destination);
    const commodity = cleanPlaceName(row.commodity) || "Trash (MSW)";
    return {
      id: seedLaneId(customer, destination, commodity, row.effectiveDate),
      customer,
      destination,
      commodity,
      effectiveDate: row.effectiveDate,
      tier1: row.tiers?.[0] ?? null,
      tier2: row.tiers?.[1] ?? null,
      tier3: row.tiers?.[2] ?? null,
      tier4: row.tiers?.[3] ?? null,
      tier5: row.tiers?.[4] ?? null,
      createdAt: at,
      updatedAt: at,
    };
  });
}

export function storeFromLanes(lanes: readonly CustomerLane[]): CustomerLaneStore {
  const next: Record<string, CustomerLane> = {};
  for (const lane of lanes) next[lane.id] = lane;
  return { lanes: next };
}

export function seededCustomerLaneStore(at?: string): CustomerLaneStore {
  return storeFromLanes(lanesFromSeed(at));
}

export function cleanCustomerLane(raw: unknown): CustomerLane | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const customer = cleanPlaceName(rec.customer);
  if (!customer) return null;
  const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : null;
  if (!id) return null;
  const effectiveDate =
    typeof rec.effectiveDate === "string"
      ? rec.effectiveDate
      : typeof rec.effective_date === "string"
        ? rec.effective_date
        : "";
  if (!isValidISODate(effectiveDate)) return null;
  const createdAt =
    typeof rec.createdAt === "string" && rec.createdAt
      ? rec.createdAt
      : typeof rec.created_at === "string" && rec.created_at
        ? rec.created_at
        : nowIso();
  const updatedAt =
    typeof rec.updatedAt === "string" && rec.updatedAt
      ? rec.updatedAt
      : typeof rec.updated_at === "string" && rec.updated_at
        ? rec.updated_at
        : createdAt;
  return {
    id,
    customer,
    destination: cleanPlaceName(rec.destination),
    commodity: cleanPlaceName(rec.commodity) || "Trash (MSW)",
    effectiveDate,
    tier1: parseMoney(rec.tier1),
    tier2: parseMoney(rec.tier2),
    tier3: parseMoney(rec.tier3),
    tier4: parseMoney(rec.tier4),
    tier5: parseMoney(rec.tier5),
    createdAt,
    updatedAt,
  };
}

function emptyCustomerLanePersisted(): CustomerLanePersisted {
  return {
    version: 2,
    lanes: {},
    seenRemoteIds: [],
    seededAt: null,
    deletedCustomerNames: [],
    deletedLaneIds: [],
    deletedLaneAt: {},
  };
}

function parsePersistedLanes(parsed: Partial<CustomerLanePersisted>): Record<string, CustomerLane> {
  const lanes: Record<string, CustomerLane> = {};
  if (parsed.lanes && typeof parsed.lanes === "object") {
    for (const value of Object.values(parsed.lanes)) {
      const cleaned = cleanCustomerLane(value);
      if (cleaned) lanes[cleaned.id] = cleaned;
    }
  }
  return lanes;
}

function parseDeletedCustomerNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [
    ...new Set(
      raw
        .filter((name): name is string => typeof name === "string")
        .map((name) => normalizePlaceName(name))
        .filter(Boolean),
    ),
  ];
}

export function parseDeletedLaneAt(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [id, at] of Object.entries(raw as Record<string, unknown>)) {
    if (id && typeof at === "string" && Number.isFinite(Date.parse(at))) out[id] = at;
  }
  return out;
}

function parseIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [
    ...new Set(raw.filter((id): id is string => typeof id === "string" && id.length > 0)),
  ];
}

export function readCustomerLanePersisted(): CustomerLanePersisted {
  try {
    const rawV2 = localStorage.getItem(CUSTOMER_LANES_STORE_KEY);
    if (rawV2) {
      const parsed = JSON.parse(rawV2) as Partial<CustomerLanePersisted>;
      const purged = purgeAccidentalCustomerLaneWipeTombstones(
        parseIdList(parsed.deletedLaneIds),
        parseDeletedLaneAt(parsed.deletedLaneAt),
      );
      return {
        version: 2,
        lanes: parsePersistedLanes(parsed),
        seenRemoteIds: parseIdList(parsed.seenRemoteIds),
        seededAt: typeof parsed.seededAt === "string" ? parsed.seededAt : null,
        deletedCustomerNames: parseDeletedCustomerNames(parsed.deletedCustomerNames),
        deletedLaneIds: purged.deletedLaneIds,
        deletedLaneAt: purged.deletedLaneAt,
      };
    }
    // One-time carry of lanes / seen ids from v1. Tombstones stay behind so
    // a desk that recorded the 2026-11-30 wipe cannot replay them.
    const rawV1 = localStorage.getItem(CUSTOMER_LANES_STORE_KEY_V1);
    if (!rawV1) return emptyCustomerLanePersisted();
    const parsed = JSON.parse(rawV1) as Partial<CustomerLanePersisted>;
    return {
      version: 2,
      lanes: parsePersistedLanes(parsed),
      seenRemoteIds: parseIdList(parsed.seenRemoteIds),
      seededAt: typeof parsed.seededAt === "string" ? parsed.seededAt : null,
      deletedCustomerNames: parseDeletedCustomerNames(parsed.deletedCustomerNames),
      deletedLaneIds: [],
      deletedLaneAt: {},
    };
  } catch {
    return emptyCustomerLanePersisted();
  }
}

export function writeCustomerLanePersisted(next: CustomerLanePersisted): void {
  safeSetItem(CUSTOMER_LANES_STORE_KEY, JSON.stringify(next));
}

export function rowToCustomerLane(row: CustomerLaneRow): CustomerLane | null {
  return cleanCustomerLane({
    id: row.id,
    customer: row.customer,
    destination: row.destination ?? "",
    commodity: row.commodity ?? "Trash (MSW)",
    effectiveDate: row.effective_date?.slice(0, 10),
    tier1: row.tier1,
    tier2: row.tier2,
    tier3: row.tier3,
    tier4: row.tier4,
    tier5: row.tier5,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

export function customerLaneToRow(lane: CustomerLane, userId: string | null) {
  return {
    id: lane.id,
    customer: lane.customer,
    destination: lane.destination,
    commodity: lane.commodity,
    effective_date: lane.effectiveDate,
    tier1: lane.tier1,
    tier2: lane.tier2,
    tier3: lane.tier3,
    tier4: lane.tier4,
    tier5: lane.tier5,
    created_at: lane.createdAt,
    updated_at: lane.updatedAt,
    created_by: userId,
  };
}

export function upsertCustomerLane(
  store: CustomerLaneStore,
  input: CustomerLaneInput,
  at?: string,
): { store: CustomerLaneStore; lane: CustomerLane | null } {
  const customer = cleanPlaceName(input.customer);
  if (!customer) return { store, lane: null };
  if (!isValidISODate(input.effectiveDate)) return { store, lane: null };
  const stamp = nowIso(at);
  const destination = cleanPlaceName(input.destination ?? "");
  const commodity = cleanPlaceName(input.commodity) || "Trash (MSW)";
  let prev = input.id ? store.lanes[input.id] : undefined;
  if (!prev) {
    prev = Object.values(store.lanes).find(
      (lane) =>
        placesMatch(lane.customer, customer) &&
        placesMatch(lane.destination, destination) &&
        commoditiesSameChip(lane.commodity, commodity) &&
        lane.effectiveDate === input.effectiveDate,
    );
  }
  const lane: CustomerLane = {
    id: input.id ?? prev?.id ?? newId(),
    customer,
    destination: destination || prev?.destination || "",
    commodity: commodity || prev?.commodity || "Trash (MSW)",
    effectiveDate: input.effectiveDate,
    tier1: input.tier1 !== undefined ? parseMoney(input.tier1) : (prev?.tier1 ?? null),
    tier2: input.tier2 !== undefined ? parseMoney(input.tier2) : (prev?.tier2 ?? null),
    tier3: input.tier3 !== undefined ? parseMoney(input.tier3) : (prev?.tier3 ?? null),
    tier4: input.tier4 !== undefined ? parseMoney(input.tier4) : (prev?.tier4 ?? null),
    tier5: input.tier5 !== undefined ? parseMoney(input.tier5) : (prev?.tier5 ?? null),
    createdAt: prev?.createdAt ?? stamp,
    updatedAt: stamp,
  };
  return { store: { lanes: { ...store.lanes, [lane.id]: lane } }, lane };
}

export function removeCustomerLane(
  store: CustomerLaneStore,
  id: string,
): { store: CustomerLaneStore; removed: CustomerLane | null } {
  const removed = store.lanes[id] ?? null;
  if (!removed) return { store, removed: null };
  const lanes = { ...store.lanes };
  delete lanes[id];
  return { store: { lanes }, removed };
}

export type RenameCustomerStatus = "ok" | "unchanged" | "missing" | "collision" | "empty";

/**
 * Change the display name on every lane for this customer.
 * Lane ids, destinations, commodities, contract dates, and tier rates stay put.
 * Does not tombstone the old name — a rename is not a delete, and seed rows
 * keep their ids so they are not re-inserted under the previous name.
 */
export function renameCustomerLanes(
  store: CustomerLaneStore,
  fromName: string,
  toName: string,
  at?: string,
): { store: CustomerLaneStore; lanes: CustomerLane[]; status: RenameCustomerStatus } {
  const from = cleanPlaceName(fromName);
  const to = cleanPlaceName(toName);
  if (!from || !to) return { store, lanes: [], status: "empty" };

  const matches = Object.values(store.lanes).filter((lane) => placesMatch(lane.customer, from));
  if (!matches.length) return { store, lanes: [], status: "missing" };

  const collides = Object.values(store.lanes).some(
    (lane) => placesMatch(lane.customer, to) && !placesMatch(lane.customer, from),
  );
  if (collides) return { store, lanes: [], status: "collision" };

  if (matches.every((lane) => lane.customer === to)) {
    return { store, lanes: [], status: "unchanged" };
  }

  const stamp = nowIso(at);
  const lanes = { ...store.lanes };
  const updated: CustomerLane[] = [];
  for (const lane of matches) {
    if (lane.customer === to) continue;
    const next: CustomerLane = { ...lane, customer: to, updatedAt: stamp };
    lanes[lane.id] = next;
    updated.push(next);
  }
  return { store: { lanes }, lanes: updated, status: "ok" };
}

export function removeCustomerByName(
  store: CustomerLaneStore,
  customerName: string,
): { store: CustomerLaneStore; removedIds: string[] } {
  const name = cleanPlaceName(customerName);
  if (!name) return { store, removedIds: [] };
  const lanes = { ...store.lanes };
  const removedIds: string[] = [];
  for (const [id, lane] of Object.entries(lanes)) {
    if (!placesMatch(lane.customer, name)) continue;
    delete lanes[id];
    removedIds.push(id);
  }
  return { store: { lanes }, removedIds };
}

export function isSpecialtyBoardCommodity(commodity: string): boolean {
  const key = laneCommodityKey(commodity);
  return key === "leachate" || key === "walking-floor";
}

export function customersWithSpecialtyLanes(store: CustomerLaneStore): string[] {
  const names = new Set<string>();
  for (const lane of Object.values(store.lanes)) {
    if (isLaneStub(lane)) continue;
    if (!isSpecialtyBoardCommodity(lane.commodity)) continue;
    names.add(lane.customer);
  }
  return [...names].sort((a, b) => a.localeCompare(b, "en"));
}

export function specialtyDestinationsForCustomer(
  store: CustomerLaneStore,
  customer: string,
): string[] {
  const rows = Object.values(store.lanes)
    .filter(
      (lane) =>
        !isLaneStub(lane) &&
        placesMatch(lane.customer, customer) &&
        isSpecialtyBoardCommodity(lane.commodity),
    )
    .sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const lane of rows) {
    const dest = lane.destination.trim();
    const key = normalizePlaceName(dest);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(dest);
  }
  return out;
}

export function customersWithRealLanes(store: CustomerLaneStore): string[] {
  const names = new Set<string>();
  for (const lane of Object.values(store.lanes)) {
    if (isLaneStub(lane)) continue;
    names.add(lane.customer);
  }
  return [...names].sort((a, b) => a.localeCompare(b, "en"));
}

export function customerNames(store: CustomerLaneStore): string[] {
  const names = new Set<string>();
  for (const lane of Object.values(store.lanes)) names.add(lane.customer);
  return [...names].sort((a, b) => a.localeCompare(b, "en"));
}

export function lanesForCustomer(store: CustomerLaneStore, customer: string): CustomerLane[] {
  return Object.values(store.lanes)
    .filter((lane) => placesMatch(lane.customer, customer))
    .sort((a, b) => {
      const dest = a.destination.localeCompare(b.destination, "en");
      if (dest) return dest;
      const com = a.commodity.localeCompare(b.commodity, "en");
      if (com) return com;
      return b.effectiveDate.localeCompare(a.effectiveDate);
    });
}

export function rateForLoad(
  store: CustomerLaneStore,
  pickup: string,
  destination: string,
  commodity: string,
  date: string,
): CustomerLane | null {
  if (!isValidISODate(date)) return null;
  let best: CustomerLane | null = null;
  for (const lane of Object.values(store.lanes)) {
    if (isLaneStub(lane)) continue;
    if (!laneHasRates(lane)) continue;
    if (lane.effectiveDate > date) continue;
    if (!placesMatch(lane.customer, pickup)) continue;
    if (!placesMatch(lane.destination, destination)) continue;
    if (!commoditiesMatch(lane.commodity, commodity)) continue;
    if (!best || lane.effectiveDate > best.effectiveDate) best = lane;
  }
  return best;
}

export function mergeSeededLanes(
  store: CustomerLaneStore,
  at?: string,
  deletedCustomerNames?: Iterable<string>,
  deletedLaneIds?: Iterable<string>,
): CustomerLaneStore {
  const deleted = new Set(
    [...(deletedCustomerNames ?? [])]
      .map((name) => normalizePlaceName(name))
      .filter(Boolean),
  );
  const droppedLanes = new Set(deletedLaneIds ?? []);
  const seeded = lanesFromSeed(at);
  const lanes = { ...store.lanes };
  for (const row of seeded) {
    if (droppedLanes.has(row.id)) continue;
    if (deleted.has(normalizePlaceName(row.customer))) continue;
    if (!lanes[row.id]) lanes[row.id] = row;
  }
  return { lanes };
}

export type CustomerLaneReconcile = {
  local: CustomerLaneStore;
  remote: CustomerLaneStore;
  seenRemoteIds: Iterable<string>;
  deletedCustomerNames: Iterable<string>;
  deletedLaneIds: Iterable<string>;
  /** Local delete times (ISO). Ids in deletedLaneIds without a time are legacy. */
  deletedLaneAt?: Record<string, string>;
  /**
   * Lane deletes recorded in Supabase (id -> deleted_at). null when the
   * tombstone table is not there yet: fall back to this desk's own memory.
   */
  remoteTombstones?: Record<string, string> | null;
  /**
   * Lane ids the dispatcher deleted during this browser session. Only these
   * are pushed to the cloud tombstone table — leftover local tombs are not.
   */
  sessionDeletedLaneIds?: Iterable<string>;
  /** Stamp for deletes this reconcile discovers. Defaults to now. */
  now?: string;
};

/**
 * Merge a cloud pull with this device.
 * A deleted lane stays deleted: seed rows do not return, a remote copy is
 * deleted again, and a lane that disappeared from the cloud is not uploaded.
 *
 * Deletes are shared through the cloud tombstone table, so a brand-new or
 * stale desk cannot re-upload a built-in lane another desk deleted. A delete
 * only wins over a cloud lane that is older than it (parsed instants, not
 * string order); a lane saved after the delete wins and clears it.
 */
export function reconcileCustomerLanes(input: CustomerLaneReconcile): {
  lanes: Record<string, CustomerLane>;
  upload: CustomerLane[];
  deleteIds: string[];
  deletedLaneIds: string[];
  deletedLaneAt: Record<string, string>;
  /** Deletes the cloud tombstone table does not have yet (id -> deleted_at). */
  tombstonesToPush: Record<string, string>;
} {
  const now = input.now ?? new Date().toISOString();
  const deletedCustomers = new Set(
    [...input.deletedCustomerNames].map((name) => normalizePlaceName(name)).filter(Boolean),
  );
  const seen = new Set(input.seenRemoteIds);
  const sessionDeleted = new Set(input.sessionDeletedLaneIds ?? []);
  const localPurged = purgeAccidentalCustomerLaneWipeTombstones(
    input.deletedLaneIds,
    input.deletedLaneAt,
  );
  const remoteTombs = purgeWipeTombstoneMap(input.remoteTombstones);
  const customerGone = (lane: CustomerLane) =>
    deletedCustomers.has(normalizePlaceName(lane.customer));

  // id -> delete time; null = legacy local delete with no time.
  const tombs = new Map<string, string | null>();
  for (const id of localPurged.deletedLaneIds) tombs.set(id, localPurged.deletedLaneAt[id] ?? null);
  for (const [id, at] of Object.entries(remoteTombs)) {
    if (isAccidentalCustomerLaneWipeTombstone(at)) continue;
    const mine = tombs.get(id);
    if (mine == null || isIsoAfter(at, mine)) tombs.set(id, at);
  }
  const tombWins = (id: string, lane: CustomerLane) =>
    isIsoAfter(tombs.get(id) ?? LEGACY_LANE_DELETE_AT, lane.updatedAt);

  const lanes: Record<string, CustomerLane> = {};
  const upload: CustomerLane[] = [];
  const deleteIds: string[] = [];

  for (const [id, lane] of Object.entries(input.remote.lanes)) {
    if (customerGone(lane)) {
      deleteIds.push(id);
      continue;
    }
    if (tombs.has(id)) {
      if (tombWins(id, lane)) {
        deleteIds.push(id);
        continue;
      }
      // Saved again after the delete: the lane wins, the delete is dropped.
      tombs.delete(id);
    }
    lanes[id] = lane;
  }

  for (const lane of Object.values(input.local.lanes)) {
    if (customerGone(lane)) {
      if (!deleteIds.includes(lane.id)) deleteIds.push(lane.id);
      continue;
    }
    if (tombs.has(lane.id)) {
      if (!deleteIds.includes(lane.id) && input.remote.lanes[lane.id]) deleteIds.push(lane.id);
      continue;
    }
    const remoteLane = input.remote.lanes[lane.id];
    if (!remoteLane) {
      if (seen.has(lane.id)) {
        tombs.set(lane.id, now);
        continue;
      }
      lanes[lane.id] = lane;
      upload.push(lane);
      continue;
    }
    if (isIsoAfter(lane.updatedAt, remoteLane.updatedAt)) {
      lanes[lane.id] = lane;
      upload.push(lane);
    }
  }

  const vanishedDiscoveries = [...tombs.entries()]
    .filter(([id, at]) => at === now && !localPurged.deletedLaneAt[id] && !remoteTombs[id] && !sessionDeleted.has(id))
    .map(([id]) => id);
  if (vanishedDiscoveries.length > MAX_CUSTOMER_LANE_RECONCILE_DELETES) {
    console.warn(
      `customer_lanes reconcile would tombstone ${vanishedDiscoveries.length} missing lanes in one pass; skip`,
    );
    for (const id of vanishedDiscoveries) tombs.delete(id);
  }

  if (deleteIds.length > MAX_CUSTOMER_LANE_RECONCILE_DELETES) {
    console.warn(
      `customer_lanes reconcile would delete ${deleteIds.length} lanes in one pass; skip`,
    );
    for (const id of deleteIds) {
      const remoteLane = input.remote.lanes[id];
      if (remoteLane) lanes[id] = remoteLane;
      if (!sessionDeleted.has(id)) tombs.delete(id);
    }
    deleteIds.length = 0;
  }

  const beforeSeed = new Set(Object.keys(lanes));
  const seeded = mergeSeededLanes({ lanes }, undefined, deletedCustomers, tombs.keys());
  for (const lane of Object.values(seeded.lanes)) {
    if (beforeSeed.has(lane.id) || input.remote.lanes[lane.id]) continue;
    upload.push(lane);
  }

  const deletedLaneAt: Record<string, string> = {};
  const tombstonesToPush: Record<string, string> = {};
  for (const [id, at] of [...tombs.entries()]) {
    if (isAccidentalCustomerLaneWipeTombstone(at)) {
      tombs.delete(id);
      continue;
    }
    // Legacy deletes get a real time the first time they are shared.
    const stamped = at ?? now;
    deletedLaneAt[id] = stamped;
    const remoteAt = remoteTombs[id];
    // Only push tombs for deletes the dispatcher made in this session.
    if (
      sessionDeleted.has(id) &&
      !isAccidentalCustomerLaneWipeTombstone(stamped) &&
      input.remoteTombstones !== null &&
      (!remoteAt || isIsoAfter(stamped, remoteAt))
    ) {
      tombstonesToPush[id] = stamped;
    }
  }

  return {
    lanes: seeded.lanes,
    upload,
    deleteIds,
    deletedLaneIds: [...tombs.keys()],
    deletedLaneAt,
    tombstonesToPush,
  };
}

export function currentLanesByCustomer(store: CustomerLaneStore, asOf: string): CustomerLane[] {
  const best = new Map<string, CustomerLane>();
  for (const lane of Object.values(store.lanes)) {
    if (lane.effectiveDate > asOf) continue;
    const key = `${normalizePlaceName(lane.customer)}|${normalizePlaceName(lane.destination)}|${commodityChipKey(lane.commodity)}`;
    const prev = best.get(key);
    if (!prev || lane.effectiveDate > prev.effectiveDate) best.set(key, lane);
  }
  return [...best.values()].sort((a, b) => {
    const c = a.customer.localeCompare(b.customer, "en");
    if (c) return c;
    return a.destination.localeCompare(b.destination, "en");
  });
}

export function commoditiesForCustomer(
  store: CustomerLaneStore,
  customer: string,
  asOf: string,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const lane of Object.values(store.lanes)) {
    if (isLaneStub(lane)) continue;
    if (lane.effectiveDate > asOf) continue;
    if (!placesMatch(lane.customer, customer)) continue;
    const key = commodityChipKey(lane.commodity);
    if (!key || seen.has(key)) continue;
    const label = commodityRankLabel(lane.commodity) || lane.commodity.trim();
    if (!label) continue;
    seen.add(key);
    out.push(label);
  }
  return out.sort((a, b) => a.localeCompare(b, "en"));
}

export function destinationsForCustomer(
  store: CustomerLaneStore,
  customer: string,
  commodity: string,
  asOf: string,
): string[] {
  if (!commodity.trim()) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const lane of currentLanesByCustomer(store, asOf)) {
    if (isLaneStub(lane)) continue;
    if (!placesMatch(lane.customer, customer)) continue;
    if (!commoditiesSameChip(lane.commodity, commodity)) continue;
    const dest = lane.destination.trim();
    const key = normalizePlaceName(dest);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(dest);
  }
  return out.sort((a, b) => a.localeCompare(b, "en"));
}

function pickPreferredCommodity(commodities: string[], preferred = ""): string {
  if (!commodities.length) return "";
  if (preferred.trim()) {
    const keep = commodities.find((c) => commoditiesSameChip(c, preferred));
    if (keep) return keep;
  }
  const trash = commodities.find((c) => commoditiesSameChip(c, "Trash (MSW)"));
  return trash ?? commodities[0];
}

export type LaneRouteLoad = {
  pickup: string;
  commodity: string;
  destination: string;
  stationId?: string;
};

/** Valid commodity→destination pairs for a customer as of a date (lane book only). */
export function lanePairsForCustomer(
  store: CustomerLaneStore,
  customer: string,
  asOf: string,
): { commodity: string; destination: string }[] {
  const out: { commodity: string; destination: string }[] = [];
  const seen = new Set<string>();
  for (const lane of currentLanesByCustomer(store, asOf)) {
    if (isLaneStub(lane)) continue;
    if (!placesMatch(lane.customer, customer)) continue;
    const commodity = commodityRankLabel(lane.commodity) || lane.commodity.trim();
    const destination = lane.destination.trim();
    if (!commodity || !destination) continue;
    const key = `${commodityChipKey(commodity)}|${normalizePlaceName(destination)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ commodity, destination });
  }
  return out;
}

/**
 * On pickup select: most-logged valid lane combo for that customer.
 * If no history, prefer Trash + that lane's destination; else first valid pair.
 */
export function defaultCustomerLaneRoute(
  store: CustomerLaneStore,
  customer: string,
  asOf: string,
  loads: readonly LaneRouteLoad[] = [],
): { commodity: string; destination: string } {
  const pairs = lanePairsForCustomer(store, customer, asOf);
  if (!pairs.length) return { commodity: "", destination: "" };

  const counts = new Map<string, number>();
  for (const load of loads) {
    const pickup = cleanPlaceName(load.pickup);
    if (!pickup || !placesMatch(pickup, customer)) continue;
    const commodity = cleanPlaceName(load.commodity);
    const destination = cleanPlaceName(load.destination);
    if (!commodity || !destination) continue;
    const hit = pairs.find(
      (pair) =>
        commoditiesSameChip(pair.commodity, commodity) &&
        laneDestinationsMatch(pair.destination, destination),
    );
    if (!hit) continue;
    const key = `${commodityChipKey(hit.commodity)}|${normalizePlaceName(hit.destination)}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  let best: { commodity: string; destination: string } | null = null;
  let bestCount = 0;
  for (const pair of pairs) {
    const key = `${commodityChipKey(pair.commodity)}|${normalizePlaceName(pair.destination)}`;
    const n = counts.get(key) ?? 0;
    if (n > bestCount) {
      bestCount = n;
      best = pair;
    }
  }
  if (best && bestCount > 0) return best;

  const trashPairs = pairs.filter((pair) => commoditiesSameChip(pair.commodity, "Trash (MSW)"));
  if (trashPairs.length) {
    return [...trashPairs].sort((a, b) =>
      a.destination.localeCompare(b.destination, "en"),
    )[0];
  }
  return [...pairs].sort((a, b) => {
    const byCom = a.commodity.localeCompare(b.commodity, "en");
    if (byCom) return byCom;
    return a.destination.localeCompare(b.destination, "en");
  })[0];
}

export function cascadeCustomerLaneRoute(
  store: CustomerLaneStore,
  customer: string,
  commodity: string,
  destination: string,
  asOf: string,
): { commodity: string; destination: string } {
  const commodities = commoditiesForCustomer(store, customer, asOf);
  if (!commodities.length) return { commodity: "", destination: "" };
  const nextCommodity = pickPreferredCommodity(commodities, commodity);
  const destinations = destinationsForCustomer(store, customer, nextCommodity, asOf);
  if (!destinations.length) return { commodity: nextCommodity, destination: "" };
  const kept = destinations.find((d) => laneDestinationsMatch(d, destination));
  return { commodity: nextCommodity, destination: kept ?? destinations[0] };
}

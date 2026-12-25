import type { Load } from "../types";
import { isIsoAfter } from "./isoTime";

export const QUEUE_KEY = "chitrader.load-tracker.queue.v1";

export const NON_EXPLICIT_REMOTE_DELETE_WARN =
  "[load-sync] BLOCKED non-explicit remote DELETE";

export type QueueOp =
  | { opId: string; kind: "upsert"; load: Load; queuedAt: string }
  | {
      opId: string;
      kind: "delete";
      loadId: string;
      queuedAt: string;
      /** Set only by `deleteLoad`. Implicit/legacy deletes must never hit Supabase. */
      explicit?: boolean;
    };

export function warnNonExplicitRemoteDelete(id: string, reason: string): void {
  console.warn(
    `${NON_EXPLICIT_REMOTE_DELETE_WARN} id=${id} reason=${reason}. Remote load deletion is opt-in (UI deleteLoad) only.`,
  );
}

export function isExplicitDeleteOp(
  op: QueueOp,
): op is Extract<QueueOp, { kind: "delete" }> & { explicit: true } {
  return op.kind === "delete" && op.explicit === true;
}

export function readQueue(): QueueOp[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as QueueOp[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function writeQueue(ops: QueueOp[]): void {
  localStorage.setItem(QUEUE_KEY, JSON.stringify(ops));
}

export function enqueueUpserts(loads: readonly Load[]): QueueOp[] {
  if (loads.length === 0) return readQueue();
  if (loads.length === 1) return enqueueUpsert(loads[0]!);
  const ops = readQueue();
  const byId = new Map<string, Load>();
  for (const load of loads) byId.set(load.id, load);
  const now = new Date().toISOString();
  const replaced = new Set<string>();
  const next: QueueOp[] = [];
  for (const op of ops) {
    if (op.kind === "delete" && byId.has(op.loadId)) continue;
    if (op.kind === "upsert" && byId.has(op.load.id)) {
      if (replaced.has(op.load.id)) continue;
      replaced.add(op.load.id);
      next.push({
        opId: op.opId,
        kind: "upsert",
        load: byId.get(op.load.id)!,
        queuedAt: op.queuedAt,
      });
      continue;
    }
    next.push(op);
  }
  for (const [id, load] of byId) {
    if (replaced.has(id)) continue;
    next.push({
      opId: crypto.randomUUID(),
      kind: "upsert",
      load,
      queuedAt: now,
    });
  }
  writeQueue(next);
  return next;
}

export function enqueueUpsert(load: Load): QueueOp[] {
  const ops = readQueue();
  const existing = ops.find((op) => op.kind === "upsert" && op.load.id === load.id);
  // Refresh / merge often re-enqueues loads that are already pending. Keep the
  // same opId and queue position so an in-flight flushQueue removeQueueOp(opId)
  // still matches — rewriting the UUID mid-drain left Chrome stuck at ~1000+.
  if (existing && existing.kind === "upsert") {
    const next = ops
      .filter((op) => !(op.kind === "delete" && op.loadId === load.id))
      .map((op) =>
        op.kind === "upsert" && op.load.id === load.id
          ? { opId: existing.opId, kind: "upsert" as const, load, queuedAt: existing.queuedAt }
          : op,
      );
    writeQueue(next);
    return next;
  }
  const next = ops.filter((op) => {
    if (op.kind === "delete") return op.loadId !== load.id;
    if (op.kind === "upsert") return op.load.id !== load.id;
    return true;
  });
  next.push({
    opId: crypto.randomUUID(),
    kind: "upsert",
    load,
    queuedAt: new Date().toISOString(),
  });
  writeQueue(next);
  return next;
}

/**
 * Queue a remote `loads` DELETE. Requires `{ explicit: true }` from the UI
 * delete action. Auto-prune / refresh / tombstone replay must not enqueue.
 */
export function enqueueDelete(
  loadId: string,
  opts?: { explicit?: boolean },
): QueueOp[] {
  if (opts?.explicit !== true) {
    warnNonExplicitRemoteDelete(loadId, "enqueueDelete without explicit:true");
    return readQueue();
  }
  const next = readQueue().filter((op) => {
    if (op.kind === "upsert") return op.load.id !== loadId;
    if (op.kind === "delete") return op.loadId !== loadId;
    return true;
  });
  next.push({
    opId: crypto.randomUUID(),
    kind: "delete",
    loadId,
    queuedAt: new Date().toISOString(),
    explicit: true,
  });
  writeQueue(next);
  return next;
}

/** Drop leftover auto-prune / pre-opt-in delete ops. They must not flush. */
export function dropImplicitDeletes(): QueueOp[] {
  const ops = readQueue();
  const kept: QueueOp[] = [];
  for (const op of ops) {
    if (op.kind === "delete" && !isExplicitDeleteOp(op)) {
      warnNonExplicitRemoteDelete(op.loadId, "dropImplicitDeletes (legacy or auto-prune queue)");
      continue;
    }
    kept.push(op);
  }
  if (kept.length !== ops.length) writeQueue(kept);
  return kept;
}

export function pendingIds(ops = readQueue()): Set<string> {
  const ids = new Set<string>();
  for (const op of ops) {
    if (op.kind === "upsert") ids.add(op.load.id);
    else ids.add(op.loadId);
  }
  return ids;
}

export function removeQueueOp(opId: string): QueueOp[] {
  const ops = readQueue();
  const next = ops.filter((op) => op.opId !== opId);
  if (next.length !== ops.length) writeQueue(next);
  return next;
}

/**
 * Drop a flushed op by opId, or by load identity if refresh rewrote the UUID
 * while the HTTP call was in flight.
 */
export function removeFlushedOp(op: QueueOp): QueueOp[] {
  const ops = readQueue();
  const next = ops.filter((row) => {
    if (row.opId === op.opId) return false;
    if (op.kind === "upsert" && row.kind === "upsert" && row.load.id === op.load.id) {
      return false;
    }
    if (op.kind === "delete" && row.kind === "delete" && row.loadId === op.loadId) {
      return false;
    }
    return true;
  });
  if (next.length !== ops.length) writeQueue(next);
  return next;
}


/**
 * Drop upsert ops the remote already has at the same or newer updatedAt.
 * Deletes are never dropped here — only explicit UI deletes flush deletes.
 */
export function dropConfirmedSyncedOps(
  ops: QueueOp[],
  remoteUpdatedAtById: Map<string, string>,
): QueueOp[] {
  return ops.filter((op) => {
    if (op.kind !== "upsert") return true;
    const remoteAt = remoteUpdatedAtById.get(op.load.id);
    if (!remoteAt) return true;
    // Same instant in `Z` vs `+00:00` form is already synced. String `>` is not.
    return isIsoAfter(op.load.updatedAt, remoteAt);
  });
}

/**
 * Take a contiguous run of upserts from the head for one batched HTTP upsert.
 * Stops at the first delete so delete ordering stays correct.
 */
export function takeFlushUpsertBatch(
  ops: QueueOp[],
  maxBatch: number,
): Extract<QueueOp, { kind: "upsert" }>[] {
  if (maxBatch < 1 || !ops.length || ops[0].kind !== "upsert") return [];
  const batch: Extract<QueueOp, { kind: "upsert" }>[] = [];
  for (const op of ops) {
    if (op.kind !== "upsert") break;
    batch.push(op);
    if (batch.length >= maxBatch) break;
  }
  return batch;
}

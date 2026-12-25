import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { guardFullPullLoss } from "../lib/loadLossGuard";
import {
  loadStoreGet,
  loadStoreSet,
  loadStorageError,
  loadStorageHealthy,
  onLoadStorageChange,
} from "../lib/loadsDb";
import type { Load } from "../types";
import {
  fetchAllPaged,
  isMissingDriverNameColumn,
  isMissingEditedByColumn,
  loadsIncrementalSince,
  pagedErrorMessage,
  loadToRow,
  rowToLoad,
  shouldFullReconcileLoads,
  type LoadRow,
} from "../lib/cloud";
import {
  deletedLoadIds,
  enqueueRemoteDeletesFromRefresh,
  explicitPendingDeleteIds,
  localOnlyLoadsForUpload,
  mergeCloudLoads,
  mergeIncrementalCloudLoads,
  reconcilePersistedSnapshot,
  shouldApplyRealtimeDelete,
  shouldApplyRealtimeUpsert,
  snapshotForDeviceBackup,
  snapshotLosesProtectedDeviceLoads,
} from "../lib/cloudMerge";
import { loadsToCsv } from "../lib/commodity";
import { addDays, chicagoToday } from "../lib/chicagoDate";
import {
  dropConfirmedSyncedOps,
  dropImplicitDeletes,
  enqueueDelete,
  enqueueUpsert,
  enqueueUpserts,
  isExplicitDeleteOp,
  pendingIds,
  QUEUE_KEY,
  readQueue,
  removeFlushedOp,
  takeFlushUpsertBatch,
  warnNonExplicitRemoteDelete,
  writeQueue,
  type QueueOp,
} from "../lib/queue";
import { buildSeedLoads } from "../lib/seed";
import { sortLoads } from "../lib/sortLoads";
import { getSupabase, isCloudConfigured } from "../lib/supabase";
import {
  FLUSH_OP_GAP_MS,
  FLUSH_UPSERT_BATCH_SIZE,
  HUGE_QUEUE_THRESHOLD,
  MAX_FLUSH_ATTEMPTS_TRANSIENT,
  clearNetworkSyncBackoff,
  hugeQueueMessage,
  isNetworkSyncBackoffActive,
  isNetworkSyncError,
  noteNetworkSyncFailure,
  sleepMs,
} from "../lib/syncControl";
import {
  allLoads,
  clearSeeded,
  gcLoadDeletedIds,
  loadsForDate,
  parseDeletedIds,
  readLastSuccessfulSyncAt,
  readStore,
  rememberDeletedIds,
  removeLoad,
  snapshotFromLoads,
  upsertLoad,
  upsertLoadIntoRef,
  writeLastFullLoadsReconcileAt,
  writeLastSuccessfulSyncAt,
  writeStore,
  type Persisted,
} from "../lib/storage";
import { useAuth } from "./AuthContext";

export type SyncStatus = "local" | "live" | "syncing" | "offline" | "error";

type LoadsContextValue = {
  loads: Load[];
  loadsOn: (date: string) => Load[];
  saveLoad: (load: Load) => void;
  saveLoads: (loads: Load[]) => void;
  deleteLoad: (id: string) => void;
  clearSampleLoads: () => void;
  hasSampleLoads: boolean;
  exportCsv: (date: string) => void;
  findById: (id: string) => Load | undefined;
  syncStatus: SyncStatus;
  queuedCount: number;
  lastSyncError: string | null;
  localPendingCount: number;
  uploadLocalLoads: () => Promise<number>;
  pushAllLoadsToCloud: () => Promise<number>;
  /** Drain localStorage queue only — no refresh / re-enqueue. */
  flushPendingQueue: () => Promise<void>;
};

const CACHE_KEY = "chitrader.load-tracker.cloud-cache.v1";

function storagePausedMessage(): string {
  return `${loadStorageError() ?? "This computer could not save the load list."} Sync paused - nothing is uploaded or deleted. Close extra tabs and restart the app.`;
}

// How far back the loads-crew realtime subscription reaches. Loads outside
// this window still sync fine via the periodic/on-focus refresh — they just
// won't push live. Widen this if edits to older dates ever need to be live.
const LOADS_REALTIME_LOOKBACK_DAYS = 14;

const LoadsContext = createContext<LoadsContextValue | null>(null);

function readCloudCache(): Persisted {
  try {
    const raw = loadStoreGet(CACHE_KEY);
    if (!raw) return { version: 1, loadsByDate: {} };
    const parsed = JSON.parse(raw) as Persisted;
    if (parsed?.version !== 1 || typeof parsed.loadsByDate !== "object") {
      return { version: 1, loadsByDate: {} };
    }
    const deletedIds = parseDeletedIds(parsed.deletedIds);
    return deletedIds.length
      ? { version: 1, loadsByDate: parsed.loadsByDate, deletedIds }
      : { version: 1, loadsByDate: parsed.loadsByDate };
  } catch {
    return { version: 1, loadsByDate: {} };
  }
}

function writeCloudCache(store: Persisted): boolean {
  return loadStoreSet(CACHE_KEY, JSON.stringify(store));
}

function bootstrapLocal(): Persisted {
  const existing = readStore();
  const hasAny = Object.keys(existing.loadsByDate).length > 0;
  if (hasAny) return existing;
  const seeded = buildSeedLoads();
  let next = existing;
  for (const load of seeded) next = upsertLoad(next, load);
  writeStore(next);
  return next;
}

export function LoadsProvider({ children }: { children: ReactNode }) {
  const { configured, session, user, displayName } = useAuth();
  const cloud = configured && Boolean(session);
  const [store, setStore] = useState<Persisted>(() =>
    isCloudConfigured() ? readCloudCache() : bootstrapLocal(),
  );
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(() =>
    isCloudConfigured() ? "syncing" : "local",
  );
  const [queuedCount, setQueuedCount] = useState(() => readQueue().length);
  const [lastSyncError, setLastSyncError] = useState<string | null>(null);
  const flushing = useRef(false);
  const flushPromise = useRef<Promise<boolean> | null>(null);
  const refreshFlightRef = useRef<Promise<void> | null>(null);
  const flushQueueRef = useRef<() => Promise<void>>(async () => {});
  const storeRef = useRef(store);
  const lastGoodRef = useRef<Persisted>(store);
  const lastSuccessfulSyncAtRef = useRef<string | null>(readLastSuccessfulSyncAt());
  // First refresh after every launch is a full re-check (1.1.42): a stale
  // on-device copy must never be patched by deltas alone.
  const lastFullReconcileAtRef = useRef<string | null>(null);
  const lossSuspectsRef = useRef<Map<string, number>>(new Map());
  const refreshStartedAtRef = useRef<string | null>(null);

  useEffect(() => {
    storeRef.current = store;
    if (allLoads(store).some((load) => !load.seeded) || (store.deletedIds?.length ?? 0) > 0) {
      lastGoodRef.current = store;
    }
  }, [store]);

  const persistLocal = useCallback((next: Persisted) => {
    writeStore(next);
    storeRef.current = next;
    setStore(next);
  }, []);

  const backupLocalStore = useCallback((next: Persisted) => {
    const snapshot = snapshotForDeviceBackup(next, readStore(), readQueue());
    if (!snapshot) return;
    writeStore(snapshot);
  }, []);

  const persistCloudCache = useCallback((next: Persisted): boolean => {
    const pending = readQueue();
    const cache = readCloudCache();
    const local = readStore();
    const live = storeRef.current;
    const lastGood = lastGoodRef.current;
    const lastSuccessfulSyncAt = lastSuccessfulSyncAtRef.current;
    const refreshStartedAt = refreshStartedAtRef.current;
    const reconciled = reconcilePersistedSnapshot({
      incoming: next,
      live,
      cache,
      local,
      lastGood,
      pending,
      lastSuccessfulSyncAt,
      refreshStartedAt,
    });
    if (!reconciled) return false;
    // Refuse only if pending / in-flight saves would be dropped — not stale ghosts.
    if (
      snapshotLosesProtectedDeviceLoads(
        allLoads(reconciled),
        cache,
        local,
        pending,
        reconciled.deletedIds,
        [live, lastGood],
        lastSuccessfulSyncAt,
        refreshStartedAt,
      )
    ) {
      return false;
    }
    next = reconciled;
    if (!writeCloudCache(next)) {
      // Storage failing: keep the in-memory list but never advance the sync watermark.
      storeRef.current = next;
      setStore(next);
      return false;
    }
    storeRef.current = next;
    setStore(next);
    if (allLoads(next).some((load) => !load.seeded) || (next.deletedIds?.length ?? 0) > 0) {
      lastGoodRef.current = next;
    }
    backupLocalStore(next);
    return true;
  }, [backupLocalStore]);

  const applyQueueStatus = useCallback((remaining: number, failed: boolean, message?: string | null) => {
    setQueuedCount(remaining);
    if (!navigator.onLine) {
      setSyncStatus("offline");
      return;
    }
    if (remaining > 0 || failed) {
      setSyncStatus("error");
      if (message) setLastSyncError(message);
      return;
    }
    setLastSyncError(null);
    setSyncStatus("live");
  }, []);

  useEffect(
    () =>
      onLoadStorageChange(() => {
        if (loadStorageHealthy()) return;
        const message = storagePausedMessage();
        setLastSyncError(message);
        setSyncStatus("error");
        try {
          window.alert(message);
        } catch {
          /* no alert in this environment */
        }
      }),
    [],
  );

  const flushQueue = useCallback(async () => {
    const supabase = getSupabase();
    if (!supabase || !session) {
      // Never leave the boot "syncing" forever when auth is missing.
      applyQueueStatus(
        readQueue().length,
        true,
        "Not signed in — cannot sync to cloud",
      );
      return;
    }
    if (flushPromise.current) {
      const priorFailed = await flushPromise.current;
      if (priorFailed) return;
      if (readQueue().length && !flushing.current) return flushQueueRef.current();
      return;
    }
    if (!navigator.onLine) {
      applyQueueStatus(readQueue().length, false);
      return;
    }
    if (isNetworkSyncBackoffActive()) {
      const queued = readQueue().length;
      const message =
        hugeQueueMessage(queued) ??
        "Cloud unreachable — backing off before retrying sync";
      applyQueueStatus(queued, true, message);
      return;
    }

    const pruneConfirmedSynced = async () => {
      const ops = readQueue();
      const upsertIds = ops
        .filter((op): op is Extract<QueueOp, { kind: "upsert" }> => op.kind === "upsert")
        .map((op) => op.load.id);
      if (upsertIds.length < 20) return;
      const remoteUpdatedAtById = new Map<string, string>();
      const chunkSize = 100;
      for (let i = 0; i < upsertIds.length; i += chunkSize) {
        const chunk = upsertIds.slice(i, i + chunkSize);
        const { data, error } = await supabase
          .from("loads")
          .select("id, updated_at")
          .in("id", chunk);
        if (error) throw error;
        for (const row of data ?? []) {
          if (row?.id && typeof row.updated_at === "string") {
            remoteUpdatedAtById.set(row.id, row.updated_at);
          }
        }
      }
      const kept = dropConfirmedSyncedOps(ops, remoteUpdatedAtById);
      if (kept.length !== ops.length) {
        writeQueue(kept);
        setQueuedCount(kept.length);
        console.info(
          `[load-sync] dropped ${ops.length - kept.length} upsert(s) already on cloud`,
        );
      }
    };

    const upsertRows = async (batch: Extract<QueueOp, { kind: "upsert" }>[]) => {
      const rows = batch.map((op) => loadToRow(op.load, user?.id ?? null));
      let payload: Record<string, unknown>[] = rows;
      let { error } = await supabase.from("loads").upsert(payload);
      if (error && isMissingDriverNameColumn(error)) {
        payload = payload.map(({ driver_name: _name, ...rest }) => rest);
        const retry = await supabase.from("loads").upsert(payload);
        error = retry.error;
      }
      if (error && isMissingEditedByColumn(error)) {
        payload = payload.map(({ edited_by: _editor, ...rest }) => rest);
        const retry = await supabase.from("loads").upsert(payload);
        error = retry.error;
      }
      if (error) throw error;
    };

    const run = async () => {
      flushing.current = true;
      setSyncStatus("syncing");
      let failed = false;
      try {
        dropImplicitDeletes();
        // Huge stale queues are usually redundant re-upserts. Drop what cloud
        // already has, then batch the rest — one HTTP call per chunk.
        if (readQueue().length >= HUGE_QUEUE_THRESHOLD) {
          await pruneConfirmedSynced();
        }
        setQueuedCount(readQueue().length);
        for (;;) {
          const ops = readQueue();
          if (!ops.length) break;
          const batch = takeFlushUpsertBatch(ops, FLUSH_UPSERT_BATCH_SIZE);
          let attempts = 0;
          for (;;) {
            try {
              if (batch.length) {
                await upsertRows(batch);
              } else {
                const op = ops[0];
                if (op.kind === "upsert") {
                  await upsertRows([op]);
                  removeFlushedOp(op);
                } else if (!isExplicitDeleteOp(op)) {
                  warnNonExplicitRemoteDelete(
                    op.loadId,
                    "flushQueue refused non-explicit loads DELETE",
                  );
                  removeFlushedOp(op);
                } else {
                  const { error } = await supabase
                    .from("loads")
                    .delete()
                    .eq("id", op.loadId);
                  if (error) throw error;
                  removeFlushedOp(op);
                }
              }
              break;
            } catch (error) {
              // Network / connection-pool failures must stop the flush.
              // Retrying "Failed to fetch" across a huge queue multiplies
              // requests and triggers Chrome ERR_INSUFFICIENT_RESOURCES.
              if (isNetworkSyncError(error) || !navigator.onLine) {
                noteNetworkSyncFailure(error);
                throw error;
              }
              attempts += 1;
              if (attempts >= MAX_FLUSH_ATTEMPTS_TRANSIENT) throw error;
              await sleepMs(400 * attempts);
            }
          }
          if (batch.length) {
            let rest: QueueOp[] = readQueue();
            for (const op of batch) rest = removeFlushedOp(op);
            setQueuedCount(rest.length);
            if (rest.length) await sleepMs(FLUSH_OP_GAP_MS);
          } else {
            setQueuedCount(readQueue().length);
            if (readQueue().length) await sleepMs(FLUSH_OP_GAP_MS);
          }
        }
      } catch (error) {
        failed = true;
        if (isNetworkSyncError(error) || !navigator.onLine) {
          noteNetworkSyncFailure(error);
        }
        const queued = readQueue().length;
        const message =
          hugeQueueMessage(queued) ??
          pagedErrorMessage(error) ??
          (error instanceof Error ? error.message : "Sync failed");
        console.warn("[load-sync] flushQueue failed", error);
        setLastSyncError(message);
        applyQueueStatus(queued, true, message);
      } finally {
        flushing.current = false;
        if (!failed) {
          clearNetworkSyncBackoff();
          const left = readQueue().length;
          const huge = hugeQueueMessage(left);
          if (huge) setLastSyncError(huge);
          applyQueueStatus(left, false, huge);
        }
      }
      return failed;
    };

    flushPromise.current = run();
    let failed = true;
    try {
      failed = await flushPromise.current;
    } finally {
      flushPromise.current = null;
    }
    if (!failed && readQueue().length && !flushing.current) {
      await flushQueueRef.current();
    }
  }, [applyQueueStatus, session, user]);

  useEffect(() => {
    flushQueueRef.current = flushQueue;
  }, [flushQueue]);

  const enqueueMissing = useCallback(
    (loads: Load[]) => {
      const deleted = deletedLoadIds(readQueue(), storeRef.current, readStore());
      let queued = readQueue();
      for (const load of loads) {
        if (deleted.has(load.id)) continue;
        queued = enqueueUpsert({
          ...load,
          seeded: false,
          displayName: load.displayName ?? displayName,
          createdBy: load.createdBy ?? user?.id,
        });
      }
      setQueuedCount(queued.length);
      return queued.length;
    },
    [displayName, user?.id],
  );

  const refreshFromCloud = useCallback(async () => {
    if (refreshFlightRef.current) return refreshFlightRef.current;
    if (isNetworkSyncBackoffActive()) {
      // Boot status is "syncing". Another table's Failed-to-fetch must not
      // leave this device stuck on Syncing with Sync disabled forever.
      const queued = readQueue().length;
      const message =
        hugeQueueMessage(queued) ??
        "Cloud unreachable — backing off before retrying sync";
      applyQueueStatus(queued, queued > 0, message);
      return;
    }
    // Do not refresh/re-merge while a large queue is mid-flush — merge would
    // re-touch pending upserts and historically fought the drain.
    if (flushing.current && readQueue().length >= HUGE_QUEUE_THRESHOLD) return;
    const supabase = getSupabase();
    if (!supabase || !session) {
      applyQueueStatus(
        readQueue().length,
        true,
        "Not signed in — cannot sync to cloud",
      );
      return;
    }

    const runRefresh = async () => {
    const refreshStartedAt = new Date().toISOString();
    refreshStartedAtRef.current = refreshStartedAt;
    const lastSuccessfulSyncAt = lastSuccessfulSyncAtRef.current;
    try {
      if (!loadStorageHealthy()) {
        const queued = readQueue().length;
        const message = storagePausedMessage();
        setLastSyncError(message);
        applyQueueStatus(queued, true, message);
        return;
      }
      const fullReconcile = shouldFullReconcileLoads({
        lastSuccessfulSyncAt,
        lastFullReconcileAt: lastFullReconcileAtRef.current,
      });
      const since =
        !fullReconcile && lastSuccessfulSyncAt
          ? loadsIncrementalSince(lastSuccessfulSyncAt)
          : null;
      const { data, error } = await fetchAllPaged<LoadRow>(async (from, to) => {
        let query = supabase
          .from("loads")
          .select("*")
          .order("updated_at", { ascending: false })
          .order("id", { ascending: true });
        if (since) query = query.gt("updated_at", since);
        const page = await query.range(from, to);
        return { data: page.data as LoadRow[] | null, error: page.error };
      });
      if (error || !Array.isArray(data)) {
        if (isNetworkSyncError(error) || !navigator.onLine) {
          noteNetworkSyncFailure(error);
        }
        const queued = readQueue().length;
        const message =
          hugeQueueMessage(queued) ??
          pagedErrorMessage(error) ??
          (!Array.isArray(data) ? "Load refresh returned bad data" : "Sync failed");
        console.warn("[load-sync] refreshFromCloud failed", error);
        setLastSyncError(message);
        applyQueueStatus(queued, true, message);
        return;
      }
      const remote = (data as LoadRow[]).map(rowToLoad);
      if (!fullReconcile && remote.length === 0 && loadStorageHealthy()) {
        const pending = dropImplicitDeletes();
        setQueuedCount(pending.length);
        writeLastSuccessfulSyncAt(refreshStartedAt);
        lastSuccessfulSyncAtRef.current = refreshStartedAt;
        if (!isNetworkSyncBackoffActive()) {
          await flushQueue();
        } else {
          const queued = pending.length;
          const message =
            hugeQueueMessage(queued) ??
            "Cloud unreachable — backing off before retrying sync";
          applyQueueStatus(queued, queued > 0, message);
        }
        return;
      }
      const cache = readCloudCache();
      const local = readStore();
      // Drop leftover auto-prune deletes before merge so they cannot hide
      // or re-DELETE live cloud rows (Sep 11 408→404 after PR #45).
      const pending = dropImplicitDeletes();
      setQueuedCount(pending.length);
      const deviceCache =
        Object.keys(cache.loadsByDate).length > 0
          ? cache
          : lastGoodRef.current;
      const extra = [lastGoodRef.current, storeRef.current];
      const mergeInput = {
        remote,
        cache: deviceCache,
        local,
        pending,
        extra,
        lastSuccessfulSyncAt,
        refreshStartedAt,
      };
      const { merged, toUpsert, toDelete, toTombstone } = fullReconcile
        ? mergeCloudLoads(mergeInput)
        : mergeIncrementalCloudLoads(mergeInput);
      const explicitDeletes = explicitPendingDeleteIds(pending);
      // 1.1.46 hard guard: a full pull may not make shown loads vanish.
      let mergedSafe = merged;
      if (fullReconcile) {
        const guarded = guardFullPullLoss({
          merged,
          device: allLoads(storeRef.current),
          remoteIds: new Set(remote.map((row) => row.id)),
          remoteCount: remote.length,
          deleted: new Set([
            ...explicitDeletes,
            ...deletedLoadIds(pending, deviceCache, local, ...extra),
          ]),
          suspects: lossSuspectsRef.current,
          now: Date.now(),
        });
        lossSuspectsRef.current = guarded.suspects;
        mergedSafe = guarded.merged;
        if (guarded.needsFullRepull) {
          console.warn(
            `[load-sync] full pull lacked ${guarded.kept.length} load(s) shown here (thin dates: ${guarded.thinDates.join(", ") || "-"}; complete=${guarded.trustworthy}). Kept them; re-pulling in full next cycle.`,
          );
        }
        if (guarded.confirmedGone.length) {
          console.info(`[load-sync] removed ${guarded.confirmedGone.length} load(s) confirmed gone by two full pulls`);
        }
      }
      const durableOnRemote = deletedLoadIds(pending, deviceCache, local, ...extra);
      const refreshCandidates = remote
        .map((row) => row.id)
        .filter((id) => durableOnRemote.has(id) || toTombstone.includes(id));
      for (const row of toDelete) refreshCandidates.push(row.id);
      // Nuclear: refresh never enqueues remote DELETEs. Only deleteLoad does.
      const enqueued = enqueueRemoteDeletesFromRefresh(refreshCandidates, pending);
      if (enqueued.length) {
        warnNonExplicitRemoteDelete(
          enqueued.join(","),
          "refreshFromCloud unexpectedly returned ids to enqueue",
        );
      }
      const keptTombstones = gcLoadDeletedIds(
        [...toTombstone, ...explicitDeletes],
        // Incremental: only clear tombstones for ids present in this delta.
        remote,
        deviceCache,
        local,
        explicitDeletes,
      );
      const persisted = persistCloudCache(snapshotFromLoads(mergedSafe, keptTombstones));
      if (persisted) {
        // Advance watermark even on empty incremental pulls so the next
        // cycle stays cheap; full reconcile still requires a successful persist.
        writeLastSuccessfulSyncAt(refreshStartedAt);
        lastSuccessfulSyncAtRef.current = refreshStartedAt;
        if (fullReconcile) {
          writeLastFullLoadsReconcileAt(refreshStartedAt);
          // Outstanding suspects: next cycle is another full pull.
          lastFullReconcileAtRef.current = lossSuspectsRef.current.size ? null : refreshStartedAt;
        }
      }
      // Never rewrite the outbound queue while a flush holds opIds in flight.
      if (toUpsert.length && !flushing.current) enqueueMissing(toUpsert);
      // Flush after refresh, but skip when network backoff is armed so we
      // do not immediately re-storm Failed-to-fetch.
      if (!isNetworkSyncBackoffActive()) {
        await flushQueue();
      } else {
        const queued = readQueue().length;
        const message =
          hugeQueueMessage(queued) ??
          "Cloud unreachable — backing off before retrying sync";
        applyQueueStatus(queued, queued > 0, message);
      }
    } catch (error) {
      if (isNetworkSyncError(error) || !navigator.onLine) {
        noteNetworkSyncFailure(error);
        const queued = readQueue().length;
        const message =
          hugeQueueMessage(queued) ??
          pagedErrorMessage(error) ??
          (error instanceof Error ? error.message : "Sync failed");
        setLastSyncError(message);
        applyQueueStatus(queued, true, message);
      } else {
        throw error;
      }
    } finally {
      refreshStartedAtRef.current = null;
    }
    };

    refreshFlightRef.current = runRefresh().finally(() => {
      refreshFlightRef.current = null;
    });
    return refreshFlightRef.current;
  }, [applyQueueStatus, enqueueMissing, flushQueue, persistCloudCache, session]);

  useEffect(() => {
    if (!cloud) {
      if (!configured) {
        setStore(bootstrapLocal());
        setSyncStatus("local");
      }
      return;
    }
    void refreshFromCloud();
    const supabase = getSupabase();
    if (!supabase) return;

    // Realtime is billed per (row change × subscribed client), and without a
    // filter every load change — any yard, any date, going back to day one —
    // gets pushed to every connected device. Loads only ever get edited
    // within a few days of their date, so scoping the subscription to a
    // rolling recent window cuts that fan-out drastically without affecting
    // live sync for anything crew actually touches. Older edits still land
    // via the 90s poll fallback and focus/online refresh below.
    const loadsRealtimeCutoff = addDays(chicagoToday(), -LOADS_REALTIME_LOOKBACK_DAYS);

    const channel = supabase
      .channel("loads-crew")
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "loads",
          filter: `date=gte.${loadsRealtimeCutoff}`,
        },
        (payload) => {
          const queued = readQueue();
          const pending = pendingIds(queued);
          if (payload.eventType === "DELETE") {
            const row = payload.old as Partial<LoadRow>;
            const deletedId = row.id;
            if (!shouldApplyRealtimeDelete(deletedId, queued)) return;
            persistCloudCache(rememberDeletedIds(storeRef.current, [deletedId]));
            return;
          }
          const row = payload.new as LoadRow;
          if (!row?.id) return;
          const incoming = rowToLoad(row);
          if (!shouldApplyRealtimeUpsert(incoming, storeRef.current, pending)) return;
          persistCloudCache(upsertLoad(storeRef.current, incoming));
        },
      )
      .subscribe();

    const onOnline = () => void flushQueue().then(() => refreshFromCloud());
    const onOffline = () => setSyncStatus("offline");
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    if (!navigator.onLine) setSyncStatus("offline");

    // Realtime websockets can die silently on flaky wifi, VPNs, or a laptop
    // sleep/wake cycle without ever firing the browser's online/offline
    // events (the network interface itself never went down). Two fallbacks
    // bound how stale a device can get instead of relying on the socket
    // alone: refresh whenever the tab regains focus, and poll on an interval
    // as a last resort so a dead connection self-heals within ~90s.
    const onVisible = () => {
      if (document.visibilityState === "visible") void refreshFromCloud();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    const pollId = window.setInterval(() => {
      if (document.visibilityState === "visible") void refreshFromCloud();
    }, 90_000);

    // Another tab / the desktop app enqueuing or flushing shows up here as a
    // localStorage write we didn't make ourselves. Nudge this tab to flush
    // and reflect the current queue length instead of waiting for its own
    // next refresh cycle.
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== QUEUE_KEY) return;
      setQueuedCount(readQueue().length);
      void flushQueue();
    };
    window.addEventListener("storage", onStorage);

    return () => {
      void supabase.removeChannel(channel);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.clearInterval(pollId);
      window.removeEventListener("storage", onStorage);
    };
  }, [cloud, configured, flushQueue, persistCloudCache, refreshFromCloud]);

  const saveLoads = useCallback(
    (batch: Load[]) => {
      if (batch.length === 0) return;
      const now = new Date().toISOString();
      const stamped: Load[] = batch.map((load) => ({
        ...load,
        seeded: false,
        updatedAt: now,
        createdBy: load.createdBy ?? user?.id,
        displayName: load.displayName ?? (cloud ? displayName : undefined),
      }));
      let next = storeRef.current;
      for (const item of stamped) {
        next = upsertLoadIntoRef(storeRef, item);
      }
      if (cloud) {
        persistCloudCache(next);
        setQueuedCount(enqueueUpserts(stamped).length);
        void flushQueue();
        return;
      }
      persistLocal(next);
    },
    [cloud, displayName, flushQueue, persistCloudCache, persistLocal, user?.id],
  );

  const saveLoad = useCallback(
    (load: Load) => {
      saveLoads([load]);
    },
    [saveLoads],
  );

  const deleteLoad = useCallback(
    (id: string) => {
      if (cloud) {
        const next = rememberDeletedIds(storeRef.current, [id]);
        storeRef.current = next;
        // Enqueue the delete before persist so backup/merge see it immediately.
        setQueuedCount(enqueueDelete(id, { explicit: true }).length);
        persistCloudCache(next);
        void flushQueue();
        return;
      }
      persistLocal(removeLoad(storeRef.current, id));
    },
    [cloud, flushQueue, persistCloudCache, persistLocal],
  );

  const clearSampleLoads = useCallback(() => {
    persistLocal(clearSeeded(storeRef.current));
  }, [persistLocal]);

  const uploadLocalLoads = useCallback(async () => {
    if (readQueue().length >= HUGE_QUEUE_THRESHOLD) {
      await flushQueue();
      return 0;
    }
    const local = localOnlyLoadsForUpload(storeRef.current, readStore(), readQueue());
    if (local.length) enqueueMissing(local);
    await flushQueue();
    return local.length;
  }, [enqueueMissing, flushQueue]);

  const pushAllLoadsToCloud = useCallback(async () => {
    if (!cloud) return 0;
    // Huge queue: drain only. Refresh/re-merge would fight the flush.
    if (readQueue().length >= HUGE_QUEUE_THRESHOLD) {
      await flushQueue();
      return readQueue().length;
    }
    // Refresh-first: mergeCloudLoads decides toUpsert. Remote DELETE is
    // never queued here — only deleteLoad may enqueue an explicit delete.
    // Blindly enqueueing deviceLoadsForPush re-upserts the whole cache and
    // can resurrect rows another device already deleted.
    await refreshFromCloud();
    return readQueue().length;
  }, [cloud, flushQueue, refreshFromCloud]);

  const flushPendingQueue = useCallback(async () => {
    // Explicit Sync now: clear a stale network backoff so the drain can start
    // instead of bouncing off the 20s gate forever while the UI says Syncing.
    clearNetworkSyncBackoff();
    await flushQueue();
  }, [flushQueue]);

  const localPendingCount = useMemo(() => {
    if (!cloud) return 0;
    const deleted = deletedLoadIds(readQueue(), store, readStore());
    const cloudIds = new Set(allLoads(store).map((load) => load.id));
    return allLoads(readStore()).filter(
      (load) => !load.seeded && !cloudIds.has(load.id) && !deleted.has(load.id),
    ).length;
  }, [cloud, store]);

  const sortedLoads = useMemo(() => sortLoads(allLoads(store)), [store]);
  const loadsOn = useCallback(
    (date: string) => sortLoads(loadsForDate(store, date)),
    [store],
  );
  const findById = useCallback(
    (id: string) => sortedLoads.find((load) => load.id === id),
    [sortedLoads],
  );
  const hasSampleLoads = useMemo(
    () => !cloud && sortedLoads.some((load) => load.seeded),
    [cloud, sortedLoads],
  );
  const exportCsv = useCallback(
    (date: string) => {
      const dayLoads = sortLoads(loadsForDate(store, date));
      const csv = loadsToCsv(dayLoads);
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `load-tracker-${date}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
    [store],
  );

  const value = useMemo<LoadsContextValue>(
    () => ({
      loads: sortedLoads,
      loadsOn,
      saveLoad,
      saveLoads,
      deleteLoad,
      clearSampleLoads,
      hasSampleLoads,
      exportCsv,
      findById,
      syncStatus: cloud ? syncStatus : "local",
      queuedCount,
      lastSyncError,
      localPendingCount,
      uploadLocalLoads,
      pushAllLoadsToCloud,
      flushPendingQueue,
    }),
    [
      clearSampleLoads,
      cloud,
      deleteLoad,
      exportCsv,
      findById,
      flushPendingQueue,
      hasSampleLoads,
      lastSyncError,
      loadsOn,
      localPendingCount,
      pushAllLoadsToCloud,
      queuedCount,
      saveLoad,
      saveLoads,
      sortedLoads,
      syncStatus,
      uploadLocalLoads,
    ],
  );

  return <LoadsContext.Provider value={value}>{children}</LoadsContext.Provider>;
}

export function useLoads(): LoadsContextValue {
  const ctx = useContext(LoadsContext);
  if (!ctx) throw new Error("useLoads must be used within LoadsProvider");
  return ctx;
}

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
import { chicagoToday, isChicagoSaturday, isChicagoSunday } from "../lib/chicagoDate";
import {
  applyLiveSheet,
  applyManualsToStoredDay,
  availabilityWithManuals,
  callOffsOnDay,
  lockEndedDays,
  lockedDayFromLiveSheet,
  refreshPastDayManuals,
  lookupDay,
  mergeDayStores,
  projectFutureDay,
  ytdWorkingAverage,
  type DayStore,
  type LockedDay,
} from "../lib/driverDays";
import {
  deleteRemoteManualOff,
  fetchRemoteDays,
  fetchRemoteManualOffs,
  pushDayStore,
  upsertRemoteManualOff,
} from "../lib/driverCloud";
import {
  readDayStore,
  readDriverDaysPayload,
  writeDayStore,
  writeManualOffs,
} from "../lib/driverStore";
import {
  callOffNameKey,
  type CallOffEntry,
  type CallOffKind,
  type CallOffRow,
} from "../lib/driverAvailability";
import { attachCloudRefresh } from "../lib/cloudRefresh";
import { DRIVERS_POLL_TABS, pollWhenTabs } from "../lib/cloudRefreshTabs";
import { liveSheetFromRoster } from "../lib/rosterAvailability";
import { useCallOffLog } from "./CallOffLogContext";
import { useDriverRoster } from "./DriverRosterContext";
import { useVacation } from "./VacationContext";
import { useOutOfTown } from "./OutOfTownContext";
import {
  addManualOff as insertManualOff,
  deletedManualKey,
  reconcileManualOffsCloud,
  removeManualOff as dropManualOff,
  type ManualOffsStore,
} from "../lib/manualCallOffs";
import {
  logIdsRemovedWithManual,
  manualMirrorId,
  reconcileTodayCallOffs,
} from "../lib/todayCallOffSync";
import { useAuth } from "./AuthContext";

export type DriversStatus = "loading" | "live" | "cached" | "error";

type DriversContextValue = {
  status: DriversStatus;
  error: string | null;
  fetchedAt: string | null;
  baseAvailable: number | null;
  saturdayAvailable: number | null;
  offs: CallOffRow[];
  days: DayStore;
  ootNames: string[];
  availabilityOn: (date: string) => LockedDay | null;
  callOffsOn: (date: string) => CallOffEntry[];
  manualOffs: ManualOffsStore;
  addManualOff: (
    date: string,
    name: string,
    kind: CallOffKind,
  ) => Promise<boolean>;
  removeManualOff: (date: string, name: string) => Promise<boolean>;
  ytdAverage: (today: string) => number | null;
  refresh: () => Promise<void>;
};

const DriversContext = createContext<DriversContextValue | null>(null);

/** Today available = Full Roster − status/VAC − call-off log − manual offs. */
export function DriversProvider({ children }: { children: ReactNode }) {
  const { configured, session } = useAuth();
  const { store: rosterStore } = useDriverRoster();
  const { store: vacationStore } = useVacation();
  const { trips: outOfTownTrips } = useOutOfTown();
  const outOfTownRef = useRef(outOfTownTrips);
  outOfTownRef.current = outOfTownTrips;
  const {
    offs,
    rows: logRows,
    upsertMirror,
    removeLogIds,
    clearDeletedId,
    deletedIds,
  } = useCallOffLog();
  const [status, setStatus] = useState<DriversStatus>("loading");
  const [error, setError] = useState<string | null>(null);
  const [baseAvailable, setBase] = useState<number | null>(null);
  const [saturdayAvailable, setSaturday] = useState<number | null>(null);
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const [ootNames, setOotNames] = useState<string[]>([]);
  const [days, setDays] = useState<DayStore>(() => {
    const current = readDayStore();
    const locked = lockEndedDays(current, chicagoToday(), new Date().toISOString());
    if (locked !== current) writeDayStore(locked);
    return locked;
  });
  const initialManualsRef = useRef<ReturnType<typeof readDriverDaysPayload> | null>(null);
  if (initialManualsRef.current === null) {
    initialManualsRef.current = readDriverDaysPayload();
  }
  const [manualOffs, setManualOffs] = useState<ManualOffsStore>(
    () => initialManualsRef.current!.manualOffs,
  );
  const deletedRef = useRef<string[]>(initialManualsRef.current.manualOffsDeleted);
  const seenRef = useRef<string[]>(initialManualsRef.current.manualOffsSeen);
  const manualsRef = useRef(manualOffs);
  manualsRef.current = manualOffs;
  const logRowsRef = useRef(logRows);
  logRowsRef.current = logRows;
  const todayRef = useRef(chicagoToday());
  const rosterRef = useRef(rosterStore);
  rosterRef.current = rosterStore;
  const vacationRef = useRef(vacationStore);
  vacationRef.current = vacationStore;
  const offsRef = useRef(offs);
  offsRef.current = offs;

  const persistDays = useCallback((next: DayStore) => {
    writeDayStore(next);
    setDays(next);
    if (configured && session) {
      void pushDayStore(next);
    }
  }, [configured, session]);

  const persistManuals = useCallback(
    (
      next: ManualOffsStore,
      deleted: string[] = deletedRef.current,
      seen: string[] = seenRef.current,
    ) => {
      deletedRef.current = deleted;
      seenRef.current = seen;
      manualsRef.current = next;
      writeManualOffs(next, deleted, seen);
      setManualOffs(next);
    },
    [],
  );

  const applySheetWithManuals = useCallback(
    (
      store: DayStore,
      live: {
        base: number;
        saturdayBase: number;
        saturdayUsesWeekdayBase?: boolean;
        offs: CallOffRow[];
        ootNames?: string[];
        manualOffs?: import("../lib/driverAvailability").ManualCallOff[];
      },
      today: string,
      now: string,
      manuals: ManualOffsStore,
    ) =>
      applyLiveSheet(
        store,
        {
          ...live,
          manualOffs: live.manualOffs ?? manuals[today],
        },
        today,
        now,
      ),
    [],
  );

  const refresh = useCallback(async () => {
    setStatus((prev) => (prev === "live" || prev === "cached" ? prev : "loading"));
    setError(null);
    const today = chicagoToday();
    const now = new Date().toISOString();
    try {
      if (configured && session) {
        const remote = await fetchRemoteDays();
        if (remote) {
          const merged = mergeDayStores(readDayStore(), remote);
          writeDayStore(merged);
          setDays(merged);
        }
        const remoteManuals = await fetchRemoteManualOffs();
        if (remoteManuals.error) {
          setError(remoteManuals.error);
        }
        if (remoteManuals.store !== null) {
          const local = readDriverDaysPayload();
          const result = reconcileManualOffsCloud({
            local: local.manualOffs,
            remote: remoteManuals.store,
            deletedKeys: local.manualOffsDeleted,
            seenRemoteKeys: local.manualOffsSeen,
          });
          persistManuals(result.next, result.deletedKeys, result.seenRemoteKeys);
          for (const { date, off } of result.toUpload) {
            const pushed = await upsertRemoteManualOff(date, off);
            if (!pushed.ok && pushed.error) {
              setError(pushed.error);
            }
          }
          for (const { date, name } of result.toDeleteRemote) {
            const removed = await deleteRemoteManualOff(date, name);
            if (!removed.ok && removed.error) {
              setError(removed.error);
            }
          }
        }
      }
      const manuals = readDriverDaysPayload().manualOffs;
      const live = liveSheetFromRoster({
        roster: rosterRef.current,
        vacation: vacationRef.current,
        outOfTown: outOfTownRef.current,
        date: today,
        offs: offsRef.current,
        manuals: manuals[today],
        saturdayUsesWeekdayBase: !isChicagoSaturday(today),
      });
      setBase(live.base);
      setSaturday(live.saturdayBase);
      setOotNames(live.ootNames ?? []);
      setFetchedAt(now);
      const next = refreshPastDayManuals(
        applySheetWithManuals(readDayStore(), live, today, now, manuals),
        live,
        manuals,
        today,
        now,
      );
      persistDays(next);
      setStatus("live");
    } catch (err) {
      const manuals = readDriverDaysPayload().manualOffs;
      const live = liveSheetFromRoster({
        roster: rosterRef.current,
        vacation: vacationRef.current,
        outOfTown: outOfTownRef.current,
        date: today,
        offs: offsRef.current,
        manuals: manuals[today],
        saturdayUsesWeekdayBase: !isChicagoSaturday(today),
      });
      setBase(live.base);
      setSaturday(live.saturdayBase);
      setOotNames(live.ootNames ?? []);
      const next = refreshPastDayManuals(
        applySheetWithManuals(readDayStore(), live, today, now, manuals),
        live,
        manuals,
        today,
        now,
      );
      persistDays(next);
      setStatus("live");
      setError(err instanceof Error ? err.message : "Could not sync availability.");
    }
  }, [applySheetWithManuals, configured, persistDays, persistManuals, session]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const today = chicagoToday();
    const now = new Date().toISOString();
    const manuals = readDriverDaysPayload().manualOffs;
    const live = liveSheetFromRoster({
      roster: rosterStore,
      vacation: vacationStore,
      outOfTown: outOfTownTrips,
      date: today,
      offs,
      manuals: manuals[today],
      saturdayUsesWeekdayBase: !isChicagoSaturday(today),
    });
    setBase(live.base);
    setSaturday(live.saturdayBase);
    setOotNames(live.ootNames ?? []);
    persistDays(
      refreshPastDayManuals(
        applySheetWithManuals(readDayStore(), live, today, now, manuals),
        live,
        manuals,
        today,
        now,
      ),
    );
  }, [
    applySheetWithManuals,
    offs,
    persistDays,
    rosterStore,
    vacationStore,
    outOfTownTrips,
  ]);

  useEffect(() => {
    const freezePastDays = () => {
      const today = chicagoToday();
      const now = new Date().toISOString();
      if (today !== todayRef.current) {
        todayRef.current = today;
        void refresh();
        return;
      }
      const current = readDayStore();
      const locked = lockEndedDays(current, today, now);
      if (locked === current) return;
      persistDays(locked);
    };

    const onVisible = () => {
      freezePastDays();
    };

    const id = window.setInterval(freezePastDays, 30_000);
    document.addEventListener("visibilitychange", onVisible);
    freezePastDays();
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [persistDays, refresh]);

  useEffect(() => {
    if (!configured || !session) return;
    return attachCloudRefresh(refresh, { shouldPoll: pollWhenTabs(DRIVERS_POLL_TABS) });
  }, [configured, session, refresh]);

  const availabilityOn = useCallback(
    (date: string): LockedDay | null => {
      const today = chicagoToday();
      const liveFor = (d: string) =>
        liveSheetFromRoster({
          roster: rosterStore,
          vacation: vacationStore,
          outOfTown: outOfTownTrips,
          date: d,
          offs,
          manuals: manualOffs[d],
          saturdayUsesWeekdayBase: !isChicagoSaturday(d),
        });
      if (date > today) {
        return projectFutureDay(liveFor(date), date, today);
      }
      // Always recompute today from live Sat/Full roster so a stale day-store
      // snapshot (Full Roster 130/158, saturday-weekday) cannot stick — especially
      // on Chicago Saturday when the card must follow Sat Roster names left.
      if (date === today) {
        const live = liveFor(today);
        const stored = lookupDay(days, today);
        return lockedDayFromLiveSheet(
          live,
          today,
          stored?.lockedAt ?? new Date().toISOString(),
        );
      }
      const stored = lookupDay(days, date);
      if (!stored) return null;
      return availabilityWithManuals(stored, {
        base: stored.base,
        saturdayBase: stored.base,
        saturdayUsesWeekdayBase: stored.source === "saturday-weekday",
        offs,
        manualOffs: manualOffs[date],
      });
    },
    [days, offs, manualOffs, rosterStore, vacationStore, outOfTownTrips],
  );

  const callOffsOn = useCallback(
    (date: string): CallOffEntry[] =>
      callOffsOnDay(
        date,
        chicagoToday(),
        offs,
        manualOffs[date],
        date < chicagoToday() ? days[date] : undefined,
      ),
    [days, offs, manualOffs],
  );

  const recomputeDayFrom = useCallback(
    (date: string, nextManuals: ManualOffsStore) => {
      const today = chicagoToday();
      const now = new Date().toISOString();
      const live = liveSheetFromRoster({
        roster: rosterStore,
        vacation: vacationStore,
        date: date === today ? today : date,
        offs,
        manuals: nextManuals[date],
        saturdayUsesWeekdayBase: !isChicagoSaturday(date === today ? today : date),
      });
      setBase(live.base);
      setSaturday(live.saturdayBase);
      setOotNames(live.ootNames ?? []);
      if (date === today) {
        persistDays(applySheetWithManuals(readDayStore(), live, today, now, nextManuals));
        return;
      }
      persistDays(applyManualsToStoredDay(readDayStore(), live, date, today, now));
    },
    [applySheetWithManuals, offs, persistDays, rosterStore, vacationStore, outOfTownTrips],
  );

  const addManualOff = useCallback(
    async (date: string, name: string, kind: CallOffKind): Promise<boolean> => {
      if (isChicagoSunday(date)) return false;
      const occupied = new Set(
        callOffsOn(date)
          .filter((row) => row.source === "sheet")
          .map((row) => callOffNameKey(row.name)),
      );
      const { store: next, added } = insertManualOff(
        manualsRef.current,
        date,
        name,
        kind,
        occupied,
      );
      if (!added) return false;
      clearDeletedId(manualMirrorId(date, added.name));
      const addKey = deletedManualKey(date, added.name);
      const nextDeleted = deletedRef.current.filter((key) => key !== addKey);
      const nextSeen = seenRef.current.filter((key) => key !== addKey);
      persistManuals(next, nextDeleted, nextSeen);
      recomputeDayFrom(date, next);
      const mirrored = upsertMirror(date, added);
      if (configured && session) {
        const written = await upsertRemoteManualOff(date, added);
        if (!written.ok && written.error) {
          setError(written.error);
        }
      }
      await mirrored;
      return true;
    },
    [
      callOffsOn,
      clearDeletedId,
      configured,
      persistManuals,
      recomputeDayFrom,
      session,
      upsertMirror,
    ],
  );

  const removeManualOff = useCallback(
    async (date: string, name: string): Promise<boolean> => {
      const { store: next, removed } = dropManualOff(manualsRef.current, date, name);
      const logIds = logIdsRemovedWithManual(logRowsRef.current, date, name);
      if (!removed && !logIds.length) return false;
      if (removed) {
        const tombstone = deletedManualKey(date, removed.name);
        const nextDeleted = deletedRef.current.includes(tombstone)
          ? deletedRef.current
          : [...deletedRef.current, tombstone];
        persistManuals(next, nextDeleted);
        recomputeDayFrom(date, next);
      }
      const logWrite = removeLogIds(logIds);
      if (removed && configured && session) {
        const written = await deleteRemoteManualOff(date, removed.name);
        if (!written.ok && written.error) {
          setError(written.error);
        }
      }
      await logWrite;
      return true;
    },
    [configured, persistManuals, recomputeDayFrom, removeLogIds, session],
  );

  useEffect(() => {
    const beforeManuals = manualsRef.current;
    const previousDeleted = deletedRef.current;
    const result = reconcileTodayCallOffs({
      manuals: beforeManuals,
      rows: logRows,
      deletedIds: deletedIds(),
      manualDeletedKeys: previousDeleted,
    });
    if (result.changed) {
      const previousKeys = new Set(previousDeleted);
      persistManuals(result.manuals, result.manualDeletedKeys);
      const dates = new Set<string>([
        ...Object.keys(beforeManuals),
        ...Object.keys(result.manuals),
      ]);
      for (const date of dates) {
        const left = beforeManuals[date] ?? [];
        const right = result.manuals[date] ?? [];
        if (JSON.stringify(left) !== JSON.stringify(right)) {
          recomputeDayFrom(date, result.manuals);
        }
      }
      if (configured && session) {
        for (const key of result.manualDeletedKeys) {
          if (previousKeys.has(key)) continue;
          const split = key.indexOf("|");
          if (split <= 0) continue;
          void deleteRemoteManualOff(key.slice(0, split), key.slice(split + 1)).then((written) => {
            if (!written.ok && written.error) setError(written.error);
          });
        }
        for (const upsert of result.remoteUpserts) {
          void upsertRemoteManualOff(upsert.date, upsert.off).then((written) => {
            if (!written.ok && written.error) setError(written.error);
          });
        }
      }
    }
    for (const upsert of result.logUpserts) {
      void upsertMirror(upsert.date, upsert.off);
    }
  }, [
    configured,
    deletedIds,
    logRows,
    persistManuals,
    recomputeDayFrom,
    session,
    upsertMirror,
  ]);

  const value = useMemo<DriversContextValue>(
    () => ({
      status,
      error,
      fetchedAt,
      baseAvailable,
      saturdayAvailable,
      offs,
      days,
      ootNames,
      availabilityOn,
      callOffsOn,
      manualOffs,
      addManualOff,
      removeManualOff,
      ytdAverage: (today: string) => ytdWorkingAverage(days, today),
      refresh,
    }),
    [
      status,
      error,
      fetchedAt,
      baseAvailable,
      saturdayAvailable,
      offs,
      days,
      ootNames,
      availabilityOn,
      callOffsOn,
      manualOffs,
      addManualOff,
      removeManualOff,
      refresh,
    ],
  );

  return <DriversContext.Provider value={value}>{children}</DriversContext.Provider>;
}

export function useDrivers(): DriversContextValue {
  const ctx = useContext(DriversContext);
  if (!ctx) throw new Error("useDrivers must be used inside DriversProvider");
  return ctx;
}

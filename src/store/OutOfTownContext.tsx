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
import {
  attachCloudRefresh,
  attachCrewTableRealtime,
  dispatchBoardEventYear,
  type DispatchBoardChangePayload,
} from "../lib/cloudRefresh";
import {
  nextDayPay,
  dayPay,
  seedDoc,
  withDayPay,
  type DayPay,
  type OutOfTownDoc,
  type OutOfTownTrip,
} from "../lib/outOfTown";
import {
  fetchCloudDoc,
  readLocalDoc,
  upsertCloudDoc,
  writeLocalDoc,
} from "../lib/outOfTownCloud";
import {
  createAutoUploadGuard,
  planRefresh,
  planUpload,
  sameTrips,
} from "../lib/outOfTownSync";
import { useAuth } from "./AuthContext";

export type TripInput = {
  emp: number | null;
  driver: string;
  location: string;
  start: string;
  end: string;
  reason: string;
  notes: string;
};

type OutOfTownValue = {
  trips: OutOfTownTrip[];
  addTrip: (input: TripInput) => void;
  updateTrip: (id: string, input: TripInput) => void;
  /** Advance one trip day's extra-pay color: not entered -> green -> yellow -> not entered. */
  cycleDayPay: (id: string, day: string) => void;
};

/** True when a dispatch_board realtime event is known to be a row other than Out Of Town (year -1). */
function isOtherDispatchRow(payload: DispatchBoardChangePayload): boolean {
  const year = dispatchBoardEventYear(payload);
  return year !== null && year !== -1;
}

const OutOfTownContext = createContext<OutOfTownValue | null>(null);

export function OutOfTownProvider({ children }: { children: ReactNode }) {
  const { configured, session, user } = useAuth();
  const cloud = configured && !!session;
  const [doc, setDoc] = useState<OutOfTownDoc>(() => readLocalDoc());
  const docRef = useRef(doc);
  docRef.current = doc;
  const dirtyRef = useRef(false);
  const tailRef = useRef(Promise.resolve());

  const persist = useCallback((next: OutOfTownDoc) => {
    docRef.current = next;
    writeLocalDoc(next);
    setDoc(next);
  }, []);

  // Pauses automatic uploads if they ever start repeating without a user edit.
  const autoUploadGuard = useRef(createAutoUploadGuard());

  const upload = useCallback(
    async (next: OutOfTownDoc, opts?: { auto?: boolean }) => {
      if (!cloud) return;
      // Re-read first and merge per trip, so a save from another desk since our
      // last pull is not overwritten by this whole-document write.
      const pulled = await fetchCloudDoc();
      if (!pulled.ok) return;
      const plan = planUpload(next, pulled.doc, docRef.current);
      if (plan.adopt) persist(plan.adopt);
      if (!plan.write) {
        // Cloud already holds these trips: nothing to write (and no realtime echo).
        const settled = plan.adopt ?? (sameTrips(docRef.current.trips, next.trips) ? next : null);
        if (settled && sameTrips(docRef.current.trips, settled.trips)) dirtyRef.current = false;
        return;
      }
      if (opts?.auto && !autoUploadGuard.current.allow()) {
        console.warn("out of town: automatic uploads paused after repeated writes");
        return;
      }
      const ok = await upsertCloudDoc(plan.write, user?.id ?? null);
      if (ok && sameTrips(docRef.current.trips, plan.write.trips)) dirtyRef.current = false;
    },
    [cloud, persist, user?.id],
  );

  const refreshInner = useCallback(async () => {
    if (!cloud) return;
    const pulled = await fetchCloudDoc();
    if (!pulled.ok) return;
    const local = docRef.current;
    if (!pulled.doc) {
      // First desk to open the page seeds the shared row.
      await upload(local, { auto: true });
      return;
    }
    const plan = planRefresh(local, pulled.doc);
    if (plan.adoptMerged && docRef.current === local) persist(plan.merged);
    if (plan.upload) {
      await upload({ ...plan.merged, updatedAt: new Date().toISOString() }, { auto: true });
    } else if (dirtyRef.current && sameTrips(docRef.current.trips, plan.remote.trips)) {
      // Our unsynced edit is already in the cloud.
      dirtyRef.current = false;
    }
  }, [cloud, persist, upload]);

  const refresh = useCallback(() => {
    const run = tailRef.current.then(refreshInner, refreshInner);
    tailRef.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }, [refreshInner]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!cloud) return;
    const stopPoll = attachCloudRefresh(() => {
      void refresh();
    });
    const stopRealtime = attachCrewTableRealtime(
      "out-of-town",
      ["dispatch_board"],
      () => {
        void refresh();
      },
      // Only the Out Of Town row (year -1) matters here; Dispatch board edits do not.
      (payload) => !isOtherDispatchRow(payload),
    );
    return () => {
      stopPoll();
      stopRealtime();
    };
  }, [cloud, refresh]);

  const save = useCallback(
    (trip: OutOfTownTrip) => {
      const now = new Date().toISOString();
      const next: OutOfTownDoc = {
        ...docRef.current,
        trips: { ...docRef.current.trips, [trip.id]: { ...trip, updatedAt: now } },
        updatedAt: now,
      };
      dirtyRef.current = true;
      autoUploadGuard.current.reset();
      persist(next);
      tailRef.current = tailRef.current.then(() => upload(docRef.current), () => upload(docRef.current));
    },
    [persist, upload],
  );

  const value = useMemo<OutOfTownValue>(
    () => ({
      trips: Object.values(doc.trips).filter((t) => !t.deleted),
      addTrip: (input) => {
        const id = `oot-new-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
        save({ id, ...input, travel: [], updatedAt: "" });
      },
      updateTrip: (id, input) => {
        const current = docRef.current.trips[id];
        if (!current) return;
        save({ ...current, ...input });
      },
      cycleDayPay: (id, day) => {
        const current = docRef.current.trips[id];
        if (!current) return;
        const next: DayPay | null = nextDayPay(dayPay(current, day));
        save(withDayPay(current, day, next));
      },
    }),
    [doc, save],
  );

  return <OutOfTownContext.Provider value={value}>{children}</OutOfTownContext.Provider>;
}

export function useOutOfTown(): OutOfTownValue {
  const ctx = useContext(OutOfTownContext);
  if (!ctx) throw new Error("useOutOfTown must be used within OutOfTownProvider");
  return ctx;
}

export { seedDoc };

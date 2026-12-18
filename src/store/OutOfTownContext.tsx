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
import { attachCloudRefresh, attachCrewTableRealtime } from "../lib/cloudRefresh";
import {
  mergeDocs,
  nextDayPay,
  dayPay,
  seedDoc,
  withDayPay,
  withSeed,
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

  const upload = useCallback(
    async (next: OutOfTownDoc) => {
      if (!cloud) return;
      // Re-read first and merge per trip, so a save from another desk since our
      // last pull is not overwritten by this whole-document write.
      const pulled = await fetchCloudDoc();
      if (!pulled.ok) return;
      let toWrite = next;
      if (pulled.doc) {
        const merged = mergeDocs(next, withSeed(pulled.doc));
        if (JSON.stringify(merged.trips) !== JSON.stringify(next.trips) && docRef.current === next) persist(merged);
        toWrite = { ...merged, updatedAt: next.updatedAt };
      }
      const ok = await upsertCloudDoc(toWrite, user?.id ?? null);
      if (ok && docRef.current === next) dirtyRef.current = false;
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
      await upload(local);
      return;
    }
    const remote = withSeed(pulled.doc);
    const merged = mergeDocs(local, remote);
    const differsFromRemote = JSON.stringify(merged.trips) !== JSON.stringify(remote.trips);
    if (JSON.stringify(merged.trips) !== JSON.stringify(local.trips)) persist(merged);
    if (differsFromRemote || dirtyRef.current) {
      await upload({ ...merged, updatedAt: new Date().toISOString() });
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
    const stopRealtime = attachCrewTableRealtime("out-of-town", ["dispatch_board"], () => {
      void refresh();
    });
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

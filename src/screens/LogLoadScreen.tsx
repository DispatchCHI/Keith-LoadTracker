import { useMemo, useState } from "react";
import { ArrowLeft } from "lucide-react";
import {
  formComplete,
  LoadForm,
  type FormState,
} from "../components/LoadForm";
import { QuantityStepper } from "../components/QuantityStepper";
import { TruckAssignPrompt } from "../components/TruckAssignPrompt";
import { TruckEntry } from "../components/TruckEntry";
import { CUSTOM_ID, resolveStationId } from "../data/stations";
import { pickupLabel } from "../lib/cascade";
import { chicagoToday, formatCreatedStamp, formatHeaderDate } from "../lib/chicagoDate";
import { findNearDuplicate } from "../lib/duplicates";
import { batchCreatedAt, clampLoadQty } from "../lib/quantity";
import { resolveSpecialtyBoardMatch } from "../lib/specialtyBoard";
import { useSpecialty } from "../store/SpecialtyContext";
import {
  formatTruckDriverPreview,
  previewDriversForTruckInput,
  snapshotDriverNameForTruck,
  type TruckDriverPreview,
} from "../lib/loadDriver";
import { newLoadId } from "../lib/storage";
import { trucksNeedingDriver } from "../lib/truckAssignPrompt";
import {
  formatTruckList,
  parseTruckList,
} from "../lib/truck";
import { useDriverGone } from "../store/DriverGoneContext";
import { useDriverRoster } from "../store/DriverRosterContext";
import { useLoads } from "../store/LoadsContext";
import type { Load } from "../types";
import { suggestLanesForDriver } from "../lib/laneSuggestions";
import { makeRosterNameResolver } from "../lib/rosterVacation";
import {
  formatDriverNameChoice,
  searchDriversForLogLoad,
  truckFieldIsNameQuery,
} from "../lib/driverNameLookup";
import type { DriverRosterEntry } from "../lib/driverRoster";

type LogLoadScreenProps = {
  initialTruck?: string;
  initialPickup?: string;
  date?: string;
  onCancel: () => void;
  onSaved: (id: string, date: string) => void;
};

/** Pickup only. Commodity and destination stay blank so the dispatcher still picks them. */
function seedPickup(name: string): { stationId: string; pickup: string } {
  const trimmed = name.trim();
  if (!trimmed) return { stationId: "", pickup: "" };
  const stationId = resolveStationId(trimmed);
  if (stationId === CUSTOM_ID) return { stationId: CUSTOM_ID, pickup: trimmed };
  return { stationId, pickup: "" };
}

function previewForTruckListInput(
  rosterStore: Parameters<typeof previewDriversForTruckInput>[0],
  raw: string,
): TruckDriverPreview {
  const { trucks } = parseTruckList(raw);
  if (trucks.length === 0) {
    return previewDriversForTruckInput(rosterStore, raw);
  }
  if (trucks.length === 1 && !raw.includes(",")) {
    return previewDriversForTruckInput(rosterStore, trucks[0]);
  }
  const parts = trucks.map((unit) => {
    const name = snapshotDriverNameForTruck(rosterStore, unit);
    return name ? `${unit} · ${name}` : unit;
  });
  return { exact: parts.join("  "), guesses: [] };
}

export function LogLoadScreen({
  initialTruck = "",
  initialPickup = "",
  date,
  onCancel,
  onSaved,
}: LogLoadScreenProps) {
  const targetDate = date || chicagoToday();
  const notToday = targetDate !== chicagoToday();
  const screenClass = notToday
    ? "screen overlay-screen overlay-not-today log-load-sheet"
    : "screen overlay-screen log-load-sheet";
  const { saveLoads, loads } = useLoads();
  const { store: rosterStore, setDriverAssignedTruck } = useDriverRoster();
  const { store: goneStore } = useDriverGone();
  const goneEntries = useMemo(() => Object.values(goneStore.entries), [goneStore]);
  /** Unassigned company units still waiting on Assign / Skip, in entry order. */
  const [assignQueue, setAssignQueue] = useState<{
    trucks: string[];
    total: number;
    normalized: string;
  } | null>(null);
  const { opensFor, consumeOpens } = useSpecialty();
  const [duplicate, setDuplicate] = useState<Load | null>(null);
  const [specialtyWarn, setSpecialtyWarn] = useState<{
    opens: number;
    stationId: string;
    destination: string;
    pickup: string;
  } | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [truck, setTruck] = useState(initialTruck);
  const [truckError, setTruckError] = useState<string | null>(null);
  /** Driver chosen by name who has no unit yet. The next truck number is theirs. */
  const [awaitingTruckFor, setAwaitingTruckFor] = useState<DriverRosterEntry | null>(null);
  const [step, setStep] = useState<"truck" | "form">(
    initialTruck ? "form" : "truck",
  );
  const [form, setForm] = useState<FormState>(() => {
    const seeded = seedPickup(initialPickup);
    return {
      truck: initialTruck,
      stationId: seeded.stationId,
      pickup: seeded.pickup,
      commodity: "",
      destination: "",
    };
  });

  const qty = clampLoadQty(quantity);
  const formTrucks = useMemo(
    () => parseTruckList(form.truck).trucks,
    [form.truck],
  );
  const truckCount = Math.max(1, formTrucks.length);
  const totalLoads = qty * truckCount;
  const loggingDriverName =
    formTrucks.length === 1
      ? snapshotDriverNameForTruck(rosterStore, formTrucks[0])
      : null;
  const resolveRosterName = useMemo(
    () =>
      makeRosterNameResolver(
        Object.values(rosterStore.entries)
          .filter((entry) => entry.kind === "full")
          .map((entry) => entry.name),
      ),
    [rosterStore],
  );
  // Client-side only: this driver's lanes from every synced load, last few working days first.
  const laneSuggestions = useMemo(
    () =>
      suggestLanesForDriver({
        loads,
        driverName: loggingDriverName,
        today: targetDate,
        resolveName: resolveRosterName,
        isClosed: (lane) => {
          const hit = resolveSpecialtyBoardMatch(
            lane.stationId,
            lane.pickup,
            lane.destination,
            lane.commodity,
          );
          return hit ? opensFor(targetDate, hit.specialtyId, hit.chips) <= 0 : false;
        },
      }),
    [loads, loggingDriverName, targetDate, resolveRosterName, opensFor],
  );
  const typingPreview = useMemo(
    () => previewForTruckListInput(rosterStore, truck),
    [rosterStore, truck],
  );
  const nameChoices = useMemo(() => {
    if (!truckFieldIsNameQuery(truck)) return [];
    return searchDriversForLogLoad(rosterStore, goneEntries, truck).map((match) => ({
      id: match.id,
      label: formatDriverNameChoice(match),
    }));
  }, [rosterStore, goneEntries, truck]);

  const commitTruck = async (nextTruck: string, opts?: { keepPending?: boolean }) => {
    const { trucks, invalid } = parseTruckList(nextTruck);
    if (trucks.length === 0) {
      setTruckError(
        invalid.length
          ? "No valid truck numbers. Use unit numbers or broker codes (e.g. 207 or VZ)."
          : "Enter at least one truck number.",
      );
      return;
    }
    const normalized = formatTruckList(trucks);
    const pending = opts?.keepPending === false ? null : awaitingTruckFor;
    if (pending && trucks.length === 1) {
      const result = await setDriverAssignedTruck(pending.id, trucks[0]);
      if (!result.ok) {
        setTruckError(
          `Truck ${trucks[0]} is already assigned to ${result.conflictName ?? "another driver"}.`,
        );
        return;
      }
      setAwaitingTruckFor(null);
      setTruckError(null);
      setTruck(normalized);
      goToForm(normalized);
      return;
    }
    if (pending && trucks.length > 1) setAwaitingTruckFor(null);
    setTruckError(null);
    setTruck(normalized);
    const unassigned = trucksNeedingDriver(rosterStore, trucks);
    if (unassigned.length) {
      setAssignQueue({ trucks: unassigned, total: unassigned.length, normalized });
      return;
    }
    goToForm(normalized);
  };

  const pickNamedDriver = (id: string) => {
    const entry = rosterStore.entries[id];
    if (!entry || entry.kind !== "full") return;
    const unit = entry.assignedTruck;
    if (unit) {
      setAwaitingTruckFor(null);
      setTruckError(null);
      setTruck(unit);
      void commitTruck(unit, { keepPending: false });
      return;
    }
    setAssignQueue(null);
    setTruckError(null);
    setTruck("");
    setAwaitingTruckFor(entry);
  };

  const goToForm = (normalized: string) => {
    setAssignQueue(null);
    setForm((prev) => ({ ...prev, truck: normalized }));
    setStep("form");
  };

  /** Assign or Skip finished for the first truck in the queue. */
  const advanceAssignQueue = () => {
    if (!assignQueue) return;
    const rest = assignQueue.trucks.slice(1);
    if (rest.length) {
      setAssignQueue({ ...assignQueue, trucks: rest });
      return;
    }
    goToForm(assignQueue.normalized);
  };

  const finishSave = () => {
    const now = new Date().toISOString();
    const pickup = pickupLabel(form.stationId, form.pickup);
    const destination = form.destination.trim();
    const commodity = form.commodity.trim();
    const trucks = parseTruckList(form.truck).trucks;
    if (trucks.length === 0) return;

    let lastId = "";
    let batchIndex = 0;
    const batch: Load[] = [];
    for (const unit of trucks) {
      const driverName = snapshotDriverNameForTruck(rosterStore, unit);
      for (let i = 0; i < qty; i++) {
        const createdAt = batchCreatedAt(now, batchIndex);
        batchIndex += 1;
        const id = newLoadId();
        lastId = id;
        batch.push({
          id,
          truck: unit,
          pickup,
          commodity,
          destination,
          createdAt,
          stationId: form.stationId,
          date: targetDate,
          updatedAt: createdAt,
          driverName,
        });
      }
    }
    saveLoads(batch);

    // Dismiss immediately — specialty cloud deletes must not block the log screen.
    setDuplicate(null);
    setSpecialtyWarn(null);
    onSaved(lastId, targetDate);

    const lane = resolveSpecialtyBoardMatch(
      form.stationId,
      pickup,
      destination,
      form.commodity,
    );
    if (lane) {
      void consumeOpens(
        targetDate,
        lane.specialtyId,
        lane.chips,
        totalLoads,
      ).catch((err) => console.warn("specialty consume after save failed", err));
    }
  };

  const commit = (opts?: {
    forceDuplicate?: boolean;
    forceSpecialty?: boolean;
  }) => {
    if (!formComplete(form)) return;
    const trucks = parseTruckList(form.truck).trucks;
    if (trucks.length === 0) return;
    const forceDuplicate = opts?.forceDuplicate ?? false;
    const forceSpecialty = opts?.forceSpecialty ?? false;
    const now = new Date().toISOString();
    const pickup = pickupLabel(form.stationId, form.pickup);
    const destination = form.destination.trim();
    const commodity = form.commodity.trim();

    if (!forceDuplicate) {
      for (const unit of trucks) {
        const match = findNearDuplicate(loads, {
          truck: unit,
          pickup,
          commodity,
          destination,
          createdAt: now,
        });
        if (match) {
          setSpecialtyWarn(null);
          setDuplicate(match);
          return;
        }
      }
    }

    const lane = resolveSpecialtyBoardMatch(
      form.stationId,
      pickup,
      destination,
      form.commodity,
    );
    if (!forceSpecialty && lane) {
      const opens = opensFor(targetDate, lane.specialtyId, lane.chips);
      if (opens < totalLoads) {
        setDuplicate(null);
        setSpecialtyWarn({
          opens,
          stationId: lane.specialtyId,
          destination: lane.chip,
          pickup,
        });
        return;
      }
    }

    void finishSave();
  };

  if (step === "truck") {
    return (
      <div className={screenClass}>
        <header className="overlay-header">
          <button type="button" className="icon-btn" onClick={onCancel} aria-label="Back">
            <ArrowLeft size={22} />
          </button>
          <div>
            <p className="eyebrow">New load</p>
            <h1 className="overlay-title">Truck</h1>
            {notToday ? (
              <p className="overlay-sub overlay-not-today-banner">
                Not today — {formatHeaderDate(targetDate)}
              </p>
            ) : null}
          </div>
        </header>
        <TruckEntry
          value={truck}
          onChange={(next) => {
            setTruckError(null);
            setAssignQueue(null);
            if (truckFieldIsNameQuery(next)) setAwaitingTruckFor(null);
            setTruck(next);
          }}
          onSubmit={() => truck && void commitTruck(truck)}
          onNamePick={pickNamedDriver}
          nameChoices={nameChoices}
          submitLabel="Next"
          autoFocus
          allowMulti
          error={truckError}
          hint={
            awaitingTruckFor
              ? `${awaitingTruckFor.name} has no truck. Type the unit number.`
              : nameChoices.length
                ? "Matching drivers. Arrows and Enter to choose."
                : truckFieldIsNameQuery(truck)
                  ? "No matching driver."
                  : "Type unit numbers or broker codes — commas for several (e.g. 207, 214)."
          }
          driverPreview={
            truckError || awaitingTruckFor || truckFieldIsNameQuery(truck)
              ? undefined
              : formatTruckDriverPreview(typingPreview)
          }
        />
        {assignQueue && assignQueue.trucks.length ? (
          <TruckAssignPrompt
            truck={assignQueue.trucks[0]}
            position={assignQueue.total - assignQueue.trucks.length + 1}
            total={assignQueue.total}
            store={rosterStore}
            goneEntries={goneEntries}
            onAssign={async (entry) => {
              // Same path as the Drivers page truck field: local store +
              // Supabase, so every desk sees it until someone changes it.
              const result = await setDriverAssignedTruck(entry.id, assignQueue.trucks[0]);
              if (result.ok) advanceAssignQueue();
              return result;
            }}
            onSkip={advanceAssignQueue}
          />
        ) : null}
      </div>
    );
  }

  return (
    <div className={screenClass}>
      <header className="overlay-header log-load-head">
        <button type="button" className="icon-btn" onClick={onCancel} aria-label="Back">
          <ArrowLeft size={18} />
        </button>
        <div className="log-load-title">
          <p className="eyebrow">
            Log load · {notToday ? formatHeaderDate(targetDate) : "Today"}
          </p>
          <h1 className="overlay-title">
            {form.truck}
            {loggingDriverName ? ` · ${loggingDriverName}` : ""}
          </h1>
          {notToday ? (
            <p className="overlay-sub overlay-not-today-banner">Not today</p>
          ) : null}
          {formTrucks.length > 1 ? (
            <p className="overlay-sub">{formTrucks.length} trucks</p>
          ) : null}
        </div>
        <button
          type="button"
          className="log-load-change"
          onClick={() => {
            setTruckError(null);
            setStep("truck");
          }}
        >
          Change truck
        </button>
      </header>

      {laneSuggestions.length ? (
        <div className="chip-row log-load-suggest" aria-label="Recent lanes for this driver">
          {laneSuggestions.map((lane) => (
            <button
              key={lane.key}
              type="button"
              className={lane.closed ? "chip chip-muted log-load-suggest-chip" : "chip log-load-suggest-chip"}
              title={`${lane.pickup} → ${lane.destination} · ${lane.commodity} · ${lane.count} load${lane.count === 1 ? "" : "s"} in 30 days${lane.recent ? " · recent" : ""}${lane.closed ? " · nothing open today" : ""}`}
              onClick={() =>
                setForm((prev) => ({
                  ...prev,
                  stationId: lane.stationId,
                  pickup: lane.stationId === CUSTOM_ID ? lane.pickup : "",
                  commodity: lane.commodity,
                  destination: lane.destination,
                }))
              }
            >
              {lane.pickup} → {lane.destination}
            </button>
          ))}
        </div>
      ) : null}

      <LoadForm
        value={form}
        onChange={setForm}
        hideTruck
        logDate={targetDate}
        onChangeTruck={() => {
          setTruckError(null);
          setStep("truck");
        }}
        driverName={loggingDriverName}
      />

      {duplicate ? (
        <div className="delete-confirm warn-confirm">
          <p>
            Truck {duplicate.truck} already has this same pickup, commodity, and
            destination logged {formatCreatedStamp(duplicate.createdAt) || "just now"}
            {duplicate.displayName ? ` by ${duplicate.displayName}` : ""}. This
            can double-count a dispatch.
            {totalLoads > 1
              ? ` Save anyway will still add ${totalLoads} loads.`
              : ""}
          </p>
          <div className="overlay-footer">
            <button type="button" className="btn-ghost" onClick={() => setDuplicate(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn-primary grow"
              onClick={() => commit({ forceDuplicate: true })}
            >
              Save anyway
            </button>
          </div>
        </div>
      ) : null}

      {specialtyWarn ? (
        <div className="delete-confirm warn-confirm">
          <p className="specialty-warn-title">No Available Loads</p>
          <p>
            {specialtyWarn.opens === 0
              ? `No specialty opens for ${specialtyWarn.pickup} → ${specialtyWarn.destination} on this day.`
              : `Only ${specialtyWarn.opens} specialty open${specialtyWarn.opens === 1 ? "" : "s"} for ${specialtyWarn.pickup} → ${specialtyWarn.destination}, but you are logging ${totalLoads}.`}{" "}
            Add {totalLoads === 1 ? "this load" : `these ${totalLoads} loads`} to the daily tally
            anyway?
          </p>
          <div className="overlay-footer">
            <button
              type="button"
              className="btn-ghost"
              onClick={() => setSpecialtyWarn(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn-primary grow"
              onClick={() =>
                commit({ forceDuplicate: true, forceSpecialty: true })
              }
            >
              Save anyway
            </button>
          </div>
        </div>
      ) : null}

      <div className="overlay-footer log-load-footer">
        <QuantityStepper value={qty} onChange={setQuantity} />
        <button type="button" className="btn-ghost" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn-primary grow"
          disabled={!formComplete(form)}
          onClick={() =>
            commit({
              forceDuplicate: Boolean(duplicate),
              forceSpecialty: Boolean(specialtyWarn),
            })
          }
        >
          {totalLoads === 1 ? "Save" : `Save ${totalLoads} loads`}
        </button>
      </div>
    </div>
  );
}

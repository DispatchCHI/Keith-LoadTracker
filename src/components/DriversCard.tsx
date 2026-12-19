import { useMemo, useState } from "react";
import { ChevronDown, Plus, X } from "lucide-react";
import {
  chicagoToday,
  formatHeaderDate,
  isChicagoSaturday,
  isChicagoSunday,
} from "../lib/chicagoDate";
import {
  CALL_OFF_KIND_OPTIONS,
  formatAvailableOutOf,
  type CallOffKind,
} from "../lib/driverAvailability";
import { vacationNamesOnDateAllYards } from "../lib/rosterVacation";
import { nameMatchesUnavailable, rosterUnavailableEntries } from "../lib/rosterAvailability";
import { canRemoveTodayCallOff } from "../lib/todayCallOffSync";
import { DriverNameInput } from "./DriverNameInput";
import { useCallOffLog } from "../store/CallOffLogContext";
import { useDriverRoster } from "../store/DriverRosterContext";
import { useDrivers } from "../store/DriversContext";
import { driverTypeForName } from "../lib/driverType";
import { RosterPersonName } from "./DriverTypeTag";
import { useVacation } from "../store/VacationContext";
import { useOutOfTown } from "../store/OutOfTownContext";
import "./drivers-card.css";

const CALL_OFF_KIND_BUTTON_STYLE: Record<
  CallOffKind,
  { background: string; border: string; color: string }
> = {
  "call-off": { background: "#f97316", border: "1px solid #ea580c", color: "#ffffff" },
  "p-day": { background: "#166534", border: "1px solid #14532d", color: "#ffffff" },
  "okd-off": { background: "#6b7280", border: "1px solid #4b5563", color: "#ffffff" },
  ncns: { background: "#b91c1c", border: "1px solid #7f1d1d", color: "#ffffff" },
  "late-early": { background: "#facc15", border: "1px solid #eab308", color: "#422006" },
  fmla: { background: "#db2777", border: "1px solid #be185d", color: "#ffffff" },
  vacation: { background: "#d6e8fb", border: "1px solid #7eb6ff", color: "#123152" },
};

function pulledLabel(iso: string | null): string {
  if (!iso) return "Not pulled yet";
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Chicago",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function DriversCard({
  compact = false,
  collapsible = false,
  date,
  loadCount = null,
  sectionsOnly = false,
  showUnavailable = false,
}: {
  compact?: boolean;
  collapsible?: boolean;
  date?: string;
  loadCount?: number | null;
  /** Yard Desk renders these sections under its own summary. Classic Today omits this. */
  sectionsOnly?: boolean;
  /** Yard Desk lists roster-unavailable names. Classic Today omits this. */
  showUnavailable?: boolean;
}) {
  const today = chicagoToday();
  const viewed = date ?? today;
  const saturday = isChicagoSaturday(viewed);
  const sunday = isChicagoSunday(viewed);
  const viewingToday = viewed === today;
  const viewingFuture = viewed > today;
  const {
    status,
    error,
    fetchedAt,
    availabilityOn,
    ytdAverage,
    ootNames,
    callOffsOn,
    manualOffs,
    addManualOff,
    removeManualOff,
  } = useDrivers();
  const { rows: callOffLogRows } = useCallOffLog();
  const vacation = useVacation();
  const { trips: outOfTownTrips } = useOutOfTown();
  const { store: rosterStore } = useDriverRoster();
  const vacationNames = useMemo(
    () => vacationNamesOnDateAllYards(vacation.store, viewed),
    [vacation.store, viewed],
  );
  const unavailableNames = useMemo(() => {
    if (!showUnavailable || sunday) return [];
    const kind = saturday ? "sat" : "full";
    const onVacation = new Set(vacationNames.map((name) => name.trim().toLowerCase()));
    const seen = new Set<string>();
    const names: string[] = [];
    for (const entry of rosterUnavailableEntries(rosterStore, vacation.store, viewed, { kind, outOfTown: outOfTownTrips })) {
      const status = (entry.status ?? "").trim().toLowerCase();
      if (status === "oot" || status === "vac") continue;
      const key = entry.name.trim().toLowerCase();
      if (!key || seen.has(key) || onVacation.has(key)) continue;
      seen.add(key);
      names.push(entry.name.trim());
    }
    names.sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
    return names;
  }, [showUnavailable, sunday, saturday, vacationNames, rosterStore, vacation.store, viewed, outOfTownTrips]);
  const [open, setOpen] = useState(!collapsible);
  const dayAvail = availabilityOn(viewed);
  const avg = ytdAverage(today);
  const callOffs = callOffsOn(viewed);
  const canEditCallOffs = !sunday;

  const [addingFor, setAddingFor] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftKind, setDraftKind] = useState<CallOffKind>("call-off");
  const [addError, setAddError] = useState<string | null>(null);
  const adding = addingFor === viewed;

  function closeAdd() {
    setAddingFor(null);
    setAddError(null);
  }

  async function saveManual() {
    const name = draftName.trim();
    if (!name) {
      setAddError("Enter a driver name.");
      return;
    }
    const ok = await addManualOff(viewed, name, draftKind);
    if (!ok) {
      setAddError("That name is already on this day’s call offs.");
      return;
    }
    setDraftName("");
    setDraftKind("call-off");
    setAddError(null);
    closeAdd();
  }

  const displayedOot =
    viewingToday || viewingFuture
      ? ootNames
      : dayAvail && Array.isArray(dayAvail.ootNames)
        ? dayAvail.ootNames
        : [];
  // Names already in Unavailable (Workmans Comp and the other roster marks)
  // must not be repeated under Call offs, Out of town, or Vacation.
  const unavailableListed = unavailableNames.map((listed) => ({ name: listed }));
  const alreadyUnavailable = (name: string) =>
    nameMatchesUnavailable(name, unavailableListed);
  const visibleOot = displayedOot.filter((name) => !alreadyUnavailable(name));
  const visibleCallOffs = callOffs.filter((entry) => !alreadyUnavailable(entry.name));
  const visibleVacation = vacationNames.filter((name) => !alreadyUnavailable(name));
  const showOot =
    !sunday &&
    (viewingToday || viewingFuture
      ? status === "live" || status === "cached" || ootNames.length > 0
      : Boolean(dayAvail));

  const showCallOffs =
    !sunday &&
    (viewingToday || viewingFuture
      ? status === "live" ||
        status === "cached" ||
        callOffs.length > 0 ||
        canEditCallOffs
      : Boolean(dayAvail) || callOffs.length > 0 || canEditCallOffs);

  const whenLabel = viewingToday
    ? saturday
      ? "Saturday"
      : "today"
    : formatHeaderDate(viewed);

  const collapsed = collapsible && !open;
  const loadsPerDriver =
    !sunday && dayAvail && dayAvail.available > 0 && loadCount != null
      ? (loadCount / dayAvail.available).toFixed(2)
      : null;

  const satRosterEmpty =
    saturday && dayAvail != null && (dayAvail.rosterTotal ?? 0) === 0;

  const summaryLine = sunday
    ? "No Sunday tally"
    : satRosterEmpty
      ? collapsed
        ? "Sat Roster empty"
        : "0 out of 0 drivers"
      : dayAvail
        ? collapsed
          ? formatAvailableOutOf(dayAvail, "drivers")
          : formatAvailableOutOf(dayAvail, whenLabel)
        : viewingToday
          ? saturday
            ? "Sat Roster not loaded"
            : "Roster not loaded"
          : `No snapshot for ${formatHeaderDate(viewed)}`;

  return (
    <article
      className={[
        sectionsOnly
          ? "drivers-card-sections"
          : compact
            ? "drivers-card drivers-card-compact"
            : "drivers-card",
        !sectionsOnly && collapsed ? "drivers-card-collapsed" : "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {sectionsOnly ? null : (
      <div className="drivers-card-top">
        {collapsible ? (
          <button
            type="button"
            className="drivers-card-toggle"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            <span className="drivers-card-toggle-copy">
              <span className="section-title">Available drivers</span>
              <span className="drivers-avail">{summaryLine}</span>
              {collapsed && loadsPerDriver ? (
                <span className="drivers-ratio">{loadsPerDriver} loads/driver</span>
              ) : null}
            </span>
            <ChevronDown
              size={18}
              className={open ? "totals-chevron open" : "totals-chevron"}
              aria-hidden
            />
          </button>
        ) : (
          <div>
            <p className="section-title">Available drivers</p>
            <p className="drivers-avail">{summaryLine}</p>
            {sunday ? (
              <p className="grand-sub">
                Sundays are not tallied. {formatHeaderDate(viewed)}
              </p>
            ) : satRosterEmpty ? (
              <p className="grand-sub">
                Sat Roster has no names for this Saturday — open the Driver tab, trim or
                sync Sat Roster (do not use Full Roster ~158 as the available denominator).
              </p>
            ) : !dayAvail && viewingToday ? (
              <p className="grand-sub">
                {saturday
                  ? "Import or sync Sat Roster on the Driver tab (trimmed Saturday list)."
                  : "Import Full Roster on the Driver tab (one-time seed)."}
              </p>
            ) : !dayAvail ? (
              <p className="grand-sub">
                This Chicago day was never snapshotted. Today’s live roster tally is not
                written back onto past dates.
              </p>
            ) : null}
          </div>
        )}
      </div>
      )}

      {!collapsed && showOot ? (
        <div className="oot-block drivers-sec-oot">
          <p className="oot-label">Out of town</p>
          {visibleOot.length ? (
            <ul className="oot-list">
              {visibleOot.map((name) => (
                <li key={name} className="oot-chip">
                  <RosterPersonName name={name} type={driverTypeForName(rosterStore, name)} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="oot-empty">
              {viewingToday
                ? "No OOT"
                : dayAvail && Array.isArray(dayAvail.ootNames)
                  ? "No OOT"
                  : "No OOT saved for this day"}
            </p>
          )}
        </div>
      ) : null}

      {!collapsed && showCallOffs ? (
        <div className="oot-block drivers-sec-call">
          <div className="calloff-head">
            <div>
              <p className="oot-label">Call offs</p>
            </div>
            {canEditCallOffs ? (
              <button
                type="button"
                className="calloff-add-btn"
                aria-expanded={adding}
                onClick={() => {
                  if (adding) {
                    closeAdd();
                    return;
                  }
                  setAddingFor(viewed);
                  setDraftName("");
                  setDraftKind("call-off");
                  setAddError(null);
                }}
              >
                <Plus size={14} strokeWidth={2.6} />
                Add
              </button>
            ) : null}
          </div>
          {adding ? (
            <form
              className="calloff-add-form"
              onSubmit={(event) => {
                event.preventDefault();
                void saveManual();
              }}
            >
              <label className="field-label calloff-name-label" htmlFor={`calloff-name-${viewed}`}>
                Driver name
              </label>
              <DriverNameInput
                id={`calloff-name-${viewed}`}
                className="text-input calloff-name-input"
                value={draftName}
                onChange={(next) => {
                  setDraftName(next);
                  if (addError) setAddError(null);
                }}
                placeholder="Name"
                autoFocus
                aria-label="Driver name"
              />
              <p className="field-label calloff-type-label">Type</p>
              <div className="calloff-kind-row" role="group" aria-label="Call-off type">
                {CALL_OFF_KIND_OPTIONS.map((option) => (
                  <button
                    key={option.kind}
                    type="button"
                    className={
                      draftKind === option.kind
                        ? `calloff-kind-btn calloff-kind-${option.kind} selected`
                        : `calloff-kind-btn calloff-kind-${option.kind}`
                    }
                    style={{
                      ...CALL_OFF_KIND_BUTTON_STYLE[option.kind],
                      fontWeight: 800,
                      opacity: 1,
                    }}
                    aria-pressed={draftKind === option.kind}
                    onClick={() => setDraftKind(option.kind)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              {addError ? <p className="calloff-add-error">{addError}</p> : null}
              <div className="calloff-add-actions">
                <button type="submit" className="text-btn amber">
                  Save
                </button>
                <button type="button" className="text-btn" onClick={closeAdd}>
                  Cancel
                </button>
              </div>
            </form>
          ) : null}
          {visibleCallOffs.length ? (
            <ul className="oot-list">
              {visibleCallOffs.map((entry) => (
                <li
                  key={`${entry.source}:${entry.name}`}
                  className={`oot-chip calloff-chip calloff-chip-${entry.kind}`}
                >
                  <RosterPersonName name={entry.name} type={driverTypeForName(rosterStore, entry.name)} />
                  {canRemoveTodayCallOff({
                    name: entry.name,
                    date: viewed,
                    manuals: manualOffs[viewed],
                    rows: callOffLogRows,
                  }) ? (
                    <button
                      type="button"
                      className="calloff-remove"
                      aria-label={`Remove ${entry.name}`}
                      onClick={() => void removeManualOff(viewed, entry.name)}
                    >
                      <X size={12} strokeWidth={2.6} />
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="oot-empty">No full-day call offs</p>
          )}
        </div>
      ) : null}

      {showUnavailable && !sunday ? (
        <div className="oot-block drivers-sec-unavail">
          <p className="oot-label">Unavailable drivers</p>
          {unavailableNames.length ? (
            <ul className="oot-list">
              {unavailableNames.map((name) => (
                <li key={name} className="oot-chip">
                  {name}
                </li>
              ))}
            </ul>
          ) : (
            <p className="oot-empty">No unavailable drivers</p>
          )}
        </div>
      ) : null}

      {!collapsed && !sunday ? (
        <div className="oot-block drivers-sec-vac">
          <p className="oot-label">Vacation</p>
          {visibleVacation.length ? (
            <ul className="oot-list">
              {visibleVacation.map((name) => (
                <li key={name} className="oot-chip vacation-chip">
                  <RosterPersonName name={name} type={driverTypeForName(rosterStore, name)} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="oot-empty">No vacation this week</p>
          )}
        </div>
      ) : null}

      {!sectionsOnly && !collapsed && !compact && avg !== null ? (
        <p className="drivers-avg">
          YTD average {avg.toFixed(0)} available · Mon–Sat (no Sundays)
        </p>
      ) : null}

      {!sectionsOnly && !collapsed ? (
        <>
          <div className="drivers-actions">
            <span className="field-hint tight">
              {status === "live" || status === "cached"
                ? saturday
                  ? satRosterEmpty
                    ? `Sat Roster empty · seed/sync sat names · ${pulledLabel(fetchedAt)}`
                    : `Sat Roster · ${dayAvail?.rosterTotal ?? "—"} sat names · ${pulledLabel(fetchedAt)}`
                  : `Full Roster · ${pulledLabel(fetchedAt)}`
                : status === "error"
                  ? "Could not sync"
                  : status === "loading"
                    ? "Loading…"
                    : saturday
                      ? satRosterEmpty
                        ? "Sat Roster empty"
                        : "Sat Roster"
                      : "Full Roster"}
            </span>
          </div>
          {error ? <p className="field-hint">{error}</p> : null}
        </>
      ) : null}
    </article>
  );
}

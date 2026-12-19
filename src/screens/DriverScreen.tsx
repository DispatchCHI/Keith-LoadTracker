import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { DriverNameInput } from "../components/DriverNameInput";
import { ConfirmOverlay } from "../components/ConfirmOverlay";
import { DriverNotesPopout } from "../components/DriverNotesPopout";
import { FullRosterTable } from "../components/FullRosterTable";
import { RosterPersonName } from "../components/DriverTypeTag";
import { resolveDriverType, splitTankerSuffix, type DriverType } from "../lib/driverType";
import { addDays, chicagoToday, formatMonthDayYear, isValidISODate, weekdayOfISO, yearOfISO } from "../lib/chicagoDate";
import {
  entriesForGoneYear,
  goneArchiveYears,
  goneEntryCount,
  goneYearLabel,
  type DriverGoneEntry,
} from "../lib/driverGone";
import {
  DRIVER_ROSTER_YARDS,
  DRIVER_TAB_GROUPS,
  ROSTER_UNAVAILABLE_REASONS,
  driverRosterYardLabel,
  entriesForRoster,
  fullRosterNameSuggestions,
  fullRosterTally,
  lookupFullRosterDriver,
  rosterEntryCount,
  rosterStatusRemovesFromAvailable,
  satDateForYard,
  satRosterColumnCount,
  satRosterMatchesFull,
  satRosterRowCount,
  type DriverRosterEntry,
  type DriverRosterKind,
  type DriverRosterStore,
  type DriverRosterYard,
  type DriverTabGroup,
} from "../lib/driverRoster";
import {
  vacationNamesOnDate,
} from "../lib/rosterVacation";
import {
  effectiveRosterStatusWithOutOfTown,
  outOfTownRosterEntriesOnDate,
} from "../lib/rosterOutOfTown";
import { allotmentForName, yearlyAllotmentUses } from "../lib/rosterAllotment";
import { vacationDaysLeftForDriver } from "../lib/driverVacation";
import { makeRosterNameResolver } from "../lib/rosterVacation";
import { weekPayForDriver } from "../lib/loadPay";
import { sundayOnOrBefore } from "../lib/vacationBoard";
import { useCallOffLog } from "../store/CallOffLogContext";
import { useCustomerLanes } from "../store/CustomerLanesContext";
import { useDriverGone } from "../store/DriverGoneContext";
import { useDriverRoster } from "../store/DriverRosterContext";
import { useDrivers } from "../store/DriversContext";
import { useLoads } from "../store/LoadsContext";
import { useVacation } from "../store/VacationContext";
import { useOutOfTown } from "../store/OutOfTownContext";
import { useSatWorklistSettings } from "../hooks/useSatWorklistSettings";
import { useSatSignups } from "../hooks/useSatSignups";
import { matchSatSignups } from "../lib/satSignups";
import { OWNER_INK, pillToneFromInk } from "../lib/specialtyPillTone";
import { printHtmlDocument } from "../lib/printHtml";
import {
  WORKLIST_PREFIXES,
  allYardsSaturday,
  buildWorklistPrintHtml,
  comingSaturday,
  formatAllYardsWorklist,
  formatWorklistDate,
  formatYardWorklist,
  worklistTitle,
  type WorklistPrefix,
} from "../lib/satWorklist";

function upcomingSaturday(today: string): string {
  const dow = weekdayOfISO(today);
  return dow === 6 ? today : addDays(today, 6 - dow);
}

function useSatRosterColumnCount(): number {
  const [width, setWidth] = useState(() =>
    typeof window === "undefined" ? 1400 : window.innerWidth,
  );
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return satRosterColumnCount(width);
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through */
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

function AddRosterForm({
  kind,
  yard,
  store,
  onCancel,
  onSave,
}: {
  kind: DriverRosterKind;
  yard: DriverRosterYard;
  store: DriverRosterStore;
  onCancel: () => void;
  onSave: (
    emp: string,
    name: string,
    status: string,
    assignedTruck: string,
    driverType?: DriverType,
  ) => Promise<string | null>;
}) {
  const [truck, setTruck] = useState("");
  const [assignedTruck, setAssignedTruck] = useState("");
  const [name, setName] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    nameRef.current?.focus();
  }, []);

  return (
    <form
      className="drv-add-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!name.trim()) return;
        setError(null);
        const match = kind === "sat" ? lookupFullRosterDriver(store, name, yard) : null;
        void onSave(
          truck.trim() || match?.truckNumber || "",
          name.trim(),
          status.trim(),
          assignedTruck.trim(),
          match?.driverType,
        ).then(
          (conflictName) => {
            if (conflictName) setError(`Truck # already assigned to ${conflictName}.`);
          },
        );
      }}
    >
      <input
        className="text-input drv-add-truck"
        value={truck}
        onChange={(event) => setTruck(event.target.value)}
        placeholder="Employee #"
        inputMode="numeric"
        autoComplete="off"
        aria-label="Employee number"
      />
      {kind === "full" ? (
        <input
          className="text-input drv-add-truck"
          value={assignedTruck}
          onChange={(event) => {
            setAssignedTruck(event.target.value);
            if (error) setError(null);
          }}
          placeholder="Truck #"
          autoComplete="off"
          aria-label="Truck number"
        />
      ) : null}
      <DriverNameInput
        inputRef={nameRef}
        className="text-input drv-add-name"
        value={name}
        suggestions={kind === "sat" ? fullRosterNameSuggestions(store, name, yard) : undefined}
        onChange={(next) => {
          setName(next);
          if (kind !== "sat") return;
          const match = lookupFullRosterDriver(store, next, yard);
          if (match?.truckNumber) setTruck(match.truckNumber);
        }}
        placeholder="Driver name"
        aria-label="Driver name"
      />
      {kind === "full" ? (
        <select
          className="text-input drv-add-status"
          value={status}
          onChange={(event) => setStatus(event.target.value)}
          aria-label="Unavailability reason"
        >
          <option value="">Available (working)</option>
          {ROSTER_UNAVAILABLE_REASONS.map((row) => (
            <option key={row.token} value={row.token}>
              {row.reason !== row.label ? `${row.label} — ${row.reason}` : `${row.label} — out`}
            </option>
          ))}
        </select>
      ) : null}
      {error ? (
        <p className="drv-add-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="vac-add-actions">
        <button type="submit" className="text-btn amber">
          Add
        </button>
        <button type="button" className="text-btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function tabGroupLabel(group: DriverTabGroup): string {
  if (group === "full") return "Full Roster";
  if (group === "sat") return "Sat Roster";
  return "Gone";
}

function AddGoneForm({
  onCancel,
  onSave,
}: {
  onCancel: () => void;
  onSave: (input: {
    employeeNumber: string;
    name: string;
    hireDate: string;
    terminationDate: string;
    notes: string;
  }) => void;
}) {
  const [employeeNumber, setEmployeeNumber] = useState("");
  const [name, setName] = useState("");
  const [hireDate, setHireDate] = useState("");
  const [terminationDate, setTerminationDate] = useState(() => chicagoToday());
  const [notes, setNotes] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    nameRef.current?.focus();
  }, []);

  return (
    <form
      className="drv-add-form drv-gone-add-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!name.trim()) return;
        onSave({
          employeeNumber: employeeNumber.trim(),
          name: name.trim(),
          hireDate,
          terminationDate,
          notes,
        });
      }}
    >
      <input
        className="text-input drv-add-truck"
        value={employeeNumber}
        onChange={(event) => setEmployeeNumber(event.target.value)}
        placeholder="Employee #"
        inputMode="numeric"
        autoComplete="off"
        aria-label="Employee number"
      />
      <DriverNameInput
        inputRef={nameRef}
        className="text-input drv-add-name"
        value={name}
        onChange={setName}
        placeholder="Driver name"
        aria-label="Driver name"
      />
      <label className="drv-gone-field">
        Hire date
        <input
          className="text-input drv-gone-date"
          type="date"
          value={hireDate}
          onChange={(event) => setHireDate(event.target.value)}
        />
      </label>
      <label className="drv-gone-field">
        Termination date
        <input
          className="text-input drv-gone-date"
          type="date"
          value={terminationDate}
          onChange={(event) => setTerminationDate(event.target.value)}
        />
      </label>
      <input
        className="text-input drv-add-name"
        value={notes}
        onChange={(event) => setNotes(event.target.value)}
        placeholder="Notes"
        autoComplete="off"
        aria-label="Notes"
      />
      <div className="vac-add-actions">
        <button type="submit" className="text-btn amber">
          Add
        </button>
        <button type="button" className="text-btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

type FullRemoveDialog =
  | null
  | { step: "choose"; entry: DriverRosterEntry }
  | {
      step: "terminate";
      entry: DriverRosterEntry;
      hireDate: string;
      terminationDate: string;
      notes: string;
    };

export function DriverScreen() {
  const {
    store,
    kind,
    group,
    yard,
    setGroup,
    setYard,
    addDriver,
    setDriverStatus,
    setDriverType,
    setDriverAssignedTruck,
    setDriverProfile,
    removeDriver,
    removeHiredAndSat,
    moveDriver,
    reorderDriver,
    setSatDate,
    resetSatToFullRoster,
  } = useDriverRoster();
  const gone = useDriverGone();
  const vacation = useVacation();
  const { trips: outOfTownTrips } = useOutOfTown();
  const { rows: callOffRows } = useCallOffLog();
  const { manualOffs } = useDrivers();
  const { loads } = useLoads();
  const { store: customerLanes } = useCustomerLanes();
  const [adding, setAdding] = useState(false);
  const [copied, setCopied] = useState<"yard" | "all" | null>(null);
  const worklist = useSatWorklistSettings();
  const [footerDraft, setFooterDraft] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [resetConfirm, setResetConfirm] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [removeDialog, setRemoveDialog] = useState<FullRemoveDialog>(null);
  const [goneDelete, setGoneDelete] = useState<DriverGoneEntry | null>(null);
  const [notesFor, setNotesFor] = useState<DriverRosterEntry | null>(null);
  const [asOf, setAsOf] = useState(() => chicagoToday());
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const satGridRef = useRef<HTMLDivElement>(null);
  const [satDrag, setSatDrag] = useState<{ id: string; to: number } | null>(null);
  const today = chicagoToday();
  const currentGoneYear = yearOfISO(today);
  const [goneYear, setGoneYear] = useState(currentGoneYear);
  const onGone = group === "gone";
  const satCols = useSatRosterColumnCount();

  const rosterEntries = useMemo(() => entriesForRoster(store, kind, yard), [store, kind, yard]);
  const entries = rosterEntries;

  const goneYears = useMemo(
    () => goneArchiveYears(gone.store, currentGoneYear),
    [gone.store, currentGoneYear],
  );
  const goneEntries = useMemo(
    () => entriesForGoneYear(gone.store, goneYear, currentGoneYear),
    [gone.store, goneYear, currentGoneYear],
  );
  const count = onGone ? goneEntries.length : rosterEntryCount(store, kind, yard);
  const goneTotal = goneEntryCount(gone.store);
  const vacationNames = useMemo(
    () => (kind === "full" ? vacationNamesOnDate(vacation.store, asOf, yard) : []),
    [kind, vacation.store, asOf, yard],
  );
  // Out Of Town trips covering the as-of day -> those Full Roster drivers show OOT (derived).
  const outOfTownIds = useMemo(
    () =>
      kind === "full"
        ? new Set(outOfTownRosterEntriesOnDate(store, outOfTownTrips, asOf).map((entry) => entry.id))
        : new Set<string>(),
    [kind, store, outOfTownTrips, asOf],
  );
  const allotmentUses = useMemo(
    () => (kind === "full" ? yearlyAllotmentUses(callOffRows, manualOffs, yearOfISO(today)) : []),
    [kind, callOffRows, manualOffs, today],
  );
  const tally = useMemo(
    () =>
      kind === "full"
        ? fullRosterTally(entries, {
            treatAsUnavailable: (entry) => {
              const effective = effectiveRosterStatusWithOutOfTown(
                entry,
                vacationNames,
                outOfTownIds.has(entry.id),
              );
              return effective.onVacation || effective.source === "out-of-town";
            },
          })
        : null,
    [kind, entries, vacationNames, outOfTownIds],
  );
  // Effective date: a saved Planning Saturday in the past is ignored.
  const satDate = satDateForYard(store, yard, { today });
  const yardLabel = driverRosterYardLabel(yard);
  const planningSaturday = satDate ?? comingSaturday(today);
  const worklistPrefix = worklist.prefixFor(planningSaturday);
  const copyTextValue = useMemo(
    () =>
      kind === "sat"
        ? formatYardWorklist({
            yardLabel,
            saturday: planningSaturday,
            entries: entries.map((entry) => ({
              ...entry,
              driverType: resolveDriverType(store, entry),
            })),
            footer: worklist.footer,
            prefix: worklistPrefix,
          })
        : "",
    [kind, yardLabel, planningSaturday, entries, store, worklist.footer, worklistPrefix],
  );
  const allYardsWorklist = useMemo(() => {
    if (kind !== "sat") return null;
    const yards = DRIVER_ROSTER_YARDS.map((item) => ({
      yardLabel: driverRosterYardLabel(item),
      saturday: satDateForYard(store, item, { today }),
      entries: entriesForRoster(store, "sat", item).map((entry) => ({
        ...entry,
        driverType: resolveDriverType(store, entry),
      })),
    }));
    const saturday = allYardsSaturday(
      [satDate, ...yards.map((item) => item.saturday)],
      comingSaturday(today),
    );
    return {
      yards,
      saturday,
      text: formatAllYardsWorklist({
        saturday,
        yards,
        footer: worklist.footer,
        prefix: worklistPrefix,
      }),
    };
  }, [kind, store, satDate, today, worklist.footer, worklistPrefix]);
  const vacationWeekOf = kind === "full" ? sundayOnOrBefore(asOf) : null;
  const fullCount = rosterEntryCount(store, "full", yard);
  const satMatchesFull = kind === "sat" && satRosterMatchesFull(store, yard);
  const satRows = satRosterRowCount(entries.length, satCols);
  // Display only: green names for sheet sign-ups on this Planning Saturday.
  const { signups: satSignups } = useSatSignups(!onGone && kind === "sat");
  const signupMatch = useMemo(() => {
    if (kind !== "sat") return null;
    return matchSatSignups(satSignups, planningSaturday, entries, Object.values(store.entries));
  }, [kind, satSignups, planningSaturday, entries, store.entries]);
  const signupTone = useMemo(() => pillToneFromInk(OWNER_INK.wm), []);
  // Every Full Roster name (all yards): one logged name -> one driver.
  const resolveRosterName = useMemo(
    () =>
      makeRosterNameResolver(
        Object.values(store.entries)
          .filter((entry) => entry.kind === "full")
          .map((entry) => entry.name),
      ),
    [store],
  );
  const weekPayById = useMemo(() => {
    if (kind !== "full") return new Map<string, ReturnType<typeof weekPayForDriver>>();
    const map = new Map<string, ReturnType<typeof weekPayForDriver>>();
    for (const entry of entries) {
      map.set(
        entry.id,
        weekPayForDriver({
          loads,
          lanes: customerLanes,
          driverName: entry.name,
          hireDate: entry.hireDate,
          asOf,
          resolveName: resolveRosterName,
        }),
      );
    }
    return map;
  }, [kind, entries, loads, customerLanes, asOf, resolveRosterName]);
  // Built once per data change, not on every render (search typing, dialogs, etc.).
  const fullRows = useMemo(
    () =>
      kind !== "full"
        ? []
        : entries.map((entry) => {
            const effective = effectiveRosterStatusWithOutOfTown(
              entry,
              vacationNames,
              outOfTownIds.has(entry.id),
            );
            return {
              entry,
              out:
                rosterStatusRemovesFromAvailable(effective.status) ||
                Boolean(effective.onVacation),
              storedOut: rosterStatusRemovesFromAvailable(entry.status),
              onVacation: Boolean(effective.onVacation),
              outOfTown: effective.source === "out-of-town",
              allot: allotmentForName(entry.name, allotmentUses, resolveRosterName),
              vacation: vacationDaysLeftForDriver({
                name: entry.name,
                hireDate: entry.hireDate,
                asOf: today,
                entries: Object.values(vacation.store.entries),
                logRows: callOffRows,
                manuals: manualOffs,
                resolveName: resolveRosterName,
              }),
              week:
                weekPayById.get(entry.id) ??
                weekPayForDriver({
                  loads: [],
                  lanes: customerLanes,
                  driverName: entry.name,
                  hireDate: entry.hireDate,
                  asOf,
                }),
            };
          }),
    [kind, entries, vacationNames, outOfTownIds, vacation.store.entries, allotmentUses, callOffRows, manualOffs, weekPayById, customerLanes, asOf, today, resolveRosterName],
  );
  // Keep the open pop-out on the live roster row so a rename/EMP # edit shows up.
  const notesDriver = useMemo(
    () => (notesFor ? entries.find((entry) => entry.id === notesFor.id) ?? null : null),
    [notesFor, entries],
  );
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedCount = selectedIds.length;

  function toggleSelected(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  function startSatPointer(event: ReactPointerEvent<HTMLDivElement>, id: string, index: number) {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest("button")) return;
    const startX = event.clientX;
    const startY = event.clientY;
    let dragging = false;
    const indexAt = (x: number, y: number) => {
      const cells = satGridRef.current?.querySelectorAll<HTMLElement>(".drv-sat-cell");
      if (!cells) return -1;
      for (let i = 0; i < cells.length; i += 1) {
        const rect = cells[i]!.getBoundingClientRect();
        if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return i;
      }
      return -1;
    };
    const onMove = (ev: PointerEvent) => {
      if (!dragging && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
      dragging = true;
      if (ev.cancelable) ev.preventDefault();
      const to = indexAt(ev.clientX, ev.clientY);
      setSatDrag({ id, to: to < 0 ? index : to });
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      if (dragging) {
        const to = indexAt(ev.clientX, ev.clientY);
        if (to >= 0 && to !== index) void reorderDriver(id, to);
      } else {
        toggleSelected(id);
      }
      setSatDrag(null);
    };
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
  }

  async function deleteSelected() {
    const ids = selectedIds.filter((id) => entries.some((entry) => entry.id === id));
    setSelectedIds([]);
    for (const id of ids) {
      await removeDriver(id);
    }
  }

  async function runResetToFull() {
    setResetting(true);
    setResetConfirm(false);
    setSelectedIds([]);
    try {
      await resetSatToFullRoster();
    } finally {
      setResetting(false);
    }
  }

  function onResetToFull() {
    if (count > 0 && !satMatchesFull) {
      setResetConfirm(true);
      return;
    }
    void runResetToFull();
  }

  async function confirmEditRemove() {
    if (removeDialog?.step !== "choose") return;
    const id = removeDialog.entry.id;
    setRemoveDialog(null);
    await removeHiredAndSat(id);
  }

  async function confirmTermination() {
    if (removeDialog?.step !== "terminate") return;
    const { entry, hireDate, terminationDate, notes } = removeDialog;
    setRemoveDialog(null);
    const term = terminationDate || today;
    await gone.addGone({
      employeeNumber: entry.truckNumber,
      name: entry.name,
      hireDate: hireDate || null,
      terminationDate: term,
      notes,
      yard: entry.yard,
    });
    if (isValidISODate(term)) setGoneYear(yearOfISO(term));
    await removeHiredAndSat(entry.id);
  }

  async function onCopy(text: string, which: "yard" | "all") {
    const ok = await copyText(text);
    if (!ok) {
      setCopyError("Could not copy - select the text and copy manually.");
      setCopied(null);
      return;
    }
    setCopyError(null);
    setCopied(which);
    window.setTimeout(() => setCopied(null), 1600);
  }

  function onPrintYard() {
    printHtmlDocument(
      buildWorklistPrintHtml({
        title: worklistTitle(worklistPrefix, yardLabel, planningSaturday),
        sections: [{
          heading: yardLabel,
          entries: entries.map((entry) => ({
            ...entry,
            driverType: resolveDriverType(store, entry),
          })),
        }],
        footer: worklist.footer,
      }),
    );
  }

  function onPrintAll() {
    if (!allYardsWorklist) return;
    printHtmlDocument(
      buildWorklistPrintHtml({
        title: worklistTitle(worklistPrefix, "All Yards", allYardsWorklist.saturday),
        sections: allYardsWorklist.yards.map((item) => ({
          heading:
            item.saturday && item.saturday !== allYardsWorklist.saturday
              ? `${item.yardLabel} - Sat ${formatWorklistDate(item.saturday)}`
              : item.yardLabel,
          entries: item.entries.map((entry) => ({
            ...entry,
            driverType: resolveDriverType(store, entry),
          })),
        })),
        footer: worklist.footer,
      }),
    );
  }

  function commitFooter() {
    if (footerDraft == null) return;
    worklist.setFooter(footerDraft);
    setFooterDraft(null);
  }

  return (
    <div className="screen vac-screen drv-screen">
      <div className="vac-yard-switch" role="tablist" aria-label="Roster type">
        {DRIVER_TAB_GROUPS.map((item) => {
          const selected = group === item;
          return (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={selected}
              className={selected ? "vac-yard-btn is-active" : "vac-yard-btn"}
              onClick={() => {
                setGroup(item);
                setAdding(false);
                setResetConfirm(false);
                setRemoveDialog(null);
                setSelectedIds([]);
              }}
            >
              {tabGroupLabel(item)}
            </button>
          );
        })}
      </div>

      <header className="page-header">
        <div className="page-header-brand">
          <div>
            <p className="eyebrow">
              {onGone ? "Terminated archive" : kind === "full" ? "Hired roster" : "Saturday planning"}
            </p>
            <h1 className="page-title">{onGone ? goneYearLabel(goneYear) : yardLabel}</h1>
          </div>
        </div>
        <div className="drv-header-meta">
          {onGone ? (
            <p className="drv-count">
              {count} {count === 1 ? "driver" : "drivers"} archived
              {goneYears.length > 1 ? ` in ${goneYear}` : null}
            </p>
          ) : tally ? (
            <p className="drv-count" title="Hired − status − Vacation VAC for this yard/day. Today uses this Full Roster across all yards, minus leftover full-day offs.">
              <strong>{tally.hired}</strong> hired
              {tally.unavailable ? (
                <>
                  {" "}
                  · <span className="drv-count-out">{tally.unavailable} out</span>
                  {" "}
                  · {tally.available} available
                </>
              ) : (
                <> · all available</>
              )}
            </p>
          ) : (
            <p className="drv-count">
              {count} {count === 1 ? "driver" : "drivers"}
            </p>
          )}
          <div className="vac-add-actions">
            <button type="button" className="text-btn amber" onClick={() => setAdding(true)}>
              + Add
            </button>
            {kind === "sat" && !onGone ? (
              <button
                type="button"
                className="text-btn"
                disabled={resetting || (!fullCount && !count)}
                onClick={onResetToFull}
              >
                {resetting ? "Resetting…" : "Reset to full roster"}
              </button>
            ) : null}
          </div>
        </div>
      </header>

      {onGone ? (
      <div className="vac-toolbar">
        <div className="vac-year-row" role="tablist" aria-label="Gone year">
          {goneYears.map((year) => (
            <button
              key={year}
              type="button"
              className={goneYear === year ? "day-chip day-chip-active" : "day-chip"}
              onClick={() => {
                setGoneYear(year);
                setAdding(false);
              }}
            >
              {goneYearLabel(year)}
            </button>
          ))}
        </div>
      </div>
      ) : (
      <div className="vac-toolbar">
        <div className="vac-year-row" role="tablist" aria-label="Yard">
          {DRIVER_ROSTER_YARDS.map((item) => (
            <button
              key={item}
              type="button"
              className={yard === item ? "day-chip day-chip-active" : "day-chip"}
              onClick={() => {
                setYard(item);
                setAdding(false);
                setResetConfirm(false);
                setSelectedIds([]);
              }}
            >
              {driverRosterYardLabel(item)}
            </button>
          ))}
        </div>
      </div>
      )}

      {onGone ? null : kind === "sat" ? (
        <div className="drv-sat-bar">
          <label className="drv-sat-date">
            Planning Saturday
            <input
              className="text-input drv-sat-input"
              type="date"
              value={satDate ?? upcomingSaturday(today)}
              min={upcomingSaturday(today)}
              onChange={(event) => void setSatDate(event.target.value || null)}
            />
          </label>
          {satDate ? <p className="drv-sat-note">{formatMonthDayYear(satDate)}</p> : null}
          {resetConfirm ? (
            <div className="drv-reset-confirm" role="status">
              <p>Replace {yardLabel} Sat Roster with the current Full Roster?</p>
              <button
                type="button"
                className="text-btn amber"
                disabled={resetting}
                onClick={() => void runResetToFull()}
              >
                Reset
              </button>
              <button
                type="button"
                className="text-btn"
                disabled={resetting}
                onClick={() => setResetConfirm(false)}
              >
                Cancel
              </button>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="drv-sat-bar">
          <label className="drv-sat-date">
            As of
            <input
              className="text-input drv-sat-input"
              type="date"
              value={asOf}
              onChange={(event) => {
                const next = event.target.value;
                if (isValidISODate(next)) setAsOf(next);
              }}
            />
          </label>
          <p className="drv-sat-note">
            {formatMonthDayYear(asOf)}
            {vacationWeekOf ? ` · Vacation week of ${formatMonthDayYear(vacationWeekOf)}` : null}
            {vacationNames.length
              ? ` · ${vacationNames.length} on Vacation`
              : " · no Vacation names this week"}
          </p>
          {asOf !== today ? (
            <button
              type="button"
              className="text-btn"
              aria-label="Jump as-of date to today"
              onClick={() => setAsOf(today)}
            >
              Today
            </button>
          ) : null}
        </div>
      )}

      {adding && onGone ? (
        <AddGoneForm
          onCancel={() => setAdding(false)}
          onSave={(input) => {
            void gone.addGone({
              employeeNumber: input.employeeNumber,
              name: input.name,
              hireDate: input.hireDate || null,
              terminationDate: input.terminationDate || null,
              notes: input.notes,
            });
            if (isValidISODate(input.terminationDate)) {
              setGoneYear(yearOfISO(input.terminationDate));
            } else {
              setGoneYear(currentGoneYear);
            }
            setAdding(false);
          }}
        />
      ) : null}
      {adding && !onGone ? (
        <AddRosterForm
          kind={kind}
          yard={yard}
          store={store}
          onCancel={() => setAdding(false)}
          onSave={async (emp, name, status, assignedTruck, driverType) => {
            const result = await addDriver({
              truckNumber: emp,
              assignedTruck: assignedTruck || null,
              name,
              status,
              driverType,
              forDate: satDate,
            });
            if (result.conflictName) return result.conflictName;
            setAdding(false);
            return null;
          }}
        />
      ) : null}

      {!onGone && kind === "sat" ? (
        <div className="drv-copy-card">
          <div className="drv-copy-toolbar drv-worklist-toolbar">
            <p className="drv-copy-label">Saturday Worklist message</p>
            <div className="drv-worklist-actions">
              <div className="drv-worklist-prefix" role="group" aria-label="Title prefix">
                {WORKLIST_PREFIXES.map((option) => (
                  <button
                    key={option || "none"}
                    type="button"
                    className={`text-btn${worklistPrefix === option ? " is-selected" : ""}`}
                    aria-pressed={worklistPrefix === option}
                    onClick={() => worklist.setPrefix(planningSaturday, option as WorklistPrefix)}
                  >
                    {option || "No prefix"}
                  </button>
                ))}
              </div>
              <button type="button" className="text-btn amber" onClick={() => void onCopy(copyTextValue, "yard")}>
                {copied === "yard" ? "Copied" : "Copy list"}
              </button>
              <button
                type="button"
                className="text-btn amber"
                disabled={!allYardsWorklist}
                onClick={() => allYardsWorklist && void onCopy(allYardsWorklist.text, "all")}
              >
                {copied === "all" ? "Copied" : "Copy all yards"}
              </button>
              <button type="button" className="text-btn" onClick={onPrintYard}>
                Print
              </button>
              <button type="button" className="text-btn" onClick={onPrintAll}>
                Print all yards
              </button>

            </div>
          </div>
          <label className="drv-worklist-footer">
            Footer (all yards, every desk)
            <input
              className="text-input"
              type="text"
              value={footerDraft ?? worklist.footer}
              placeholder="Footer line"
              onChange={(event) => setFooterDraft(event.target.value)}
              onBlur={commitFooter}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitFooter();
                }
                if (event.key === "Escape") setFooterDraft(null);
              }}
            />
          </label>
          {allYardsWorklist ? (
            <details className="drv-worklist-all">
              <summary>Preview all yards (exactly as Copy all yards)</summary>
              <textarea
                className="drv-copy-block drv-worklist-preview"
                readOnly
                value={allYardsWorklist.text}
                aria-label="All yards Saturday Worklist exactly as copied"
              />
            </details>
          ) : null}
          {copyError ? <p className="form-error">{copyError}</p> : null}
        </div>
      ) : null}

      {((onGone && goneTotal === 0) || (!onGone && !count)) && !adding ? (
        <div className="empty">
          <h2>
            {onGone
              ? "No terminated drivers archived yet"
              : `No ${yardLabel} ${kind === "sat" ? "Saturday planning" : "hired"} drivers yet`}
          </h2>
          <div className="vac-add-actions">
            {!onGone && kind === "sat" && fullCount ? (
              <button
                type="button"
                className="text-btn amber"
                disabled={resetting}
                onClick={() => void runResetToFull()}
              >
                {resetting ? "Resetting…" : "Reset to full roster"}
              </button>
            ) : null}
            <button type="button" className="text-btn" onClick={() => setAdding(true)}>
              + Add driver
            </button>
          </div>
        </div>
      ) : onGone ? (
        <div className="vac-table-wrap drv-table-wrap">
          <table className="vac-table drv-table drv-gone-table">
            <thead>
              <tr>
                <th className="drv-col-truck">Emp #</th>
                <th className="drv-col-name">Name</th>
                <th className="drv-col-hire">Hire date</th>
                <th className="drv-col-term">Termination date</th>
                <th className="drv-col-notes">Notes</th>
                <th className="drv-col-actions"> </th>
              </tr>
            </thead>
            <tbody>
              {goneEntries.map((entry) => (
                <tr key={entry.id} className="drv-row">
                  <td className="drv-col-truck">{entry.employeeNumber ?? "—"}</td>
                  <td className="drv-col-name">
                    <RosterPersonName
                      name={entry.name}
                      type={splitTankerSuffix(entry.name).tanker ? "tanker" : "msw"}
                    />
                  </td>
                  <td className="drv-col-hire">
                    <input
                      className="text-input drv-gone-date"
                      type="date"
                      value={entry.hireDate ?? ""}
                      aria-label={`Hire date for ${entry.name}`}
                      onChange={(event) =>
                        void gone.updateGone(entry.id, { hireDate: event.target.value || null })
                      }
                    />
                  </td>
                  <td className="drv-col-term">
                    <input
                      className="text-input drv-gone-date"
                      type="date"
                      value={entry.terminationDate ?? ""}
                      aria-label={`Termination date for ${entry.name}`}
                      onChange={(event) =>
                        void gone.updateGone(entry.id, {
                          terminationDate: event.target.value || null,
                        })
                      }
                    />
                  </td>
                  <td className="drv-col-notes">
                    <input
                      className="text-input drv-gone-notes"
                      value={entry.notes}
                      aria-label={`Notes for ${entry.name}`}
                      onChange={(event) =>
                        void gone.updateGone(entry.id, { notes: event.target.value })
                      }
                    />
                  </td>
                  <td className="drv-col-actions">
                    <button
                      type="button"
                      className="vac-pill-x drv-remove"
                      aria-label={`Delete ${entry.name} from Gone`}
                      onClick={() => setGoneDelete(entry)}
                    >
                      ×
                    </button>
                  </td>
                </tr>
              ))}
              <tr className="drv-add-row">
                <td colSpan={6}>
                  <button type="button" className="vac-add-link" onClick={() => setAdding(true)}>
                    + Add
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      ) : kind === "sat" ? (
        <div className="drv-sat-board">
          <div className="drv-sat-select-bar">
            {selectedCount ? (
              <>
                <p className="drv-sat-select-count">
                  {selectedCount} selected
                </p>
                <button
                  type="button"
                  className="text-btn amber"
                  onClick={() => void deleteSelected()}
                >
                  Delete selected
                </button>
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => setSelectedIds([])}
                >
                  Clear
                </button>
              </>
            ) : (
              <p className="drv-sat-select-hint">Tap names to select · × removes one</p>
            )}
          </div>
          <div
            ref={satGridRef}
            className="drv-sat-grid"
            role="list"
            aria-label={`${yardLabel} Saturday roster`}
            aria-multiselectable="true"
            style={{ ["--drv-sat-rows" as string]: String(satRows) }}
          >
            {entries.map((entry, index) => {
              const selected = selectedSet.has(entry.id);
              const dragging = satDrag?.id === entry.id;
              const drop = Boolean(satDrag && satDrag.to === index && satDrag.id !== entry.id);
              return (
              <div
                key={entry.id}
                className={`drv-sat-cell${selected ? " is-selected" : ""}${dragging ? " is-dragging" : ""}${drop ? " is-drop" : ""}`}
                role="listitem"
                aria-selected={selected}
                onPointerDown={(event) => startSatPointer(event, entry.id, index)}
              >
                <div className="drv-move drv-sat-cell-move">
                  <button
                    type="button"
                    className="drv-move-btn"
                    aria-label={`Move ${entry.name} up`}
                    disabled={index === 0}
                    onClick={(event) => {
                      event.stopPropagation();
                      void moveDriver(entry.id, -1);
                    }}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="drv-move-btn"
                    aria-label={`Move ${entry.name} down`}
                    disabled={index === entries.length - 1}
                    onClick={(event) => {
                      event.stopPropagation();
                      void moveDriver(entry.id, 1);
                    }}
                  >
                    ↓
                  </button>
                </div>
                <div className="drv-sat-cell-body">
                  <span className="drv-sat-emp">{entry.truckNumber ?? "—"}</span>
                  {signupMatch?.signedUpIds.has(entry.id) ? (
                    <span
                      className="drv-sat-cell-name drv-sat-signed-up"
                      title="Signed up for this Saturday"
                      style={{ background: signupTone.background, color: signupTone.color, borderColor: signupTone.border }}
                    >
                      <RosterPersonName name={entry.name} type={resolveDriverType(store, entry)} />
                    </span>
                  ) : (
                    <span className="drv-sat-cell-name">
                      <RosterPersonName name={entry.name} type={resolveDriverType(store, entry)} />
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className="vac-pill-x drv-remove"
                  aria-label={`Remove ${entry.name}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    setSelectedIds((prev) => prev.filter((id) => id !== entry.id));
                    void removeDriver(entry.id);
                  }}
                >
                  ×
                </button>
              </div>
              );
            })}
          </div>
          {signupMatch && signupMatch.unmatched.length ? (
            <p className="drv-sat-unmatched" aria-label="Signed up, not matched">
              <b>Signed up, not matched:</b>{" "}
              {signupMatch.unmatched.map((s) => (s.number ? `${s.number} ${s.name}`.trim() : s.name)).join(" · ")}
            </p>
          ) : null}
          <button type="button" className="vac-add-link drv-sat-add" onClick={() => setAdding(true)}>
            + Add
          </button>
        </div>
      ) : (
        <FullRosterTable
          yardLabel={yardLabel}
          today={today}
          asOf={asOf}
          onAdd={() => setAdding(true)}
          rows={fullRows}
          onMove={(id, delta) => void moveDriver(id, delta)}
          onRemove={(entry) => setRemoveDialog({ step: "choose", entry })}
          onStatus={(id, status) => void setDriverStatus(id, status)}
          onType={(id, driverType) => void setDriverType(id, driverType)}
          onTruck={(id, value) => setDriverAssignedTruck(id, value || null)}
          onProfile={(id, patch) => void setDriverProfile(id, patch)}
          onNotes={(entry) => setNotesFor(entry)}
        />
      )}

      {removeDialog?.step === "choose" ? (
        <ConfirmOverlay onDismiss={() => setRemoveDialog(null)}>
          <p>
            Remove <strong>{removeDialog.entry.name}</strong> from Full Roster?
          </p>
          <p className="field-hint">
            <strong>Termination</strong> means they left the company — archive them on
            Gone with a termination date. <strong>Edit (remove only)</strong> is a
            list correction and does not add them to Gone.
          </p>
          <div className="overlay-footer tight overlay-footer-stack">
            <button
              type="button"
              className="btn-danger grow"
              onClick={() =>
                setRemoveDialog({
                  step: "terminate",
                  entry: removeDialog.entry,
                  hireDate: removeDialog.entry.hireDate ?? "",
                  terminationDate: today,
                  notes: "",
                })
              }
            >
              Termination
            </button>
            <button type="button" className="text-btn" onClick={() => void confirmEditRemove()}>
              Edit (remove only)
            </button>
            <button type="button" className="btn-ghost" onClick={() => setRemoveDialog(null)}>
              Cancel
            </button>
          </div>
        </ConfirmOverlay>
      ) : null}

      {removeDialog?.step === "terminate" ? (
        <ConfirmOverlay onDismiss={() => setRemoveDialog(null)}>
          <p>
            Archive <strong>{removeDialog.entry.name}</strong> on Gone?
          </p>
          <label className="drv-gone-field">
            Hire date
            <input
              className="text-input drv-gone-date"
              type="date"
              value={removeDialog.hireDate}
              onChange={(event) =>
                setRemoveDialog({ ...removeDialog, hireDate: event.target.value })
              }
            />
          </label>
          <label className="drv-gone-field">
            Termination date
            <input
              className="text-input drv-gone-date"
              type="date"
              value={removeDialog.terminationDate}
              onChange={(event) =>
                setRemoveDialog({ ...removeDialog, terminationDate: event.target.value })
              }
            />
          </label>
          <label className="drv-gone-field">
            Notes
            <input
              className="text-input"
              value={removeDialog.notes}
              onChange={(event) =>
                setRemoveDialog({ ...removeDialog, notes: event.target.value })
              }
              placeholder="Laid Off / Quit / Term / Retired"
              autoComplete="off"
            />
          </label>
          <div className="overlay-footer tight">
            <button type="button" className="btn-ghost" onClick={() => setRemoveDialog(null)}>
              Cancel
            </button>
            <button type="button" className="btn-danger grow" onClick={() => void confirmTermination()}>
              Save on Gone
            </button>
          </div>
        </ConfirmOverlay>
      ) : null}

      {notesFor ? (
        <DriverNotesPopout
          driver={notesDriver ?? notesFor}
          onClose={() => setNotesFor(null)}
        />
      ) : null}

      {goneDelete ? (
        <ConfirmOverlay onDismiss={() => setGoneDelete(null)}>
          <p>
            Delete <strong>{goneDelete.name}</strong> from Gone? This does not put
            them back on Full Roster.
          </p>
          <div className="overlay-footer tight">
            <button type="button" className="btn-ghost" onClick={() => setGoneDelete(null)}>
              Keep
            </button>
            <button
              type="button"
              className="btn-danger grow"
              onClick={() => {
                const id = goneDelete.id;
                setGoneDelete(null);
                void gone.removeGone(id);
              }}
            >
              Delete Gone row
            </button>
          </div>
        </ConfirmOverlay>
      ) : null}
    </div>
  );
}

import { useEffect, useMemo, useState } from "react";
import { Pencil } from "lucide-react";
import { chicagoToday, formatShortDate, parseISODate } from "../lib/chicagoDate";
import {
  activeVacationBankYear,
  latestOpenedVacationBankYear,
  DISPATCH_CREW,
  DAYS_PER_WEEK,
  MAX_VACATION_WEEKS,
  bankDays,
  crewMember,
  daysLeft,
  daysUsed,
  dutyLabel,
  monthNames,
  personName,
  saturdayOnOrAfter,
  usedPercent,
  vacationChipLabel,
  isPlausibleHireDate,
  yearsEmployed,
  type DispatchPerson,
  type SaturdayDuty,
  type SaturdayRow,
} from "../lib/saturdayCrew";
import { useSaturdayCrew } from "../store/SaturdayCrewContext";

const DUTY_CHOICES: SaturdayDuty[] = ["mike", "tim", "keith", "everyone", "open"];

export function DispatchScreen() {
  const today = chicagoToday();
  const { boardFor, addDay, removeDay, setDuty, setNote, setWeeks, setStartDate } = useSaturdayCrew();
  const [year, setYear] = useState(() => parseISODate(today).y);
  const [month, setMonth] = useState(() => parseISODate(today).m - 1);
  const [selected, setSelected] = useState(() => saturdayOnOrAfter(today));
  const [drafts, setDrafts] = useState<Record<DispatchPerson, string>>({
    tim: "",
    keith: "",
    mike: "",
  });
  const [noteDraft, setNoteDraft] = useState<string | null>(null);
  const [startEdit, setStartEdit] = useState<DispatchPerson | null>(null);
  const [startDraft, setStartDraft] = useState("");
  /** Per-card bank year picked with the arrows; unset means the active bank. */
  const [viewBank, setViewBank] = useState<Partial<Record<DispatchPerson, number>>>({});

  function closeStartEdit() {
    setStartEdit(null);
    setStartDraft("");
  }

  function openStartEdit(person: DispatchPerson, current: string | null) {
    setStartEdit((open) => {
      if (open === person) {
        setStartDraft("");
        return null;
      }
      setStartDraft(current ?? "");
      return person;
    });
  }

  function commitStartDraft(person: DispatchPerson, value: string, close: boolean) {
    if (isPlausibleHireDate(value, today)) {
      setStartDate(year, person, value);
    }
    if (close) closeStartEdit();
  }

  useEffect(() => {
    if (!startEdit) return;
    const editing = startEdit;
    function onPointer(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(".dispatch-start-pop, .dispatch-pencil")) return;
      // Commit only a finished date; never save mid-typed years like 0002.
      if (isPlausibleHireDate(startDraft, today)) {
        setStartDate(year, editing, startDraft);
      }
      closeStartEdit();
    }
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [startEdit, startDraft, year, today, setStartDate]);

  const board = boardFor(year);
  const thisSaturday = saturdayOnOrAfter(today);
  const rows = useMemo(
    () => board.saturdays.filter((row) => parseISODate(row.date).m - 1 === month),
    [board.saturdays, month],
  );
  const selectedRow =
    board.saturdays.find((row) => row.date === selected) ?? rows[0] ?? null;
  const jul4 = board.saturdays.find((row) => row.date === `${year}-07-04`);
  const noteValue = noteDraft ?? selectedRow?.note ?? "";

  function shiftYear(delta: number) {
    const nextYear = year + delta;
    const nextBoard = boardFor(nextYear);
    const inMonth = nextBoard.saturdays.filter((row) => parseISODate(row.date).m - 1 === month);
    const keep = inMonth.find((row) => row.date === thisSaturday) ?? inMonth[0];
    setYear(nextYear);
    setNoteDraft(null);
    if (keep) setSelected(keep.date);
  }

  function openMonth(nextMonth: number) {
    setMonth(nextMonth);
    setNoteDraft(null);
    const inMonth = board.saturdays.filter((row) => parseISODate(row.date).m - 1 === nextMonth);
    const keep = inMonth.find((row) => row.date === thisSaturday) ?? inMonth[0];
    if (keep) setSelected(keep.date);
  }

  function choose(date: string) {
    setSelected(date);
    setNoteDraft(null);
  }

  function commitNote(row: SaturdayRow) {
    if (noteDraft === null) return;
    setNote(year, row.date, noteDraft);
    setNoteDraft(null);
  }

  return (
    <section className="screen dispatch-screen">
      <header className="dispatch-head">
        <div>
          <h1 className="page-title">Dispatch</h1>
          <p className="desk-sub">Saturday crew on the right. Vacation days on the left.</p>
        </div>
        <div className="dispatch-year">
          <button type="button" onClick={() => shiftYear(-1)} aria-label="Previous year">
            ‹
          </button>
          <span>{year}</span>
          <button type="button" onClick={() => shiftYear(1)} aria-label="Next year">
            ›
          </button>
        </div>
      </header>

      <div className="dispatch-split">
        <section className="dispatch-col">
          <div className="dispatch-panel-h">
            <h2>Vacation days</h2>
          </div>
          <p className="dispatch-hint">
            A week is {DAYS_PER_WEEK} days. Each card shows that person&apos;s active vacation
            year. A card moves to the next year&apos;s bank once the earlier bank is used up and
            the next anniversary has come. Use the arrows beside the bank year to look back at
            earlier years. Saturday year is on the right.
          </p>
          <div className="dispatch-cards">
            {DISPATCH_CREW.map((person) => {
              const activeBank = activeVacationBankYear(person.id, today, boardFor);
              const latestOpened = latestOpenedVacationBankYear(person.id, today, boardFor);
              const bankYear = viewBank[person.id] ?? activeBank;
              const vacBoard = boardFor(bankYear);
              const member = crewMember(vacBoard, person.id);
              const weeks = member.weeks;
              const used = daysUsed(vacBoard.vacations, person.id);
              const left = daysLeft(vacBoard, person.id);
              const tenure = yearsEmployed(member.startDate, today);
              const chips = vacBoard.vacations.filter((use) => use.person === person.id);
              return (
                <article key={person.id} className="dispatch-card">
                  <div className="dispatch-card-top">
                    <div className="dispatch-who">
                      <i className={`dispatch-swatch is-${person.id}`} />
                      <span className="dispatch-name">
                        {person.name}
                        {member.startDate && isPlausibleHireDate(member.startDate, today) ? (
                          <span className="dispatch-name-tip">
                            Started {formatShortDate(member.startDate)}, {parseISODate(member.startDate).y}
                          </span>
                        ) : null}
                      </span>
                      {tenure !== null ? (
                        <span className="dispatch-tenure">
                          {tenure} {tenure === 1 ? "year" : "years"}
                        </span>
                      ) : null}
                      <button
                        type="button"
                        className="dispatch-pencil"
                        aria-label={`Edit ${person.name} start date`}
                        onClick={() => openStartEdit(person.id, member.startDate)}
                      >
                        <Pencil size={14} strokeWidth={2} aria-hidden />
                      </button>
                      {startEdit === person.id ? (
                        <div className="dispatch-start-pop">
                          <label>
                            Start date
                            <input
                              type="date"
                              autoFocus
                              aria-label={`${person.name} start date`}
                              value={startDraft}
                              onChange={(event) => {
                                const value = event.target.value;
                                setStartDraft(value);
                                // Keep the popover open while typing. Save only a finished year.
                                if (isPlausibleHireDate(value, today)) {
                                  setStartDate(bankYear, person.id, value);
                                }
                              }}
                              onKeyDown={(event) => {
                                if (event.key === "Escape") {
                                  event.preventDefault();
                                  closeStartEdit();
                                }
                                if (event.key === "Enter") {
                                  event.preventDefault();
                                  commitStartDraft(person.id, startDraft, true);
                                }
                              }}
                            />
                          </label>
                        </div>
                      ) : null}
                    </div>
                    <div className="dispatch-weeks">
                      <button
                        type="button"
                        aria-label={`Fewer weeks for ${person.name}`}
                        disabled={weeks <= 0}
                        onClick={() => setWeeks(bankYear, person.id, weeks - 1)}
                      >
                        −
                      </button>
                      <input
                        type="number"
                        min={0}
                        max={MAX_VACATION_WEEKS}
                        aria-label={`${person.name} vacation weeks`}
                        value={weeks}
                        onChange={(event) => {
                          const next = Number(event.target.value);
                          if (!Number.isFinite(next)) return;
                          setWeeks(bankYear, person.id, next);
                        }}
                      />
                      <span>weeks</span>
                      <button
                        type="button"
                        aria-label={`More weeks for ${person.name}`}
                        disabled={weeks >= MAX_VACATION_WEEKS}
                        onClick={() => setWeeks(bankYear, person.id, weeks + 1)}
                      >
                        +
                      </button>
                    </div>
                  </div>
                  <div className="dispatch-left-row">
                    <div className="dispatch-left-num">
                      {left}
                      <span>days left</span>
                    </div>
                    <div className="dispatch-bank">
                      {used} used · {bankDays(weeks)} days ·{" "}
                      <span className="dispatch-bank-pick">
                        <button
                          type="button"
                          aria-label={`${person.name} previous vacation bank year`}
                          onClick={() =>
                            setViewBank((current) => ({ ...current, [person.id]: bankYear - 1 }))
                          }
                        >
                          ‹
                        </button>
                        <span>bank {bankYear}</span>
                        <button
                          type="button"
                          aria-label={`${person.name} next vacation bank year`}
                          disabled={bankYear >= latestOpened}
                          onClick={() =>
                            setViewBank((current) => {
                              const next = bankYear + 1;
                              // Back on the active bank: follow it again if it moves later.
                              return { ...current, [person.id]: next === activeBank ? undefined : next };
                            })
                          }
                        >
                          ›
                        </button>
                      </span>
                    </div>
                  </div>
                  <div className="dispatch-track">
                    <i className={`is-${person.id}`} style={{ width: `${usedPercent(vacBoard, person.id)}%` }} />
                  </div>
                  <div className="dispatch-chips">
                    {chips.map((use) => (
                      <span key={use.id} className="dispatch-chip">
                        {vacationChipLabel(use)}
                        <button
                          type="button"
                          aria-label={`Remove ${vacationChipLabel(use)}`}
                          onClick={() => removeDay(bankYear, use.id)}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                  <form
                    className="dispatch-add"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const date = drafts[person.id];
                      if (!date) return;
                      addDay(bankYear, person.id, date);
                      setDrafts((current) => ({ ...current, [person.id]: "" }));
                    }}
                  >
                    <input
                      type="date"
                      aria-label={`${person.name} vacation date`}
                      min={`${bankYear}-01-01`}
                      max={`${bankYear + 1}-12-31`}
                      value={drafts[person.id]}
                      onChange={(event) =>
                        setDrafts((current) => ({ ...current, [person.id]: event.target.value }))
                      }
                    />
                    <button type="submit">Add day</button>
                  </form>
                </article>
              );
            })}
          </div>
        </section>

        <section className="dispatch-col">
          <div className="dispatch-panel-h">
            <h2>Saturday schedule</h2>
            <p>Click a Saturday, then pick who works.</p>
          </div>
          <div className="dispatch-months">
            {monthNames().map((name, index) => (
              <button
                key={name}
                type="button"
                className={index === month ? "is-on" : ""}
                onClick={() => openMonth(index)}
              >
                {name}
              </button>
            ))}
          </div>
          {jul4?.duty === "open" ? (
            <p className="dispatch-callout">
              Jul 4 is blank on the sheet. Open that month and set a name, or choose Everyone.
            </p>
          ) : null}
          <div className="dispatch-editor">
            <div className="dispatch-sat-list">
              {rows.map((row) => (
                <button
                  key={row.date}
                  type="button"
                  className={row.date === selectedRow?.date ? "is-selected" : ""}
                  onClick={() => choose(row.date)}
                >
                  <span className="dispatch-date">{formatShortDate(row.date)}</span>
                  <span className={`dispatch-pill is-${row.duty}`}>{dutyLabel(row.duty)}</span>
                  {row.with ? <span className="dispatch-with">with {personName(row.with)}</span> : null}
                  {row.note ? <span className="dispatch-note">{row.note}</span> : null}
                  {row.date === thisSaturday ? <span className="dispatch-now">This Sat</span> : null}
                </button>
              ))}
            </div>
            {selectedRow ? (
              <div className="dispatch-menu">
                <p>{formatShortDate(selectedRow.date)} who works</p>
                {DUTY_CHOICES.map((duty) => (
                  <button
                    key={duty}
                    type="button"
                    className={selectedRow.duty === duty ? "is-pick" : ""}
                    onClick={() => {
                      commitNote(selectedRow);
                      setDuty(year, selectedRow.date, duty);
                    }}
                  >
                    {dutyLabel(duty)}
                    {selectedRow.duty === duty ? <span>✓</span> : null}
                  </button>
                ))}
                <label className="dispatch-note-field">
                  Note
                  <input
                    value={noteValue}
                    placeholder="Optional note"
                    onChange={(event) => setNoteDraft(event.target.value)}
                    onBlur={() => commitNote(selectedRow)}
                  />
                </label>
              </div>
            ) : null}
          </div>
          <div className="dispatch-log">
            <h3>Change log</h3>
            {board.log.length ? (
              <ul>
                {board.log.map((entry) => (
                  <li key={entry.id}>{entry.text}</li>
                ))}
              </ul>
            ) : (
              <p>No changes yet.</p>
            )}
          </div>
        </section>
      </div>
    </section>
  );
}

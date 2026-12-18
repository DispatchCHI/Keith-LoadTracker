import { useMemo, useState, type FormEvent } from "react";
import { MapPin, Pencil, Plus, Search, X } from "lucide-react";
import { chicagoToday } from "../lib/chicagoDate";
import {
  MONTH_NAMES,
  addDaysIso,
  dayCount,
  dayPay,
  dayPayLabel,
  daysBetween,
  initials,
  knownDrivers,
  knownLocations,
  md,
  mwd,
  normalizeLocation,
  notesLabel,
  rangeLabel,
  reasonKind,
  reasonLabel,
  sortTrips,
  tripDays,
  tripStatus,
  weekdayOf,
  type OutOfTownTrip,
} from "../lib/outOfTown";
import { useOutOfTown, type TripInput } from "../store/OutOfTownContext";
import "../styles/outOfTown.css";

type View = "now" | "timeline" | "history";

const VIEWS: { id: View; label: string }[] = [
  { id: "now", label: "Now" },
  { id: "timeline", label: "Timeline" },
  { id: "history", label: "History" },
];

function Avatar({ name, small = false }: { name: string; small?: boolean }) {
  return <span className={small ? "oot-avatar oot-avatar-sm" : "oot-avatar"}>{initials(name)}</span>;
}

function ReasonTag({ trip }: { trip: OutOfTownTrip }) {
  const kind = reasonKind(trip.reason);
  const label = kind === "none" ? "No reason" : reasonLabel(trip.reason);
  return <span className={`oot-tag oot-tag-${kind}`}>{label}</span>;
}

type CycleDay = (trip: OutOfTownTrip, day: string) => void;

/** Small legend for the extra-pay day colors. */
function PayLegend({ prefix }: { prefix: string }) {
  return (
    <div className={`${prefix} oot-pay-legend`} aria-label="Extra pay day colors">
      <span><i className="oot-pay-swatch oot-pay-green" />Green = Extra pay entered</span>
      <span><i className="oot-pay-swatch oot-pay-yellow" />Yellow = Processed</span>
      <span><i className="oot-pay-swatch" />No color = Not entered yet</span>
      <span className="oot-muted">Click a day to change its color</span>
    </div>
  );
}

/** Clickable extra-pay day cells for one trip (each click cycles the color). */
function PayDays({ trip, today, onCycle, compact = false }: { trip: OutOfTownTrip; today: string; onCycle: CycleDay; compact?: boolean }) {
  return (
    <div className={compact ? "oot-pay-days is-compact" : "oot-pay-days"} aria-label={`${trip.driver} extra pay by day`}>
      {tripDays(trip).map((d) => {
        const st = dayPay(trip, d);
        const cls = "oot-pay-day" + (st ? ` oot-pay-${st}` : "") + (d === today ? " is-today" : "") + (weekdayOf(d) === 0 || weekdayOf(d) === 6 ? " is-weekend" : "");
        const label = `${mwd(d)}: ${dayPayLabel(st)}. Click to change.`;
        return (
          <button key={d} type="button" className={cls} title={label} aria-label={label} onClick={() => onCycle(trip, d)}>
            <small>{"SMTWTFS"[weekdayOf(d)]}</small>
            <b>{md(d)}</b>
          </button>
        );
      })}
    </div>
  );
}

function longDay(today: string): string {
  const [y, m, d] = today.split("-").map(Number);
  const wd = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][weekdayOf(today)];
  return `${wd}, ${MONTH_NAMES[m - 1].slice(0, 3)} ${d}, ${y}`;
}

/* ---------------- Now ---------------- */

function NowView({ trips, today, onEdit, onCycle }: { trips: OutOfTownTrip[]; today: string; onEdit: (t: OutOfTownTrip) => void; onCycle: CycleDay }) {
  const out = trips.filter((t) => tripStatus(t, today) === "out").sort((a, b) => a.location.localeCompare(b.location) || a.driver.localeCompare(b.driver));
  const upcoming = trips
    .filter((t) => tripStatus(t, today) === "upcoming" && daysBetween(today, t.start) <= 14)
    .sort((a, b) => a.start.localeCompare(b.start));
  const recent = trips
    .filter((t) => tripStatus(t, today) === "back" && daysBetween(t.end, today) <= 14)
    .sort((a, b) => b.end.localeCompare(a.end) || a.location.localeCompare(b.location) || a.driver.localeCompare(b.driver));
  const backWeek = trips.filter((t) => tripStatus(t, today) === "back" && daysBetween(t.end, today) <= 7).length;
  const year = today.slice(0, 4);
  const yearTrips = trips.filter((t) => t.start.slice(0, 4) === year);

  const groups = new Map<string, OutOfTownTrip[]>();
  for (const t of out) groups.set(t.location, [...(groups.get(t.location) ?? []), t]);

  const byEnd = new Map<string, OutOfTownTrip[]>();
  for (const t of recent) byEnd.set(t.end, [...(byEnd.get(t.end) ?? []), t]);

  const locs = new Map<string, { trips: number; days: number }>();
  for (const t of yearTrips) {
    const cur = locs.get(t.location) ?? { trips: 0, days: 0 };
    locs.set(t.location, { trips: cur.trips + 1, days: cur.days + dayCount(t.start, t.end) });
  }
  const topLocs = [...locs.entries()].sort((a, b) => b[1].trips - a[1].trips || a[0].localeCompare(b[0])).slice(0, 6);
  const maxTrips = topLocs[0]?.[1].trips ?? 1;

  return (
    <>
      <div className="oot-stats">
        <div className="oot-stat is-out"><span>Out now</span><b>{out.length}</b><small>{groups.size} location{groups.size === 1 ? "" : "s"}</small></div>
        <div className="oot-stat"><span>Upcoming</span><b>{upcoming.length}</b><small>next 14 days</small></div>
        <div className="oot-stat"><span>Back in last 7 days</span><b>{backWeek}</b><small>trips ended {md(addDaysIso(today, -7))}–{md(addDaysIso(today, -1))}</small></div>
        <div className="oot-stat"><span>Trips in {year}</span><b>{yearTrips.length}</b><small>{new Set(yearTrips.map((t) => t.driver)).size} drivers</small></div>
      </div>
      <div className="oot-cols">
        <div className="oot-main">
          <div className="oot-sec-h"><h2>Out now</h2><span className="oot-muted">{mwd(today)} · grouped by location</span></div>
          {out.length > 0 ? <PayLegend prefix="oot-pay-legend-now" /> : null}
          {out.length === 0 ? <div className="oot-card oot-empty">Nobody is out of town today.</div> : null}
          {[...groups.entries()].map(([loc, ts]) => (
            <section key={loc} className="oot-loc">
              <header className="oot-loc-h"><MapPin size={15} aria-hidden /><b>{loc}</b><span className="oot-count">{ts.length}</span></header>
              <div className="oot-trips">
                {ts.map((t) => {
                  const total = dayCount(t.start, t.end);
                  const done = Math.min(total, daysBetween(t.start, today) + 1);
                  const left = daysBetween(today, t.end);
                  const pct = Math.round((100 * done) / total);
                  return (
                    <div key={t.id} className="oot-trip">
                      <div className="oot-trip-top">
                        <Avatar name={t.driver} />
                        <div className="oot-who"><b>{t.driver}</b>{t.emp ? <span className="oot-muted">#{t.emp}</span> : null}</div>
                        <ReasonTag trip={t} />
                        <button type="button" className="oot-edit" aria-label={`Edit ${t.driver} trip`} onClick={() => onEdit(t)}><Pencil size={13} aria-hidden /></button>
                      </div>
                      <div className="oot-dates">{mwd(t.start)} – {mwd(t.end)}<span className="oot-muted"> · {total} day{total === 1 ? "" : "s"}</span></div>
                      <div className="oot-prog"><i style={{ width: `${pct}%` }} /><u style={{ left: `${pct}%` }} /></div>
                      <div className="oot-foot"><span>Day {done} of {total}</span><b className={left === 0 ? "is-today" : ""}>{left === 0 ? "Back today" : left === 1 ? "Back tomorrow" : `Back in ${left} days`}</b></div>
                      <PayDays trip={t} today={today} onCycle={onCycle} compact />
                      {notesLabel(t) ? <div className="oot-trip-note">{notesLabel(t)}</div> : null}
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
          <div className="oot-sec-h"><h2>Upcoming</h2><span className="oot-muted">leaving soon</span></div>
          {upcoming.length === 0 ? <div className="oot-card oot-empty">No trips scheduled in the next 14 days.</div> : null}
          <div className="oot-up-wrap">
            {upcoming.map((t) => {
              const until = daysBetween(today, t.start);
              return (
                <div key={t.id} className="oot-trip oot-trip-up">
                  <div className="oot-trip-top">
                    <Avatar name={t.driver} />
                    <div className="oot-who"><b>{t.driver}</b>{t.emp ? <span className="oot-muted">#{t.emp}</span> : null}</div>
                    <ReasonTag trip={t} />
                    <button type="button" className="oot-edit" aria-label={`Edit ${t.driver} trip`} onClick={() => onEdit(t)}><Pencil size={13} aria-hidden /></button>
                  </div>
                  <div className="oot-locline"><MapPin size={14} aria-hidden />{t.location}</div>
                  <div className="oot-dates">{mwd(t.start)} – {mwd(t.end)}<span className="oot-muted"> · {dayCount(t.start, t.end)} days</span></div>
                  <div className="oot-foot"><span className="oot-muted">{reasonKind(t.reason) === "none" ? "Reason not set" : ""}</span><b>{until === 1 ? "Leaves tomorrow" : `Leaves in ${until} days`}</b></div>
                </div>
              );
            })}
          </div>
          <div className="oot-card oot-sum">
            <div className="oot-sec-h"><h2>Top locations · {year}</h2><span className="oot-muted">trips · days away</span></div>
            <div className="oot-sum-grid">
              {topLocs.map(([loc, v]) => (
                <div key={loc} className="oot-sum-row"><span>{loc}</span><div className="oot-sum-bar"><i style={{ width: `${Math.round((100 * v.trips) / maxTrips)}%` }} /></div><b>{v.trips}</b><span className="oot-muted">{v.days} days</span></div>
              ))}
            </div>
          </div>
        </div>
        <aside className="oot-side">
          <div className="oot-card oot-back">
            <div className="oot-sec-h"><h2>Recently back</h2><span className="oot-muted">last 14 days</span></div>
            {recent.length === 0 ? <p className="oot-muted">No trips ended in the last 14 days.</p> : null}
            {[...byEnd.entries()].map(([end, ts]) => {
              const ago = daysBetween(end, today);
              return (
                <div key={end} className="oot-back-group">
                  <div className="oot-back-h"><b>Back {mwd(end)}</b><span className="oot-muted">{ago} day{ago === 1 ? "" : "s"} ago · {ts.length} trip{ts.length === 1 ? "" : "s"}</span></div>
                  {ts.map((t) => (
                    <div key={t.id} className="oot-back-row">
                      <Avatar name={t.driver} small />
                      <b>{t.driver}</b>
                      <span className="oot-back-loc"><MapPin size={13} aria-hidden />{t.location}</span>
                      <span className="oot-muted">{rangeLabel(t.start, t.end)} · {dayCount(t.start, t.end)}d</span>
                      <ReasonTag trip={t} />
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        </aside>
      </div>
    </>
  );
}

/* ---------------- Timeline ---------------- */

const WINDOW_DAYS = 42;
/** Height of one trip line on the Timeline (label + day cells). */
const LANE_H = 48;

/** How many lines a row needs so overlapping trips don't cover each other. */
function laneCount(ts: OutOfTownTrip[]): number {
  const ends: string[] = [];
  for (const t of [...ts].sort((a, b) => a.start.localeCompare(b.start))) {
    const lane = ends.findIndex((end) => end < t.start);
    if (lane < 0) ends.push(t.end);
    else ends[lane] = t.end;
  }
  return Math.max(1, ends.length);
}

function sundayOnOrBefore(iso: string): string {
  return addDaysIso(iso, -weekdayOf(iso));
}

function TimelineView({ trips, today, onEdit, onCycle }: { trips: OutOfTownTrip[]; today: string; onEdit: (t: OutOfTownTrip) => void; onCycle: CycleDay }) {
  const [offset, setOffset] = useState(0);
  const [by, setBy] = useState<"driver" | "location">("driver");
  const w0 = addDaysIso(sundayOnOrBefore(today), -21 + offset * 7);
  const daysList = Array.from({ length: WINDOW_DAYS }, (_, i) => addDaysIso(w0, i));
  const w1 = daysList[WINDOW_DAYS - 1];
  const pct = (i: number) => (100 * i) / WINDOW_DAYS;

  const win = trips.filter((t) => t.end >= w0 && t.start <= w1);
  const keyOf = (t: OutOfTownTrip) => (by === "driver" ? t.driver : t.location);
  const rows = new Map<string, OutOfTownTrip[]>();
  for (const t of win) rows.set(keyOf(t), [...(rows.get(keyOf(t)) ?? []), t]);

  const rank = (ts: OutOfTownTrip[]) => (ts.some((t) => tripStatus(t, today) === "out") ? 0 : ts.some((t) => tripStatus(t, today) === "upcoming") ? 1 : 2);
  const order = [...rows.keys()].sort((a, b) => {
    const ta = rows.get(a)!;
    const tb = rows.get(b)!;
    const ra = rank(ta);
    const rb = rank(tb);
    if (ra !== rb) return ra - rb;
    const la = ta.map((t) => t.end).sort().pop()!;
    const lb = tb.map((t) => t.end).sort().pop()!;
    return lb.localeCompare(la) || a.localeCompare(b);
  });

  const months: { left: number; width: number; label: string; short: boolean }[] = [];
  for (let i = 0; i < WINDOW_DAYS; ) {
    const m = daysList[i].slice(0, 7);
    let j = i;
    while (j < WINDOW_DAYS && daysList[j].slice(0, 7) === m) j++;
    const span = j - i;
    const mon = MONTH_NAMES[Number(m.slice(5)) - 1].slice(0, 3);
    months.push({ left: pct(i), width: pct(span), label: span >= 7 ? `${mon} ${m.slice(0, 4)}` : mon, short: span < 4 });
    i = j;
  }
  const todayIdx = daysList.indexOf(today);

  const bands = (
    <>
      {daysList.map((d, i) => (weekdayOf(d) === 0 || weekdayOf(d) === 6 ? <i key={`w${d}`} className="oot-ob-weekend" style={{ left: `${pct(i)}%`, width: `${pct(1)}%` }} /> : null))}
      {Array.from({ length: WINDOW_DAYS / 7 + 1 }, (_, w) => <i key={`l${w}`} className="oot-ob-weekline" style={{ left: `${pct(w * 7)}%` }} />)}
      {todayIdx >= 0 ? <i className="oot-ob-today" style={{ left: `${pct(todayIdx)}%`, width: `${pct(1)}%` }} /> : null}
    </>
  );

  const occ = daysList.map((d) => new Set(win.filter((t) => t.start <= d && d <= t.end).map((t) => t.driver)).size);
  const maxOcc = Math.max(1, ...occ);
  const outToday = new Set(trips.filter((t) => tripStatus(t, today) === "out").map((t) => t.driver)).size;

  return (
    <>
      <div className="oot-ob-toolbar">
        <div className="oot-ob-seg">
          <button type="button" aria-label="Previous weeks" onClick={() => setOffset((o) => o - 1)}>‹</button>
          <b>{md(w0)} – {md(w1)}</b>
          <button type="button" aria-label="Next weeks" onClick={() => setOffset((o) => o + 1)}>›</button>
          <button type="button" className="oot-ob-today-btn" onClick={() => setOffset(0)}>Today</button>
        </div>
        <div className="oot-ob-seg">
          <button type="button" className={by === "driver" ? "is-on" : ""} onClick={() => setBy("driver")}>By driver</button>
          <button type="button" className={by === "location" ? "is-on" : ""} onClick={() => setBy("location")}>By location</button>
        </div>
        <div className="oot-ob-legend">
          <span><i className="oot-lg-out" />Out now</span>
          <span><i className="oot-lg-up" />Upcoming</span>
          <span><i className="oot-lg-back" />Completed</span>
          <span><i className="oot-lg-dlv" />Delivery</span>
          <span><i className="oot-lg-none" />No reason yet</span>
        </div>
      </div>
      <PayLegend prefix="oot-pay-legend-tl" />
      <div className="oot-card oot-ob-board">
        <div className="oot-ob-row oot-ob-head">
          <div className="oot-ob-name oot-ob-name-h"><b>{order.length} {by === "driver" ? "drivers" : "locations"}</b><span className="oot-muted">{win.length} trips · {outToday} out today</span></div>
          <div className="oot-ob-track oot-ob-track-h">
            <div className="oot-ob-months">{months.map((m, i) => <div key={i} className={m.short ? "oot-ob-month oot-ob-month-short" : "oot-ob-month"} style={{ left: `${m.left}%`, width: `${m.width}%` }}>{m.label}</div>)}</div>
            <div className="oot-ob-weeks">{Array.from({ length: WINDOW_DAYS / 7 }, (_, w) => <div key={w} className="oot-ob-week" style={{ left: `${pct(w * 7)}%`, width: `${pct(7)}%` }}>Week of {md(daysList[w * 7])}</div>)}</div>
            <div className="oot-ob-days">{daysList.map((d, i) => {
              const wd = weekdayOf(d);
              const cls = "oot-ob-day" + (wd === 0 || wd === 6 ? " is-weekend" : "") + (d === today ? " is-today" : "");
              return <div key={d} className={cls} style={{ left: `${pct(i)}%`, width: `${pct(1)}%` }}><small>{"SMTWTFS"[wd]}</small><b>{Number(d.slice(8))}</b></div>;
            })}</div>
          </div>
        </div>
        {order.length === 0 ? <div className="oot-empty">No trips in these weeks.</div> : null}
        {order.map((name) => {
          const ts = [...rows.get(name)!].sort((a, b) => a.start.localeCompare(b.start));
          const cur = ts.some((t) => tripStatus(t, today) === "out");
          const upc = ts.some((t) => tripStatus(t, today) === "upcoming");
          const lastEnd = ts.map((t) => t.end).sort().pop()!;
          return (
            <div key={name} className="oot-ob-row" style={laneCount(ts) > 1 ? { minHeight: `${laneCount(ts) * LANE_H + 4}px` } : undefined}>
              <div className="oot-ob-name">
                {by === "driver" ? <Avatar name={name} small /> : <MapPin size={15} aria-hidden className="oot-muted" />}
                <b>{name}</b>
                {cur ? <span className="oot-ob-badge oot-ob-badge-out">Out now</span> : upc ? <span className="oot-ob-badge oot-ob-badge-up">Upcoming</span> : <span className="oot-ob-badge">Back {md(lastEnd)}</span>}
              </div>
              <div className="oot-ob-track">
                {bands}
                {(() => {
                  // Overlapping trips in one row each get their own line, so every day cell stays clickable.
                  const laneEnds: string[] = [];
                  const laneOf = new Map<string, number>();
                  for (const t of ts) {
                    let lane = laneEnds.findIndex((end) => end < t.start);
                    if (lane < 0) { lane = laneEnds.length; laneEnds.push(t.end); } else laneEnds[lane] = t.end;
                    laneOf.set(t.id, lane);
                  }
                  return (
                    <>
                      {ts.map((t) => {
                  const s = t.start < w0 ? w0 : t.start;
                  const e = t.end > w1 ? w1 : t.end;
                  const i0 = daysBetween(w0, s);
                  const width = daysBetween(s, e) + 1;
                  const st = tripStatus(t, today);
                  const contL = t.start < w0;
                  const contR = t.end > w1;
                  const kind = reasonKind(t.reason);
                  const labelName = by === "driver" ? t.location.split(",")[0] : t.driver;
                  const label = `${contL ? "‹ " : ""}${labelName} · ${rangeLabel(t.start, t.end)}${contR ? " ›" : ""}`;
                  const cls = `oot-ob-bar oot-ob-trip oot-ob-${st} oot-ob-k-${kind}${contL ? " oot-ob-cont-l" : ""}`;
                  const lane = laneOf.get(t.id) ?? 0;
                  const cells = Array.from({ length: width }, (_, k) => addDaysIso(s, k));
                  return (
                    <div key={t.id} className={cls} style={{ top: `${6 + lane * LANE_H}px`, left: `calc(${pct(i0)}% + ${contL ? 0 : 1}px)`, width: `calc(${pct(width)}% - ${contL || contR ? 1 : 2}px)` }}>
                      <div className="oot-ob-trip-h">
                        <span title={`${t.driver} · ${t.location} · ${rangeLabel(t.start, t.end)}`}>{label}</span>
                        <button type="button" className="oot-ob-trip-edit" aria-label={`Edit ${t.driver} trip ${md(t.start)}`} title="Edit trip" onClick={() => onEdit(t)}><Pencil size={11} aria-hidden /></button>
                      </div>
                      <div className="oot-ob-cells">
                        {cells.map((d, k) => {
                          const pay = dayPay(t, d);
                          const ccls = "oot-ob-cell" + (pay ? ` oot-pay-${pay}` : "") + (d === today ? " is-today" : "");
                          const dl = `${t.driver} ${mwd(d)}: ${dayPayLabel(pay)}. Click to change.`;
                          return <button key={d} type="button" className={ccls} style={{ left: `${(100 * k) / width}%`, width: `${100 / width}%` }} title={dl} aria-label={dl} onClick={() => onCycle(t, d)}>{Number(d.slice(8))}</button>;
                        })}
                      </div>
                    </div>
                  );
                      })}
                    </>
                  );
                })()}
              </div>
            </div>
          );
        })}
        <div className="oot-ob-row oot-ob-occ">
          <div className="oot-ob-name"><b>Drivers out</b><span className="oot-muted">per day</span></div>
          <div className="oot-ob-track">
            {bands}
            {daysList.map((d, i) => (
              <div key={d} className={d === today ? "oot-ob-occ-cell is-today" : "oot-ob-occ-cell"} style={{ left: `${pct(i)}%`, width: `${pct(1)}%` }}>
                <i style={{ height: `${Math.round((26 * occ[i]) / maxOcc)}px` }} /><span>{occ[i] || ""}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}

/* ---------------- History ---------------- */

function HistoryView({ trips, today, onEdit }: { trips: OutOfTownTrip[]; today: string; onEdit: (t: OutOfTownTrip) => void }) {
  const thisYear = today.slice(0, 4);
  const [query, setQuery] = useState("");
  const [driver, setDriver] = useState("");
  const [location, setLocation] = useState("");
  const [reason, setReason] = useState("");
  const [year, setYear] = useState(thisYear);

  const drivers = useMemo(() => knownDrivers(trips), [trips]);
  const locations = useMemo(() => knownLocations(trips), [trips]);
  const years = useMemo(() => [...new Set(trips.map((t) => t.start.slice(0, 4)))].sort().reverse(), [trips]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sortTrips(trips).filter((t) => {
      if (year !== "all" && t.start.slice(0, 4) !== year) return false;
      if (driver && t.driver !== driver) return false;
      if (location && t.location !== location) return false;
      if (reason) {
        const k = reasonKind(t.reason);
        if (reason === "delivery" ? !(k === "delivery" || k === "both") : k !== reason) return false;
      }
      if (q) {
        const hay = `${t.driver} ${t.location} ${t.reason} ${notesLabel(t)} ${t.emp ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [trips, query, driver, location, reason, year]);

  const groups = new Map<string, OutOfTownTrip[]>();
  for (const t of filtered) {
    const key = t.start.slice(0, 7);
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const yearCount = year === "all" ? trips.length : trips.filter((t) => t.start.slice(0, 4) === year).length;

  return (
    <>
      <div className="oot-card oot-filters">
        <label className="oot-search">{Search ? <Search size={15} aria-hidden /> : null}<input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search driver, location, reason or notes" aria-label="Search trips" /></label>
        <label className="oot-sel"><span>Driver</span><select value={driver} onChange={(e) => setDriver(e.target.value)}><option value="">All drivers ({drivers.length})</option>{drivers.map((d) => <option key={d.driver} value={d.driver}>{d.driver}</option>)}</select></label>
        <label className="oot-sel"><span>Location</span><select value={location} onChange={(e) => setLocation(e.target.value)}><option value="">All locations ({locations.length})</option>{locations.map((l) => <option key={l} value={l}>{l}</option>)}</select></label>
        <label className="oot-sel"><span>Reason</span><select value={reason} onChange={(e) => setReason(e.target.value)}><option value="">All reasons</option><option value="working">Working</option><option value="delivery">Delivery</option><option value="both">Delivery + work</option><option value="none">No reason</option></select></label>
        <div className="oot-years"><span>Year</span><div className="oot-ob-seg"><button type="button" className={year === "all" ? "is-on" : ""} onClick={() => setYear("all")}>All</button>{years.map((y) => <button type="button" key={y} className={year === y ? "is-on" : ""} onClick={() => setYear(y)}>{y}</button>)}</div></div>
      </div>
      <div className="oot-summary">
        <span><b>{filtered.length}</b> trip{filtered.length === 1 ? "" : "s"}{filtered.length !== yearCount ? ` of ${yearCount}` : ""}{year === "all" ? "" : ` in ${year}`}</span>
        <span><b>{new Set(filtered.map((t) => t.driver)).size}</b> drivers</span>
        <span><b>{new Set(filtered.map((t) => t.location)).size}</b> locations</span>
        <span className="oot-legend"><span className="oot-tag oot-tag-working">Working</span><span className="oot-tag oot-tag-delivery">Delivery</span><span className="oot-tag oot-tag-both">Delivery + work</span></span>
      </div>
      <div className="oot-card oot-table-wrap">
        <table className="oot-table">
          <thead><tr><th>Driver</th><th>Location</th><th>Start</th><th>End</th><th className="oot-days">Days</th><th>Reason</th><th>Notes</th><th aria-label="Edit" /></tr></thead>
          <tbody>
            {[...groups.entries()].map(([m, ts]) => (
              <MonthGroup key={m} month={m} trips={ts} today={today} onEdit={onEdit} />
            ))}
            {filtered.length === 0 ? <tr><td colSpan={8} className="oot-empty">No trips match these filters.</td></tr> : null}
          </tbody>
        </table>
        <div className="oot-more oot-muted">Showing {filtered.length} trip{filtered.length === 1 ? "" : "s"}{year === "all" ? "" : ` in ${year}`}</div>
      </div>
    </>
  );
}

function MonthGroup({ month, trips, today, onEdit }: { month: string; trips: OutOfTownTrip[]; today: string; onEdit: (t: OutOfTownTrip) => void }) {
  const nd = trips.reduce((s, t) => s + dayCount(t.start, t.end), 0);
  return (
    <>
      <tr className="oot-month"><td colSpan={8}><b>{MONTH_NAMES[Number(month.slice(5)) - 1]} {month.slice(0, 4)}</b><span>{trips.length} trip{trips.length === 1 ? "" : "s"} · {nd} days · {new Set(trips.map((t) => t.driver)).size} drivers</span></td></tr>
      {trips.map((t) => {
        const st = tripStatus(t, today);
        const notes = notesLabel(t);
        const kind = reasonKind(t.reason);
        return (
          <tr key={t.id}>
            <td className="oot-driver"><Avatar name={t.driver} small /><b>{t.driver}</b>{t.emp ? <small className="oot-muted">#{t.emp}</small> : null}</td>
            <td className="oot-loc"><span className="oot-loc-inline"><MapPin size={13} aria-hidden />{t.location}</span></td>
            <td className="oot-date">{mwd(t.start)}</td>
            <td className="oot-date">{mwd(t.end)}{t.end.slice(0, 4) !== t.start.slice(0, 4) ? `, ${t.end.slice(0, 4)}` : ""} {st === "out" ? <span className="oot-st oot-st-out">Out now</span> : st === "upcoming" ? <span className="oot-st oot-st-up">Upcoming</span> : null}</td>
            <td className="oot-days">{dayCount(t.start, t.end)}</td>
            <td>{kind === "none" ? <span className="oot-tag oot-tag-none">—</span> : <span className={`oot-tag oot-tag-${kind}`}>{reasonLabel(t.reason)}</span>}</td>
            <td className="oot-notes">{notes || <span className="oot-muted">—</span>}</td>
            <td className="oot-edit-cell"><button type="button" className="oot-edit" aria-label={`Edit ${t.driver} trip ${md(t.start)}`} onClick={() => onEdit(t)}><Pencil size={13} aria-hidden /></button></td>
          </tr>
        );
      })}
    </>
  );
}

/* ---------------- Add / edit dialog ---------------- */

function TripDialog({ trip, trips, onClose }: { trip: OutOfTownTrip | null; trips: OutOfTownTrip[]; onClose: () => void }) {
  const { addTrip, updateTrip } = useOutOfTown();
  const drivers = useMemo(() => knownDrivers(trips), [trips]);
  const locations = useMemo(() => knownLocations(trips), [trips]);
  const [driver, setDriver] = useState(trip?.driver ?? "");
  const [location, setLocation] = useState(trip?.location ?? "");
  const [start, setStart] = useState(trip?.start ?? "");
  const [end, setEnd] = useState(trip?.end ?? "");
  const [reason, setReason] = useState(trip?.reason ?? "working");
  const [notes, setNotes] = useState(trip?.notes ?? "");
  const [error, setError] = useState("");

  function submit(event: FormEvent) {
    event.preventDefault();
    const name = driver.trim().replace(/\s+/g, " ");
    if (!name) return setError("Enter the driver.");
    if (!location.trim()) return setError("Enter the location.");
    if (!start) return setError("Pick a start date.");
    const endDate = end || start;
    if (endDate < start) return setError("End date is before the start date.");
    const known = drivers.find((d) => d.driver.toLowerCase() === name.toLowerCase());
    const input: TripInput = {
      emp: known ? known.emp : trip && trip.driver === name ? trip.emp : null,
      driver: known ? known.driver : name,
      location: normalizeLocation(location),
      start,
      end: endDate,
      reason: reason.trim(),
      notes: notes.trim(),
    };
    if (trip) updateTrip(trip.id, input);
    else addTrip(input);
    onClose();
  }

  return (
    <div className="oot-modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form className="oot-modal" onSubmit={submit} aria-label={trip ? "Edit trip" : "Add trip"}>
        <div className="oot-modal-h"><h2>{trip ? "Edit trip" : "Add trip"}</h2><button type="button" className="oot-edit" aria-label="Close" onClick={onClose}><X size={16} aria-hidden /></button></div>
        <label>Driver<input list="oot-drivers" value={driver} onChange={(e) => setDriver(e.target.value)} autoFocus /></label>
        <datalist id="oot-drivers">{drivers.map((d) => <option key={d.driver} value={d.driver} />)}</datalist>
        <label>Location<input list="oot-locations" value={location} onChange={(e) => setLocation(e.target.value)} /></label>
        <datalist id="oot-locations">{locations.map((l) => <option key={l} value={l} />)}</datalist>
        <div className="oot-modal-row">
          <label>Start<input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></label>
          <label>End<input type="date" value={end} min={start || undefined} onChange={(e) => setEnd(e.target.value)} /></label>
        </div>
        <label>Reason<input list="oot-reasons" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="working" /></label>
        <datalist id="oot-reasons"><option value="working" /><option value="delivering trailer" /><option value="delivering equipment" /></datalist>
        <label>Notes<input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" /></label>
        {error ? <p className="oot-error">{error}</p> : null}
        <div className="oot-modal-actions"><button type="button" className="oot-btn" onClick={onClose}>Cancel</button><button type="submit" className="oot-btn oot-btn-primary">{trip ? "Save changes" : "Add trip"}</button></div>
      </form>
    </div>
  );
}

/* ---------------- Page ---------------- */

export function OutOfTownScreen() {
  const today = chicagoToday();
  const { trips, cycleDayPay } = useOutOfTown();
  const [view, setView] = useState<View>("now");
  const [dialog, setDialog] = useState<{ trip: OutOfTownTrip | null } | null>(null);
  const sorted = useMemo(() => sortTrips(trips), [trips]);
  const onEdit = (trip: OutOfTownTrip) => setDialog({ trip });
  const onCycle: CycleDay = (trip, day) => cycleDayPay(trip.id, day);

  const title = view === "now" ? "Who's out of town" : view === "timeline" ? "Trip timeline" : "Trip history";
  const sub = view === "now" ? longDay(today) : view === "timeline" ? "Six weeks around today, one row per driver" : "Every out-of-town trip, newest first";

  return (
    <section className="screen oot-screen">
      <div className="oot-page-head">
        <div>
          <p className="eyebrow">Out Of Town</p>
          <h1 className="page-title">{title}</h1>
          <p className="oot-page-sub">{sub}</p>
        </div>
        <div className="oot-page-head-right">
          {view === "now" ? <button type="button" className="oot-btn" onClick={() => setView("history")}><Search size={15} aria-hidden /> Find a trip</button> : null}
          <button type="button" className="oot-btn oot-btn-primary" onClick={() => setDialog({ trip: null })}><Plus size={15} aria-hidden /> Add trip</button>
        </div>
      </div>
      <div className="oot-view-tabs" role="tablist" aria-label="Out Of Town views">
        {VIEWS.map((v) => (
          <button key={v.id} type="button" role="tab" aria-selected={view === v.id} className={view === v.id ? "is-on" : ""} onClick={() => setView(v.id)}>{v.label}</button>
        ))}
      </div>
      {view === "now" ? <NowView trips={sorted} today={today} onEdit={onEdit} onCycle={onCycle} /> : null}
      {view === "timeline" ? <TimelineView trips={sorted} today={today} onEdit={onEdit} onCycle={onCycle} /> : null}
      {view === "history" ? <HistoryView trips={sorted} today={today} onEdit={onEdit} /> : null}
      {dialog ? <TripDialog trip={dialog.trip} trips={sorted} onClose={() => setDialog(null)} /> : null}
      
    </section>
  );
}

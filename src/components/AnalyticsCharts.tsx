import { useState } from "react";
import { type YearMonthSeries } from "../lib/analytics";
import { formatPercentChange, formatSignedCount } from "../lib/analytics";
import type { RankRow } from "../lib/totals";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** Readable on the light slate cards (the older dark-theme PIE_COLORS wash out here). */
const PIE_COLORS = [
  "#c9272b",
  "#2f6fb0",
  "#2e9a6a",
  "#d08a1c",
  "#1f93a8",
  "#8a55a6",
  "#e0702b",
  "#5d7389",
  "#b0527a",
  "#6b8f2a",
  "#3f5f8f",
];
/** Extra colors for stations past the 11th, so a cycled palette stays distinct. */
const PIE_COLORS_MORE = ["#8c6a4f", "#4aa3df", "#b8a12e", "#d0607a", "#3b8c7a"];
const PIE_PALETTE = [...PIE_COLORS, ...PIE_COLORS_MORE];

/** Slices thinner than this carry no in-slice % (the legend still shows it). */
const MIN_LABEL_SWEEP = 18;
/** Smaller slices get an outside % label with a leader line, unless under this share. */
const MIN_OUTSIDE_SHARE = 0.01;

/** Wider than tall: room on the left for outside labels that name the station. */
const VB_W = 340;
const VB_H = 250;
/** Pie center sits right of the SVG middle, leaving a wider left column for named labels. */
const CX = 222;
const CY = VB_H / 2;
const R_OUT = 92;
/** % labels sit at about 62% of the radius, well inside each slice. */
const LABEL_R = R_OUT * 0.62;
/** Distance from the pie center to the outside labels' inner edge. */
const OUT_LABEL_GAP = 22;
const OUT_LABEL_LINE = 14;
/** Pull a hovered slice out from the center by this many units. */
const HOVER_PULL = 5;

function polar(r: number, angleDeg: number): [number, number] {
  const a = ((angleDeg - 90) * Math.PI) / 180;
  return [CX + r * Math.cos(a), CY + r * Math.sin(a)];
}

function piePath(start: number, end: number): string {
  const sweep = end - start;
  if (sweep >= 359.99) {
    const [ox, oy] = polar(R_OUT, 0);
    const [ox2, oy2] = polar(R_OUT, 180);
    return `M ${ox} ${oy} A ${R_OUT} ${R_OUT} 0 1 1 ${ox2} ${oy2} A ${R_OUT} ${R_OUT} 0 1 1 ${ox} ${oy} Z`;
  }
  const [ox1, oy1] = polar(R_OUT, start);
  const [ox2, oy2] = polar(R_OUT, end);
  const large = sweep > 180 ? 1 : 0;
  return `M ${CX} ${CY} L ${ox1} ${oy1} A ${R_OUT} ${R_OUT} 0 ${large} 1 ${ox2} ${oy2} Z`;
}

/** White label text on dark slices, dark text on light slices. */
function labelInk(hex: string): "light" | "dark" {
  const n = parseInt(hex.replace("#", ""), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.4 ? "dark" : "light";
}

type StationSlice = {
  key: string;
  label: string;
  count: number;
  share: number;
  color: string;
};

/** Every station gets its own slice, largest first; colors cycle through the palette. */
function stationSlices(rows: RankRow[]): StationSlice[] {
  const live = rows.filter((row) => row.count > 0);
  const total = live.reduce((sum, row) => sum + row.count, 0);
  const n = live.length;
  return live.map((row, i) => {
    let color = PIE_PALETTE[i % PIE_PALETTE.length];
    // The last slice touches the first one; keep those two different.
    if (i === n - 1 && n > 1 && n % PIE_PALETTE.length === 1) {
      color = PIE_PALETTE[1 % PIE_PALETTE.length];
    }
    return { key: row.key, label: row.label, count: row.count, share: row.count / total, color };
  });
}

/** Whole-number % except under 1%, which shows one decimal (0.4%) so the tail isn't "0%". */
export function formatSharePct(share: number): string {
  const pct = share * 100;
  if (pct > 0 && pct < 1) {
    const one = Math.round(pct * 10) / 10;
    return one === 0 ? "<0.1%" : `${one.toFixed(1)}%`;
  }
  return `${Math.round(pct)}%`;
}

type OutsideLabel = {
  key: string;
  name: string;
  pct: string;
  side: 1 | -1;
  /** Slice edge point and the elbow just outside the pie. */
  ax: number;
  ay: number;
  ex: number;
  ey: number;
  y: number;
};

/** Spread outside labels on each side vertically so they don't overlap, keeping them inside the SVG. */
function spreadLabels(labels: OutsideLabel[]): OutsideLabel[] {
  for (const side of [1, -1] as const) {
    const group = labels.filter((l) => l.side === side).sort((a, b) => a.ey - b.ey);
    const top = OUT_LABEL_LINE / 2 + 2;
    const bottom = VB_H - OUT_LABEL_LINE / 2 - 2;
    for (let i = 0; i < group.length; i++) {
      const min = i === 0 ? top : group[i - 1].y + OUT_LABEL_LINE;
      group[i].y = Math.max(group[i].ey, min);
    }
    for (let i = group.length - 1; i >= 0; i--) {
      const max = i === group.length - 1 ? bottom : group[i + 1].y - OUT_LABEL_LINE;
      if (group[i].y > max) group[i].y = max;
    }
    for (let i = 0; i < group.length; i++) {
      const min = i === 0 ? top : group[i - 1].y + OUT_LABEL_LINE;
      if (group[i].y < min) group[i].y = min;
    }
  }
  return labels;
}

export function PickupShareCard({ rows, year }: { rows: RankRow[]; year: string }) {
  const slices = stationSlices(rows);
  const total = slices.reduce((sum, slice) => sum + slice.count, 0);
  const [active, setActive] = useState<string | null>(null);

  const drawn = slices.map((slice, i) => {
    const before = slices.slice(0, i).reduce((sum, s) => sum + s.count, 0);
    const start = (before / total) * 360;
    const sweep = slice.share * 360;
    const mid = start + sweep / 2;
    const [lx, ly] = polar(LABEL_R, mid);
    return { slice, start, end: start + sweep, sweep, mid, lx, ly };
  });

  const outside = spreadLabels(
    drawn
      .filter(({ sweep, slice }) => sweep < MIN_LABEL_SWEEP && slice.share >= MIN_OUTSIDE_SHARE)
      .map(({ slice, mid }) => {
        const [ax, ay] = polar(R_OUT, mid);
        const [ex, ey] = polar(R_OUT + 9, mid);
        const side: 1 | -1 = ex >= CX ? 1 : -1;
        return {
          key: slice.key,
          name: slice.label,
          pct: formatSharePct(slice.share),
          side,
          ax,
          ay,
          ex,
          ey,
          y: ey,
        };
      }),
  );

  /** Scroll the legend so the hovered slice's row is visible, without moving the page. */
  const revealLegendRow = (key: string) => {
    const row = document.querySelector<HTMLElement>(`.an-pie-legend li[data-key="${CSS.escape(key)}"]`);
    const list = row?.parentElement;
    if (!row || !list) return;
    const top = row.offsetTop - list.offsetTop;
    const bottom = top + row.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  };

  const hoverSlice = (key: string) => {
    setActive(key);
    revealLegendRow(key);
  };

  return (
    <article className="an-rank an-chart">
      <h2>Transfer station share · {year} YTD</h2>
      {slices.length === 0 ? (
        <p className="an-day-meta">No loads yet this year.</p>
      ) : (
        <div className="an-pie">
          <svg
            className={active ? "an-pie-svg an-pie-hovering" : "an-pie-svg"}
            viewBox={`0 0 ${VB_W} ${VB_H}`}
            role="img"
            aria-label={`Share of ${year} year-to-date loads by transfer station`}
            onMouseLeave={() => setActive(null)}
          >
            {drawn.map(({ slice, start, end, mid }) => {
              const on = active === slice.key;
              const pull = on ? polar(HOVER_PULL, mid) : null;
              return (
                <path
                  key={slice.key}
                  d={piePath(start, end)}
                  fill={slice.color}
                  stroke="var(--surface)"
                  strokeWidth="1"
                  strokeLinejoin="round"
                  className={on ? "an-pie-slice an-pie-slice-on" : "an-pie-slice"}
                  transform={pull ? `translate(${pull[0] - CX} ${pull[1] - CY})` : undefined}
                  onMouseEnter={() => hoverSlice(slice.key)}
                >
                  <title>
                    {`${slice.label} · ${formatSharePct(slice.share)} · ${slice.count.toLocaleString("en-US")} loads`}
                  </title>
                </path>
              );
            })}
            {outside.map((l) => {
              const edge = CX + l.side * (R_OUT + OUT_LABEL_GAP);
              const on = active === l.key;
              return (
                <g
                  key={`out-${l.key}`}
                  className={
                    active && !on ? "an-pie-out an-pie-out-dim" : on ? "an-pie-out an-pie-out-on" : "an-pie-out"
                  }
                  onMouseEnter={() => hoverSlice(l.key)}
                >
                  <polyline
                    points={`${l.ax},${l.ay} ${l.ex},${l.ey} ${edge - l.side * 4},${l.y}`}
                    className="an-pie-leader"
                  />
                  <text
                    x={edge}
                    y={l.y}
                    textAnchor={l.side === 1 ? "start" : "end"}
                    dominantBaseline="central"
                    className="an-pie-outlabel"
                  >
                    <tspan>{l.name}</tspan>
                    <tspan className="an-pie-outpct" dx="4">
                      {l.pct}
                    </tspan>
                  </text>
                </g>
              );
            })}
            {drawn.map(({ slice, sweep, lx, ly }) =>
              sweep >= MIN_LABEL_SWEEP ? (
                <text
                  key={`pct-${slice.key}`}
                  x={lx}
                  y={ly}
                  textAnchor="middle"
                  dominantBaseline="central"
                  className={`an-pie-pctlabel an-pie-pctlabel-${labelInk(slice.color)}`}
                  aria-hidden
                >
                  {formatSharePct(slice.share)}
                </text>
              ) : null,
            )}
          </svg>
          <ul
            className="an-pie-legend an-rank-scroll"
            tabIndex={0}
            aria-label="All transfer stations"
            onMouseLeave={() => setActive(null)}
          >
            {slices.map((slice) => (
              <li
                key={slice.key}
                data-key={slice.key}
                className={active === slice.key ? "an-pie-legend-on" : undefined}
                onMouseEnter={() => setActive(slice.key)}
              >
                <span className="an-pie-swatch" style={{ background: slice.color }} aria-hidden />
                <span className="an-pie-name">{slice.label}</span>
                <b className="an-pie-pct">{formatSharePct(slice.share)}</b>
                <span className="an-pie-n">{slice.count.toLocaleString("en-US")}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </article>
  );
}

const W = 640;
const H = 236;
const PAD_L = 46;
const PAD_R = 14;
const PAD_T = 14;
const PAD_B = 26;

function niceStep(max: number): number {
  for (const step of [100, 250, 500, 1000, 2000, 2500, 5000, 10000]) {
    if (max / step <= 5) return step;
  }
  return 10000;
}

function monthEndDay(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Break a 12-point series into runs of consecutive non-null points. */
function segments(values: (number | null)[]): { month: number; value: number }[][] {
  const runs: { month: number; value: number }[][] = [];
  let run: { month: number; value: number }[] = [];
  values.forEach((value, i) => {
    if (value === null) {
      if (run.length) runs.push(run);
      run = [];
    } else {
      run.push({ month: i + 1, value });
    }
  });
  if (run.length) runs.push(run);
  return runs;
}

export function YearMonthsCard({ series, today }: { series: YearMonthSeries; today: string }) {
  const { year, priorYear, months, ytd, priorYtd, hasPrior, firstMonth, firstPriorMonth } = series;
  const curMonth = Number(today.slice(5, 7));
  const todayDay = Number(today.slice(8, 10));
  const partial = todayDay < monthEndDay(year, curMonth);

  const peak = months.reduce((max, m) => Math.max(max, m.current ?? 0, m.prior ?? 0), 0);
  const step = niceStep(peak || 1);
  const yMax = Math.max(step, Math.ceil(peak / step) * step);
  const innerW = W - PAD_L - PAD_R;
  const innerH = H - PAD_T - PAD_B;
  const x = (month: number) => PAD_L + ((month - 0.5) / 12) * innerW;
  const y = (n: number) => PAD_T + innerH - (n / yMax) * innerH;
  const colW = innerW / 12;

  const ticks: number[] = [];
  for (let v = 0; v <= yMax; v += step) ticks.push(v);

  const path = (run: { month: number; value: number }[]) =>
    run.map((p, i) => `${i === 0 ? "M" : "L"} ${x(p.month)} ${y(p.value)}`).join(" ");
  const curRuns = segments(months.map((m) => m.current));
  const priorRuns = segments(months.map((m) => m.prior));

  const pct = hasPrior && priorYtd > 0 ? formatPercentChange(ytd, priorYtd) : null;
  const dataNote =
    firstMonth !== null && firstMonth > 1
      ? `Logged loads start ${MONTHS_LONG[firstMonth - 1]} ${year}`
      : null;
  const priorNote = !hasPrior
    ? `No ${priorYear} loads logged`
    : firstPriorMonth !== null && firstPriorMonth > 1
      ? `${priorYear} loads start ${MONTHS_LONG[firstPriorMonth - 1]}`
      : null;

  return (
    <article className="an-rank an-chart">
      <h2>
        Loads by month · {year} vs {priorYear}
      </h2>
      <div className="an-line-key">
        <span className="an-key-cur">
          <i aria-hidden /> {year} YTD · {ytd.toLocaleString("en-US")} loads
        </span>
        <span className="an-key-prior">
          <i aria-hidden /> {priorYear}
          {priorYtd > 0 ? ` YTD · ${priorYtd.toLocaleString("en-US")}` : ""}
        </span>
        {pct ? (
          <span className="an-key-delta">
            {pct} ({formatSignedCount(ytd - priorYtd)}) vs {priorYear} YTD
          </span>
        ) : null}
      </div>
      <svg
        className="an-month-svg"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`Loads per month in ${year} compared with ${priorYear}`}
      >
        {ticks.map((v) => (
          <g key={`t-${v}`}>
            <line x1={PAD_L} x2={W - PAD_R} y1={y(v)} y2={y(v)} className="an-month-grid" />
            <text x={PAD_L - 6} y={y(v)} textAnchor="end" dominantBaseline="middle" className="an-month-axis">
              {v.toLocaleString("en-US")}
            </text>
          </g>
        ))}
        {MONTHS.map((label, i) => (
          <text
            key={label}
            x={x(i + 1)}
            y={H - 8}
            textAnchor="middle"
            className={i + 1 === curMonth && partial ? "an-month-axis an-month-axis-partial" : "an-month-axis"}
          >
            {i + 1 === curMonth && partial ? `${label}*` : label}
          </text>
        ))}
        {priorRuns.map((run, i) => (
          <path key={`pr-${i}`} d={path(run)} className="an-month-prior" />
        ))}
        {priorRuns.flat().map((p) => (
          <circle key={`pd-${p.month}`} cx={x(p.month)} cy={y(p.value)} r="2.4" className="an-month-priordot" />
        ))}
        {curRuns.map((run, i) => (
          <path key={`cr-${i}`} d={path(run)} className="an-month-cur" />
        ))}
        {months.map((m) =>
          m.current === null ? null : (
            <g key={`cd-${m.month}`}>
              <circle
                cx={x(m.month)}
                cy={y(m.current)}
                r="3.6"
                className={m.partial && partial ? "an-month-dot an-month-dot-partial" : "an-month-dot"}
              />
              <text
                x={x(m.month)}
                y={y(m.current) - 8}
                textAnchor="middle"
                className="an-month-endlabel"
              >
                {m.current.toLocaleString("en-US")}
                {m.partial && partial ? "*" : ""}
              </text>
            </g>
          ),
        )}
        {months.map((m) => (
          <rect
            key={`hit-${m.month}`}
            x={PAD_L + (m.month - 1) * colW}
            y={PAD_T}
            width={colW}
            height={innerH}
            fill="transparent"
          >
            <title>
              {`${MONTHS_LONG[m.month - 1]} ${year}: ${
                m.current === null
                  ? m.month > curMonth
                    ? "—"
                    : "no logged loads"
                  : `${m.current.toLocaleString("en-US")} loads${m.partial && partial ? " (to date)" : ""}`
              } · ${MONTHS_LONG[m.month - 1]} ${priorYear}: ${
                m.prior === null ? "no logged loads" : `${m.prior.toLocaleString("en-US")} loads`
              }`}
            </title>
          </rect>
        ))}
      </svg>
      {partial || dataNote || priorNote ? (
        <p className="an-chart-note">
          {[
            partial ? `* ${MONTHS_LONG[curMonth - 1]} to date` : null,
            dataNote,
            priorNote,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : null}
    </article>
  );
}

import { pickupPieSlices, type PieSlice, type YearMonthSeries } from "../lib/analytics";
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
const OTHER_COLOR = "#a3b2bf";

/** Stations kept as their own slice before the rest fold into Other. */
const YTD_TOP_STATIONS = 8;
/** Slices thinner than this carry no in-slice % (the legend still shows it). */
const MIN_LABEL_SWEEP = 18;

const CX = 100;
const CY = 100;
const R_OUT = 92;
const R_IN = 58;

function polar(r: number, angleDeg: number): [number, number] {
  const a = ((angleDeg - 90) * Math.PI) / 180;
  return [CX + r * Math.cos(a), CY + r * Math.sin(a)];
}

function donutPath(start: number, end: number): string {
  const sweep = end - start;
  if (sweep >= 359.99) {
    const [ox, oy] = polar(R_OUT, 0);
    const [ox2, oy2] = polar(R_OUT, 180);
    const [ix, iy] = polar(R_IN, 0);
    const [ix2, iy2] = polar(R_IN, 180);
    return [
      `M ${ox} ${oy} A ${R_OUT} ${R_OUT} 0 1 1 ${ox2} ${oy2} A ${R_OUT} ${R_OUT} 0 1 1 ${ox} ${oy}`,
      `L ${ix} ${iy} A ${R_IN} ${R_IN} 0 1 0 ${ix2} ${iy2} A ${R_IN} ${R_IN} 0 1 0 ${ix} ${iy} Z`,
    ].join(" ");
  }
  const [ox1, oy1] = polar(R_OUT, start);
  const [ox2, oy2] = polar(R_OUT, end);
  const [ix1, iy1] = polar(R_IN, start);
  const [ix2, iy2] = polar(R_IN, end);
  const large = sweep > 180 ? 1 : 0;
  return `M ${ox1} ${oy1} A ${R_OUT} ${R_OUT} 0 ${large} 1 ${ox2} ${oy2} L ${ix2} ${iy2} A ${R_IN} ${R_IN} 0 ${large} 0 ${ix1} ${iy1} Z`;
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

export function PickupShareCard({ rows, year }: { rows: RankRow[]; year: string }) {
  const slices: PieSlice[] = pickupPieSlices(rows, {
    maxNamed: YTD_TOP_STATIONS,
    colors: PIE_COLORS,
    otherColor: OTHER_COLOR,
  });
  const total = slices.reduce((sum, slice) => sum + slice.count, 0);

  const drawn = slices.map((slice, i) => {
    const before = slices.slice(0, i).reduce((sum, s) => sum + s.count, 0);
    const start = (before / total) * 360;
    const sweep = (slice.count / total) * 360;
    const [lx, ly] = polar((R_OUT + R_IN) / 2, start + sweep / 2);
    return { slice, start, end: start + sweep, sweep, lx, ly };
  });

  return (
    <article className="an-rank an-chart">
      <h2>Transfer station share · {year} YTD</h2>
      {slices.length === 0 ? (
        <p className="an-day-meta">No loads yet this year.</p>
      ) : (
        <div className="an-pie">
          <svg
            className="an-pie-svg"
            viewBox="0 0 200 200"
            role="img"
            aria-label={`Share of ${year} year-to-date loads by transfer station`}
          >
            {drawn.map(({ slice, start, end }) => (
              <path
                key={slice.key}
                d={donutPath(start, end)}
                fill={slice.color}
                stroke="var(--surface)"
                strokeWidth="2"
                strokeLinejoin="round"
              >
                <title>
                  {slice.label}: {slice.count.toLocaleString("en-US")} loads ({slice.pct}%)
                </title>
              </path>
            ))}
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
                  {slice.pct}%
                </text>
              ) : null,
            )}
            <text x={CX} y={CY - 4} textAnchor="middle" className="an-pie-total">
              {total.toLocaleString("en-US")}
            </text>
            <text x={CX} y={CY + 16} textAnchor="middle" className="an-pie-sub">
              loads
            </text>
          </svg>
          <ul className="an-pie-legend">
            {slices.map((slice) => (
              <li key={slice.key}>
                <span className="an-pie-swatch" style={{ background: slice.color }} aria-hidden />
                <span className="an-pie-name">{slice.label}</span>
                <b className="an-pie-pct">{slice.pct}%</b>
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

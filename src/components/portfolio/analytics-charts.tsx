"use client";

/** The two line charts. Loaded on demand, so only this page downloads Recharts. */
import { useEffect, useState, type KeyboardEvent } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, Tooltip, XAxis, YAxis } from "recharts";
import type { PerformancePoint } from "../../lib/api/portfolio";
import { day, money, profit } from "../../lib/portfolio/format";
import { useAuth } from "../auth/auth-provider";
import { ChartTable } from "./analytics-table";

type Key = "value" | "total_cost" | "priced_cost" | "total_profit" | "realized_profit";
type Series = {
  key: Key; label: string; color: string; dash?: string;
  /** Carried-forward prices move this series, so its estimated stretches are dashed. */
  priced?: boolean; format: (value: string | null) => string;
};

const ESTIMATED = "7 5";
// All at least 4.5:1 on white. Each has its own pattern, none of them ESTIMATED.
const VALUE: Series = { key: "value", label: "Value", color: "#047857", priced: true, format: money };
const COST: Series = { key: "total_cost", label: "Cost", color: "#334155", dash: "12 4 2 4", format: money };
const PRICED_COST: Series = { key: "priced_cost", label: "Cost of priced holdings", color: "#92400e", dash: "2 3", format: money };
const TOTAL: Series = { key: "total_profit", label: "Total profit", color: "#047857", priced: true, format: profit };
const REALIZED: Series = { key: "realized_profit", label: "Realized profit", color: "#6d28d9", dash: "12 4 2 4", format: profit };

const compact = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", notation: "compact", minimumFractionDigits: 0, maximumFractionDigits: 2,
});
const monthDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const monthYear = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

type Spot = { x: number | null; y: number | null; payload: { point: PerformancePoint } };

/** One line as two paths: measured stretches in the series' pattern, estimated ones dashed. */
function Stretches({ points, series }: { points?: readonly Spot[]; series: Series }) {
  const paths = ["", ""];
  let previous: Spot | null = null;
  let last = -1;
  for (const spot of points ?? []) {
    if (spot.x === null || spot.y === null) { previous = null; last = -1; continue; }
    if (previous) {
      const kind = series.priced && (spot.payload.point.estimated || previous.payload.point.estimated) ? 1 : 0;
      paths[kind] += `${kind === last ? "" : `M${previous.x},${previous.y}`}L${spot.x},${spot.y}`;
      last = kind;
    }
    previous = spot;
  }
  return (
    <g fill="none" stroke={series.color} strokeWidth={2}>
      {paths[0] && <path data-series={series.key} data-stretch="measured" d={paths[0]} strokeDasharray={series.dash} />}
      {paths[1] && <path data-series={series.key} data-stretch="estimated" d={paths[1]} strokeDasharray={ESTIMATED} />}
    </g>
  );
}

function Sample({ color, dash }: { color: string; dash?: string }) {
  return (
    <svg aria-hidden="true" width="36" height="8" className="shrink-0">
      <line x1="0" x2="36" y1="4" y2="4" stroke={color} strokeWidth="2" strokeDasharray={dash} />
    </svg>
  );
}

function Details({ point, series }: { point: PerformancePoint; series: Series[] }) {
  return (
    <div className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs leading-5 text-slate-900 shadow">
      <p className="font-semibold">{day(point.date)}</p>
      {series.map(item => <p key={item.key}>{item.label}: {textOf(point, item)}</p>)}
      {point.estimated && <p>Estimated from an earlier price</p>}
      {point.unpriced_count > 0 && <p>{point.unpriced_count} without a price</p>}
    </div>
  );
}

/** Round steps from below the lowest mark to above the highest, always including zero. */
function ticks(low: number, high: number): number[] {
  const rough = (high - low || 1) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].find(multiple => multiple * power >= rough)! * power;
  const first = Math.floor(low / step), last = Math.max(Math.ceil(high / step), first + 1);
  return Array.from({ length: last - first + 1 }, (_, index) => (first + index) * step);
}

/** With nothing priced there is no "cost of priced holdings" to draw. */
const nonePriced = (point: PerformancePoint, key: Key) => key === "priced_cost" && point.value === null && point.unpriced_count > 0;
const amountOf = (point: PerformancePoint, key: Key) => nonePriced(point, key) ? null : point[key];
const textOf = (point: PerformancePoint, series: Series) =>
  nonePriced(point, series.key) ? "None priced" : series.format(point[series.key]);

function Chart({ title, points, series }: { title: string; points: PerformancePoint[]; series: Series[] }) {
  // Numbers only place the marks; every amount shown as text is the server's.
  const rows = points.map(point => ({
    date: point.date, point,
    ...Object.fromEntries(series.map(({ key }) => [key, amountOf(point, key) === null ? null : Number(point[key])])),
  }) as { date: string; point: PerformancePoint } & Partial<Record<Key, number | null>>);
  let low = 0, high = 0;
  for (const row of rows) {
    for (const { key } of series) {
      const value = row[key];
      if (typeof value === "number") { low = Math.min(low, value); high = Math.max(high, value); }
    }
  }
  // A tooltip open when a session check starts stays closed until it is asked for again.
  const verified = useAuth().status === "authenticated";
  const [dismissed, setDismissed] = useState(false);
  if (!verified && !dismissed) setDismissed(true);
  const wake = () => setDismissed(false);
  const wakeByKey = (event: KeyboardEvent) => { if (["ArrowLeft", "ArrowRight", "Enter"].includes(event.key)) wake(); };
  const marks = ticks(low, high);
  const long = Date.parse(points[points.length - 1].date) - Date.parse(points[0].date) > 320 * 86_400_000;
  const tick = (value: string) => (long ? monthYear : monthDay).format(Date.parse(value));
  const estimated = series.some(item => item.priced) && points.some(point => point.estimated);
  return (
    <figure className="mt-6 min-w-0">
      <figcaption>
        <h3 className="font-semibold">{title}</h3>
        <ul aria-label={`${title} key`} className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-700">
          {series.map(item => <li key={item.key} className="flex items-center gap-2"><Sample color={item.color} dash={item.dash} />{item.label}</li>)}
          {estimated && <li className="flex items-center gap-2"><Sample color="#047857" dash={ESTIMATED} />Estimated (dashed)</li>}
        </ul>
      </figcaption>
      <div onPointerDown={wake} onPointerMove={wake} onKeyDown={wakeByKey} className="mt-3 [&_.recharts-surface:focus-visible]:outline-2 [&_.recharts-surface:focus-visible]:outline-emerald-700">
        <LineChart responsive data={rows} title={`${title}. Use the left and right arrow keys to read each day.`}
          style={{ width: "100%", height: 260 }} margin={{ top: 8, right: 32, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="#e2e8f0" vertical={false} />
          <XAxis dataKey="date" tickFormatter={tick} minTickGap={24} interval="preserveStartEnd" tick={{ fill: "#475569", fontSize: 12 }} stroke="#64748b" />
          <YAxis width="auto" domain={[marks[0], marks[marks.length - 1]]} ticks={marks} interval={0} tickFormatter={value => compact.format(value)} tick={{ fill: "#475569", fontSize: 12 }} stroke="#64748b" />
          {low < 0 && <ReferenceLine y={0} stroke="#475569" />}
          <Tooltip active={dismissed ? false : undefined} isAnimationActive={false} content={({ active, label }) => {
            const point = active ? points.find(item => item.date === label) : undefined;
            return <div role="status">{point && <Details point={point} series={series} />}</div>;
          }} />
          {series.map(item => (
            <Line key={item.key} dataKey={item.key} name={item.label} stroke={item.color} isAnimationActive={false}
              shape={(props: object) => <Stretches {...props} series={item} />}
              activeDot={{ r: 5, fill: item.color, stroke: "#fff" }}
              dot={({ cx, cy, index }: { cx?: number; cy?: number; index?: number }) => {
                const at = index ?? 0;
                // A day with no neighbours has no line, so it is marked with a dot.
                const alone = rows[at]?.[item.key] != null && rows[at - 1]?.[item.key] == null && rows[at + 1]?.[item.key] == null;
                if (!alone || cx == null || cy == null) return <g key={at} />;
                const hollow = item.priced && rows[at].point.estimated;
                // Cost is drawn after value, so an equal value stays visible as the larger dot.
                return <circle key={at} data-dot={item.key} cx={cx} cy={cy} r={item.priced ? 6 : 3.5} fill={hollow ? "#fff" : item.color} stroke={item.color} strokeWidth={2} />;
              }} />
          ))}
        </LineChart>
      </div>
      <ChartTable caption={title} columns={["Date", ...series.map(item => item.label), "Estimated", "Without a price"]}
        rows={points.map(point => ({ key: point.date, cells: [
          day(point.date), ...series.map(item => textOf(point, item)),
          point.estimated ? "Yes" : "No", point.unpriced_count,
        ] }))} />
    </figure>
  );
}

export default function PerformanceCharts({ points }: { points: PerformancePoint[] }) {
  const unpriced = points.some(point => point.unpriced_count > 0);
  // The span Recharts leaves on the page still holds the last amount it measured.
  useEffect(() => () => {
    const span = document.getElementById("recharts_measurement_span");
    if (span) span.textContent = "";
  }, []);
  return (
    <>
      <Chart title="Value against cost" points={points} series={unpriced ? [VALUE, COST, PRICED_COST] : [VALUE, COST]} />
      <Chart title="Profit" points={points} series={[TOTAL, REALIZED]} />
    </>
  );
}

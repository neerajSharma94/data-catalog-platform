"use client";

import { Table2, LineChart as LineIcon } from "lucide-react";
import { useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipContentProps,
} from "recharts";
import type { NameType, ValueType } from "recharts/types/component/DefaultTooltipContent";

import { axisTick, cn, formatDate, formatNumber } from "@/lib/format";

/** Categorical slots in fixed order. Colour follows the entity's position in the
 * configured list, never its rank, so filtering never repaints survivors. */
export const SERIES_COLORS = Array.from({ length: 8 }, (_, i) => `var(--series-${i + 1})`);

export interface Series {
  id: string;
  label: string;
  points: { date: string; value: number }[];
}

export interface ChartProps {
  series: Series[];
  kind?: "line" | "area" | "bar";
  unit?: string;
  height?: number;
  reference?: { value: number; label: string };
  formatValue?: (v: number) => string;
  /** Show the built-in chart/table toggle. */
  allowTable?: boolean;
  className?: string;
}

type Row = { date: string } & Record<string, number | string | null>;

function toRows(series: Series[]): Row[] {
  const byDate = new Map<string, Row>();
  series.forEach((s) =>
    s.points.forEach((p) => {
      const row = byDate.get(p.date) ?? ({ date: p.date } as Row);
      row[s.id] = p.value;
      byDate.set(p.date, row);
    }),
  );
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function ChartTooltip({
  active,
  payload,
  label,
  series,
  fmt,
  unit,
}: Pick<TooltipContentProps<ValueType, NameType>, "active" | "payload" | "label"> & {
  series: Series[];
  fmt: (v: number) => string;
  unit?: string;
}) {
  if (!active || !payload?.length) return null;
  const color = (id: string) => SERIES_COLORS[series.findIndex((s) => s.id === id) % 8];
  return (
    <div className="min-w-44 rounded-lg border border-border bg-surface px-3 py-2 text-xs shadow-lg">
      <p className="mb-1.5 text-muted">{formatDate(String(label))}</p>
      <ul className="space-y-1">
        {series.map((s) => {
          const entry = payload.find((p) => p.dataKey === s.id);
          if (!entry || entry.value === undefined || entry.value === null) return null;
          return (
            <li key={s.id} className="flex items-center gap-2">
              <span className="h-0.5 w-3 rounded-full" style={{ background: color(s.id) }} aria-hidden />
              <span className="font-semibold tabular-nums text-fg">
                {fmt(Number(entry.value))}
                {unit ? ` ${unit}` : ""}
              </span>
              <span className="truncate text-muted">{s.label}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function Legend({ series }: { series: Series[] }) {
  if (series.length < 2) return null;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted" aria-label="Legend">
      {series.map((s, i) => (
        <li key={s.id} className="flex items-center gap-1.5">
          <span className="h-0.5 w-3.5 rounded-full" style={{ background: SERIES_COLORS[i % 8] }} aria-hidden />
          {s.label}
        </li>
      ))}
    </ul>
  );
}

export function ChartTable({ series, fmt, unit }: { series: Series[]; fmt: (v: number) => string; unit?: string }) {
  const rows = toRows(series).reverse();
  return (
    <div className="h-full overflow-auto">
      <table className="w-full text-xs">
        <thead className="sticky top-0 bg-surface">
          <tr className="border-b border-border text-left text-muted">
            <th className="py-1.5 pr-3 font-medium">Date</th>
            {series.map((s) => (
              <th key={s.id} className="py-1.5 pr-3 text-right font-medium">
                {s.label}
                {unit ? ` (${unit})` : ""}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {rows.map((r) => (
            <tr key={r.date} className="border-b border-border/60">
              <td className="py-1 pr-3 text-muted">{r.date}</td>
              {series.map((s) => (
                <td key={s.id} className="py-1 pr-3 text-right">
                  {r[s.id] === undefined || r[s.id] === null ? "—" : fmt(Number(r[s.id]))}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function MetricChart({
  series,
  kind = "line",
  unit,
  height = 220,
  reference,
  formatValue,
  allowTable = true,
  className,
}: ChartProps) {
  const [view, setView] = useState<"chart" | "table">("chart");
  const rows = useMemo(() => toRows(series), [series]);
  const max = useMemo(
    () => Math.max(reference?.value ?? 0, ...series.flatMap((s) => s.points.map((p) => p.value)), 0),
    [series, reference],
  );
  const tick = axisTick(max);
  const fmt = formatValue ?? ((v: number) => formatNumber(Math.round(v * 100) / 100));

  const axes = (
    <>
      <CartesianGrid vertical={false} stroke="var(--grid)" strokeWidth={1} />
      <XAxis
        dataKey="date"
        tickFormatter={(d: string) => formatDate(d)}
        tick={{ fontSize: 11, fill: "var(--muted)" }}
        tickLine={false}
        axisLine={{ stroke: "var(--axis)" }}
        minTickGap={28}
      />
      <YAxis
        tickFormatter={unit === "%" ? (v: number) => `${tick(v)}%` : tick}
        tick={{ fontSize: 11, fill: "var(--muted)" }}
        tickLine={false}
        axisLine={false}
        width={48}
        domain={[0, "auto"]}
      />
      <Tooltip
        content={(props) => (
          <ChartTooltip
            active={props.active}
            payload={props.payload}
            label={props.label}
            series={series}
            fmt={fmt}
            unit={unit}
          />
        )}
        cursor={kind === "bar" ? { fill: "var(--surface-2)" } : { stroke: "var(--axis)", strokeWidth: 1 }}
        isAnimationActive={false}
      />
      {reference && (
        <ReferenceLine
          y={reference.value}
          stroke="var(--muted)"
          strokeWidth={1.5}
          strokeDasharray="6 4"
          ifOverflow="extendDomain"
          label={{
            value: `${reference.label} ${fmt(reference.value)}${unit ? ` ${unit}` : ""}`,
            position: "insideTopRight",
            fill: "var(--muted)",
            fontSize: 11,
          }}
        />
      )}
    </>
  );

  const margin = { top: 8, right: 8, bottom: 0, left: 0 };
  const color = (i: number) => SERIES_COLORS[i % 8];

  let chart: React.ReactElement;
  if (kind === "bar") {
    chart = (
      <BarChart data={rows} margin={margin} barCategoryGap="20%" barGap={2}>
        {axes}
        {series.map((s, i) => (
          <Bar
            key={s.id}
            dataKey={s.id}
            fill={color(i)}
            radius={[4, 4, 0, 0]}
            maxBarSize={24}
            isAnimationActive={false}
          />
        ))}
      </BarChart>
    );
  } else if (kind === "area") {
    chart = (
      <AreaChart data={rows} margin={margin}>
        {axes}
        {series.map((s, i) => (
          <Area
            key={s.id}
            dataKey={s.id}
            type="monotone"
            stroke={color(i)}
            strokeWidth={2}
            fill={color(i)}
            fillOpacity={0.1}
            dot={false}
            activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--surface)" }}
            isAnimationActive={false}
          />
        ))}
      </AreaChart>
    );
  } else {
    chart = (
      <LineChart data={rows} margin={margin}>
        {axes}
        {series.map((s, i) => (
          <Line
            key={s.id}
            dataKey={s.id}
            type="monotone"
            stroke={color(i)}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            dot={false}
            activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--surface)" }}
            isAnimationActive={false}
          />
        ))}
      </LineChart>
    );
  }

  const empty = rows.length === 0;
  return (
    <div className={cn("flex h-full flex-col gap-2", className)}>
      {(series.length > 1 || allowTable) && (
        <div className="flex items-start justify-between gap-2">
          <Legend series={series} />
          {allowTable && !empty && (
            <button
              type="button"
              onClick={() => setView((v) => (v === "chart" ? "table" : "chart"))}
              className="ml-auto flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted hover:bg-surface-2 hover:text-fg"
              aria-label={view === "chart" ? "Show data as table" : "Show chart"}
            >
              {view === "chart" ? <Table2 className="size-3.5" /> : <LineIcon className="size-3.5" />}
              {view === "chart" ? "Table" : "Chart"}
            </button>
          )}
        </div>
      )}
      <div className="min-h-0 flex-1" style={{ minHeight: height }}>
        {empty ? (
          <div className="flex h-full items-center justify-center text-[13px] text-muted">No observations yet</div>
        ) : view === "table" ? (
          <ChartTable series={series} fmt={fmt} unit={unit} />
        ) : (
          <ResponsiveContainer width="100%" height="100%" minHeight={height}>
            {chart}
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
}

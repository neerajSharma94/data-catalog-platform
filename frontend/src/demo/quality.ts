// Port of app/services/quality.py: the same rules, messages and roll-up.

import type { CheckStatus, QualityStatus } from "@/lib/types";

import type { FxCheck, FxDataset, FxMetrics, FxVersion } from "./types";
import { dayOf, isoDate } from "./store";

export interface Outcome {
  status: CheckStatus;
  observed: number | null;
  message: string;
}

export interface MetricRow {
  observed_on: string;
  row_count: number;
  freshness_lag_hours: number;
  null_rates: Record<string, number>;
}

/** Newest-first metric rows (the last `limit` days). */
export function latestMetrics(m: FxMetrics | undefined, limit = 2): MetricRow[] {
  if (!m) return [];
  const start = dayOf(m.start);
  const out: MetricRow[] = [];
  for (let i = m.rows.length - 1; i >= 0 && out.length < limit; i--) {
    out.push({
      observed_on: isoDate(start + i),
      row_count: m.rows[i],
      freshness_lag_hours: m.lag[i],
      null_rates: i === m.rows.length - 1 ? m.nulls : {},
    });
  }
  return out;
}

/** Python's format(value, "g") for the thresholds we use. */
function g(value: number): string {
  return String(Number(value.toPrecision(6)));
}

function grouped(value: number, digits = 0): string {
  return value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function pct(value: number): string {
  return `${(value * 100).toFixed(2)}%`;
}

function round(value: number, digits: number) {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

function violation(check: FxCheck): CheckStatus {
  return check.severity === "critical" ? "fail" : "warn";
}

export function evaluate(
  check: FxCheck,
  dataset: Pick<FxDataset, "last_refreshed_at">,
  metrics: MetricRow[],
  recentVersions: FxVersion[],
  now: number,
): Outcome {
  const threshold = check.threshold;
  switch (check.check_type) {
    case "freshness": {
      if (!dataset.last_refreshed_at)
        return { status: "error", observed: null, message: "Dataset has never been refreshed" };
      const lag = (now - Date.parse(dataset.last_refreshed_at)) / 3_600_000;
      const limit = threshold ?? 24;
      return {
        status: lag <= limit ? "pass" : violation(check),
        observed: round(lag, 2),
        message: `Last refresh ${lag.toFixed(1)}h ago (limit ${g(limit)}h)`,
      };
    }
    case "row_count_min": {
      if (!metrics.length) return { status: "error", observed: null, message: "No row count observations yet" };
      const rows = metrics[0].row_count;
      const limit = threshold || 0;
      return {
        status: rows >= limit ? "pass" : violation(check),
        observed: rows,
        message: `${grouped(rows)} rows (minimum ${grouped(limit)})`,
      };
    }
    case "row_count_change": {
      if (metrics.length < 2)
        return { status: "error", observed: null, message: "Need two observations to compare volume" };
      const [current, previous] = [metrics[0].row_count, metrics[1].row_count];
      const change =
        previous === 0 && current > 0 ? 100 : previous === 0 ? 0 : (Math.abs(current - previous) / previous) * 100;
      const limit = threshold ?? 25;
      return {
        status: change <= limit ? "pass" : violation(check),
        observed: round(change, 2),
        message: `Volume changed ${change.toFixed(1)}% day over day (limit ${g(limit)}%)`,
      };
    }
    case "null_rate": {
      if (!check.column_name) return { status: "error", observed: null, message: "Null-rate check needs a column" };
      const rates = metrics[0]?.null_rates ?? {};
      if (!(check.column_name in rates))
        return { status: "error", observed: null, message: `No null-rate profile for ${check.column_name}` };
      const rate = Number(rates[check.column_name]);
      const limit = threshold ?? 0;
      return {
        status: rate <= limit ? "pass" : violation(check),
        observed: round(rate, 4),
        message: `${pct(rate)} nulls in ${check.column_name} (limit ${pct(limit)})`,
      };
    }
    case "schema_drift": {
      const drift = recentVersions.flatMap((v) =>
        v.changes.filter(
          (c) => c.field.startsWith("columns.") && (c.old === null || c.new === null || c.field.endsWith(".data_type")),
        ),
      );
      return {
        status: drift.length ? violation(check) : "pass",
        observed: drift.length,
        message: drift.length
          ? `${drift.length} structural column change(s) in 24h`
          : "No structural schema changes in 24h",
      };
    }
  }
}

export function rollup(statuses: CheckStatus[]): QualityStatus {
  if (statuses.includes("fail")) return "failing";
  if (statuses.includes("warn")) return "warning";
  if (statuses.includes("pass")) return "healthy";
  return "unknown";
}

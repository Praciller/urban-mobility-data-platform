import type { HourlyDemandMetric } from "../api/types";

/** One row per date and hour, like `mart_hourly_demand`, with a distinct count per row. */
export function hourlyRows(days: number): HourlyDemandMetric[] {
  return Array.from({ length: days * 24 }, (_, index) => {
    const day = Math.floor(index / 24);
    const hour = index % 24;
    return {
      pickup_date: new Date(Date.UTC(2026, 0, day + 1)).toISOString().slice(0, 10),
      pickup_hour: hour,
      trip_count: (day + 1) * 100 + hour,
      passenger_count: (day + 1) * 200 + hour,
      average_duration_minutes: 10,
      total_revenue: (day + 1) * 10 + hour,
    };
  });
}

/** Applies the sorting and paging of `GET /metrics/hourly-demand`. */
export function hourlyResponse(input: RequestInfo | URL, rows: HourlyDemandMetric[]): Response {
  const query = new URL(String(input)).searchParams;
  const limit = Number(query.get("limit") ?? "100");
  const offset = Number(query.get("offset") ?? "0");
  const sorted = [...rows].sort((a, b) => {
    const byDate = a.pickup_date.localeCompare(b.pickup_date);
    const byHour = a.pickup_hour - b.pickup_hour;
    return query.get("sort_by") === "pickup_hour" ? byHour || byDate : byDate || byHour;
  });
  return Response.json({
    items: sorted.slice(offset, offset + limit),
    total: rows.length,
    limit,
    offset,
  });
}

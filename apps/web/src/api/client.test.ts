import { afterEach, describe, expect, test, vi } from "vitest";

import { hourlyResponse, hourlyRows } from "../test/hourlyFixture";
import { fetchDailyTrend, fetchHourlyTotals } from "./client";
import type { DailyMetric } from "./types";

const metric = (index: number): DailyMetric => ({
  pickup_date: `2026-01-${String((index % 28) + 1).padStart(2, "0")}`,
  trip_count: 1,
  passenger_count: 1,
  trip_distance: 3,
  total_revenue: 23.5,
  average_duration_minutes: 30,
  average_speed_mph: 6,
  airport_trip_count: 1,
});

describe("daily trend pagination", () => {
  afterEach(() => vi.unstubAllGlobals());

  test("fetches all trend pages independently of table row limits", async () => {
    const offsets: number[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        const offset = Number(url.searchParams.get("offset") ?? "0");
        offsets.push(offset);
        expect(url.searchParams.get("limit")).toBe("500");
        expect(url.searchParams.get("start_date")).toBe("2026-01-01");
        const remaining = Math.max(0, 502 - offset);
        return Response.json({
          items: Array.from({ length: Math.min(500, remaining) }, (_, i) => metric(offset + i)),
          total: 502,
          limit: 500,
          offset,
        });
      }),
    );

    const result = await fetchDailyTrend({ start_date: "2026-01-01" });
    expect(result).toHaveLength(502);
    expect(offsets).toEqual([0, 500]);
  });

  test("returns empty results without treating HTTP 404 as a failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({}, { status: 404 })),
    );
    await expect(fetchDailyTrend({})).resolves.toEqual([]);
  });
});

describe("hourly demand totals", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubHourly(rows: ReturnType<typeof hourlyRows>) {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => hourlyResponse(input, rows));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  test("sums a multi-day selection into exactly 24 hours", async () => {
    stubHourly(hourlyRows(3));

    const totals = await fetchHourlyTotals({});

    expect(totals.map((row) => row.pickup_hour)).toEqual(Array.from({ length: 24 }, (_, i) => i));
    // Days contribute 100, 200 and 300 trips, plus the hour number each.
    expect(totals.map((row) => row.trip_count)).toEqual(
      Array.from({ length: 24 }, (_, hour) => 600 + 3 * hour),
    );
    expect(totals[23]).toEqual({
      pickup_hour: 23,
      trip_count: 669,
      passenger_count: 1269,
      total_revenue: 129,
    });
  });

  test("reads every page of a selection larger than the API page size", async () => {
    const rows = hourlyRows(30);
    const fetchMock = stubHourly(rows);

    const totals = await fetchHourlyTotals({ start_date: "2026-01-01", end_date: "2026-01-30" });

    const queries = fetchMock.mock.calls.map(([input]) => new URL(String(input)).searchParams);
    expect(queries.map((query) => query.get("offset"))).toEqual(["0", "500"]);
    expect(queries.every((query) => query.get("start_date") === "2026-01-01")).toBe(true);
    expect(queries.every((query) => query.get("end_date") === "2026-01-30")).toBe(true);
    expect(totals).toHaveLength(24);
    expect(totals.reduce((sum, row) => sum + row.trip_count, 0)).toBe(
      rows.reduce((sum, row) => sum + row.trip_count, 0),
    );
  });

  test("shows hours without trips as zero", async () => {
    stubHourly(hourlyRows(2).filter((row) => row.pickup_hour !== 4));

    const totals = await fetchHourlyTotals({});

    expect(totals).toHaveLength(24);
    expect(totals[4].trip_count).toBe(0);
    expect(totals[5].trip_count).toBe(310);
  });

  test("returns no rows when the selection has no demand", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({}, { status: 404 })),
    );
    await expect(fetchHourlyTotals({})).resolves.toEqual([]);
  });
});

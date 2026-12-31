import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { App } from "./App";
import { hourlyResponse, hourlyRows } from "./test/hourlyFixture";
import { createFetchMock, dashboardFixture } from "./test/mockApi";

describe("Urban mobility dashboard", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", createFetchMock());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  test("renders overview KPIs with mocked analytics data", async () => {
    render(<App />);

    expect(screen.getByText("Loading local mobility analytics")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();
    expect(screen.getByText("$98.50")).toBeInTheDocument();
    expect(screen.getByText("$26.67")).toBeInTheDocument();
    expect(screen.getByText("36.7 min")).toBeInTheDocument();
    expect(screen.getByText("Yellow Taxi only")).toBeInTheDocument();
  });

  test("discloses compact navigation and exposes the selected page", async () => {
    const user = userEvent.setup();
    render(<App />);

    const toggle = await screen.findByRole("button", { name: "Open dashboard navigation" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "Overview" })).toHaveAttribute(
      "aria-current",
      "page",
    );

    await user.tab();
    expect(toggle).toHaveFocus();
    await user.keyboard("{Enter}");

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByRole("button", { name: "Demand Trends" }));

    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "Demand Trends" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  test("renders API unavailable state when requests fail", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new Error("offline"))),
    );

    render(<App />);

    expect(await screen.findByRole("heading", { name: "API unavailable" })).toBeInTheDocument();
    expect(screen.getByText(/Start the local FastAPI service/i)).toBeInTheDocument();
  });

  test("explains hosted API startup and recovers when Retry succeeds", async () => {
    vi.stubEnv("VITE_API_BASE_URL", "https://praciller-urban-mobility-api.onrender.com");
    const fetchMock = createFetchMock();
    let available = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (available) return fetchMock(input);
        return Response.json({ detail: "Service unavailable" }, { status: 503 });
      }),
    );
    render(<App />);

    expect(within(screen.getByRole("main")).getByRole("status")).toHaveTextContent(
      "may take a moment to start",
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("may still be starting");
    expect(alert).not.toHaveTextContent("uvicorn");

    available = true;
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("renders empty state for charts when an endpoint returns no rows", async () => {
    vi.stubGlobal(
      "fetch",
      createFetchMock({
        ...dashboardFixture,
        daily: { items: [], total: 0, limit: 10, offset: 0 },
      }),
    );

    render(<App />);

    expect(await screen.findByText("No daily metrics available")).toBeInTheDocument();
  });

  test("charts one bar per hour of day across a multi-day selection", async () => {
    // Two busy hours on each of five days: 10 mart rows, still one 24-hour chart.
    const rows = hourlyRows(5).filter((row) => row.pickup_hour < 2);
    const fetchMock = createFetchMock();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes("/metrics/hourly-demand")
          ? hourlyResponse(input, rows)
          : fetchMock(input),
      ),
    );
    render(<App />);

    const heading = await screen.findByRole("heading", { name: "Pickup volume by hour" });
    const panel = heading.closest("article")!;
    expect(within(panel).getByRole("img")).toHaveAccessibleName("Trips chart with 24 data points");
  });

  test("renders anomaly table with quality reasons", async () => {
    render(<App />);

    await userEvent.click(await screen.findByRole("button", { name: "Anomaly Explorer" }));

    expect(await screen.findByRole("heading", { name: "Anomaly Explorer" })).toBeInTheDocument();
    expect(screen.getByText("trip-2")).toBeInTheDocument();
    expect(screen.getByText("duplicate_record")).toBeInTheDocument();
  });

  test("keeps the dashboard usable when no anomaly rows exist", async () => {
    const fetchMock = createFetchMock();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes("/anomalies")) {
          return Response.json({ detail: "No anomalous trips found" }, { status: 404 });
        }
        return fetchMock(input);
      }),
    );

    render(<App />);

    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Anomaly Explorer" }));
    expect(await screen.findByText("No anomalies available")).toBeInTheDocument();
  });

  test("renders a filtered empty state when overview metrics have no rows", async () => {
    const fetchMock = createFetchMock();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes("/metrics/overview")) {
          return Response.json({ detail: "No overview metrics found" }, { status: 404 });
        }
        return fetchMock(input);
      }),
    );

    render(<App />);

    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    expect(screen.getByText("No overview metrics available")).toBeInTheDocument();
  });

  test("renders dataset and pipeline metadata", async () => {
    render(<App />);

    await userEvent.click(
      await screen.findByRole("button", { name: "Data Quality / Pipeline Status" }),
    );

    expect(await screen.findByRole("heading", { name: "Dataset metadata" })).toBeInTheDocument();
    expect(screen.getByText("Yellow Taxi only")).toBeInTheDocument();
    expect(screen.getByText("2026-01-01 to 2026-01-02")).toBeInTheDocument();
    expect(screen.getByText("Local persisted dataset")).toBeInTheDocument();
  });

  test("renders rejected-record counts and validation rule evidence", async () => {
    const fetchMock = createFetchMock();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes("/quality/summary")) {
          return Response.json({
            service: "yellow",
            year: 2026,
            month: 1,
            validated_at: "2026-01-03T10:00:00Z",
            total_rows: 3,
            status_counts: { valid: 1, warning: 1, rejected: 1 },
            rule_counts: { duplicate_record: 1, negative_fare_amount: 1 },
            artifact_name: "validation_2026_01.json",
          });
        }
        return fetchMock(input);
      }),
    );

    render(<App />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Data Quality / Pipeline Status" }),
    );

    expect(await screen.findByText("Rejected rows")).toBeInTheDocument();
    expect(screen.getByText("negative_fare_amount")).toBeInTheDocument();
    expect(screen.getByText("validation_2026_01.json")).toBeInTheDocument();
    expect(screen.getByText("Freshness Jan 03, 2026, 10:00 AM UTC")).toBeInTheDocument();
    expect(screen.getAllByText("Jan 03, 2026, 10:00 AM UTC")).toHaveLength(2);
  });

  test("surfaces an invalid quality artifact without hiding healthy analytics", async () => {
    const fetchMock = createFetchMock();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes("/quality/summary")) {
          return Response.json(
            { detail: "The latest validation summary has inconsistent row counts" },
            { status: 503 },
          );
        }
        return fetchMock(input);
      }),
    );

    render(<App />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Data Quality / Pipeline Status" }),
    );

    expect(await screen.findByText("Validation summary unavailable")).toBeInTheDocument();
    expect(screen.getAllByText(/inconsistent row counts/i)).toHaveLength(2);
  });

  test("updates API limit parameter from the dashboard control", async () => {
    const fetchMock = createFetchMock();
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);

    await userEvent.click(await screen.findByRole("button", { name: "Zone Analytics" }));
    await screen.findByRole("heading", { name: "Zone Analytics" });
    await userEvent.selectOptions(screen.getByLabelText("Rows per table"), "25");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("/zones?limit=25"),
        expect.any(Object),
      );
    });
  });

  test.each([
    ["Demand Trends", ["/metrics/daily"]],
    ["Zone Analytics", ["/zones", "/zones/1/summary"]],
    ["Route Analytics", ["/routes/top"]],
    ["Revenue Analytics", ["/metrics/revenue"]],
    ["Anomaly Explorer", ["/anomalies"]],
    ["Data Quality / Pipeline Status", ["/quality/summary"]],
  ])("requests only what %s needs", async (page, endpoints) => {
    const fetchMock = createFetchMock();
    vi.stubGlobal("fetch", fetchMock);
    const requestedPaths = () => [
      ...new Set(fetchMock.mock.calls.map(([input]) => new URL(String(input)).pathname)),
    ];
    render(<App />);

    await screen.findByRole("heading", { name: "Overview" });
    expect(requestedPaths().sort()).toEqual([
      "/health",
      "/metadata",
      "/metrics/daily",
      "/metrics/hourly-demand",
      "/metrics/overview",
    ]);

    fetchMock.mockClear();
    await userEvent.click(screen.getByRole("button", { name: page }));
    await screen.findByRole("heading", { name: page });
    expect(requestedPaths().sort()).toEqual(endpoints);
  });

  test.each([
    ["Overview", "/health", "DuckDB status unavailable", "Pickup volume by hour"],
    ["Overview", "/metadata", null, "Pickup volume by hour"],
    ["Overview", "/metrics/overview", "Overview metrics unavailable", "Pickup volume by hour"],
    ["Overview", "/metrics/daily", "Daily trend unavailable", "$98.50"],
    ["Overview", "/metrics/hourly-demand", "Hourly demand unavailable", "$98.50"],
    ["Overview", "/routes/top", null, "$98.50"],
    ["Zone Analytics", "/zones/1/summary", "Zone summary unavailable", "1 / Alpha"],
    ["Zone Analytics", "/zones", "Zone metrics unavailable", "DuckDB connected"],
    ["Route Analytics", "/routes/top", "Route metrics unavailable", "DuckDB connected"],
    ["Revenue Analytics", "/metrics/revenue", "Revenue metrics unavailable", "DuckDB connected"],
    ["Anomaly Explorer", "/anomalies", "Anomalies unavailable", "DuckDB connected"],
    [
      "Data Quality / Pipeline Status",
      "/metadata",
      "Dataset metadata unavailable",
      "negative_fare_amount",
    ],
    ["Data Quality / Pipeline Status", "/health", "Mart status unavailable", "fct_trips"],
  ])("keeps %s usable when %s fails", async (page, endpoint, notice, stillShown) => {
    const fetchMock = createFetchMock();
    let failing = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        failing && new URL(String(input)).pathname === endpoint
          ? Response.json({ detail: "Internal server error" }, { status: 500 })
          : fetchMock(input),
      ),
    );
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: page }));

    expect(await screen.findByRole("heading", { name: page })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "API unavailable" })).not.toBeInTheDocument();
    expect(screen.getAllByText(stillShown).length).toBeGreaterThan(0);
    if (!notice) return;
    expect(screen.getByText(notice)).toBeInTheDocument();

    failing = false;
    await userEvent.click(screen.getAllByRole("button", { name: /^(Retry|Refresh)/ }).at(-1)!);
    await waitFor(() => expect(screen.queryByText(notice)).not.toBeInTheDocument());
  });

  test("keeps the daily table when only the demand chart request fails", async () => {
    const fetchMock = createFetchMock();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes("/metrics/daily?") && String(input).includes("limit=500")
          ? Response.json({ detail: "Internal server error" }, { status: 500 })
          : fetchMock(input),
      ),
    );
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: "Demand Trends" }));

    const rows = (await screen.findByRole("heading", { name: "Daily metric rows" })).closest(
      "section",
    )!;
    expect(within(rows).getByText("$83.50")).toBeInTheDocument();
    expect(screen.getAllByText("Daily trend unavailable")).toHaveLength(2);
  });

  test.each([
    ["Zone Analytics", ["/zones", "/zones/1/summary"]],
    ["Route Analytics", ["/routes/top"]],
  ])("covers all dates on %s without a date filter", async (page, endpoints) => {
    const fetchMock = createFetchMock();
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);
    await screen.findByRole("heading", { name: "Overview" });
    fireEvent.change(screen.getByLabelText("Start date"), { target: { value: "2026-01-02" } });
    expect(screen.getByRole("link", { name: "Export daily CSV" })).toHaveAttribute(
      "href",
      expect.stringContaining("start_date=2026-01-02"),
    );

    await userEvent.click(screen.getByRole("button", { name: page }));
    await screen.findByRole("heading", { name: page });

    expect(screen.queryByLabelText("Start date")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("End date")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Rows per table")).toBeInTheDocument();
    expect(
      screen.getByText("Covers all available dates: 2026-01-01 to 2026-01-02"),
    ).toBeInTheDocument();
    // A date chosen on another page must not narrow anything here unseen.
    expect(screen.getByRole("link", { name: "Export daily CSV" })).toHaveAttribute(
      "href",
      expect.not.stringContaining("start_date"),
    );
    const requests = fetchMock.mock.calls
      .map(([input]) => new URL(String(input)))
      .filter((url) => endpoints.includes(url.pathname));
    expect(requests).toHaveLength(endpoints.length);
    expect(requests.every((url) => !url.searchParams.has("start_date"))).toBe(true);

    await userEvent.click(screen.getByRole("button", { name: "Overview" }));
    expect(screen.getByLabelText("Start date")).toHaveValue("2026-01-02");
  });
});

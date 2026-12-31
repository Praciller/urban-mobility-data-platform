import type { DashboardFilters, DashboardPageId } from "../lib/filters";
import { dateQuery } from "../lib/filters";
import {
  fetchAnomalies,
  fetchDailyMetrics,
  fetchDailyTrend,
  fetchHealth,
  fetchHourlyTotals,
  fetchMetadata,
  fetchOverview,
  fetchQualitySummary,
  fetchRevenueMetrics,
  fetchTopRoutes,
  fetchZones,
  fetchZoneSummary,
} from "./client";
import type {
  AnomaliesResponse,
  DailyMetric,
  DailyMetricsResponse,
  HealthResponse,
  HourlyTotal,
  MetadataResponse,
  OverviewMetrics,
  QualitySummary,
  RevenueMetricsResponse,
  RoutesResponse,
  ZonesResponse,
  ZoneSummary,
} from "./types";

/** The outcome of one request, so a failure stays with the panel that needs it. */
export type Resource<ValueT> = { ok: true; value: ValueT } | { ok: false; error: string };

/** Health and dataset metadata, shown around every page. */
export interface ShellData {
  health: Resource<HealthResponse>;
  metadata: Resource<MetadataResponse>;
}

/** The endpoints each page reads. A page must not load data that another page shows. */
export interface PageData {
  overview: {
    overview: Resource<OverviewMetrics>;
    dailyTrend: Resource<DailyMetric[]>;
    hourly: Resource<HourlyTotal[]>;
  };
  demand: { daily: Resource<DailyMetricsResponse>; dailyTrend: Resource<DailyMetric[]> };
  /** `zoneSummary` describes the first zone, so it is null when there is none to describe. */
  zones: { zones: Resource<ZonesResponse>; zoneSummary: Resource<ZoneSummary> | null };
  routes: { routes: Resource<RoutesResponse> };
  revenue: { revenue: Resource<RevenueMetricsResponse> };
  anomalies: { anomalies: Resource<AnomaliesResponse> };
  quality: { quality: Resource<QualitySummary | null> };
}

export type LoadedPage = {
  [Page in DashboardPageId]: { page: Page; data: PageData[Page] };
}[DashboardPageId];

async function settle<ValueT>(request: Promise<ValueT>): Promise<Resource<ValueT>> {
  try {
    return { ok: true, value: await request };
  } catch (caught) {
    return {
      ok: false,
      error: caught instanceof Error ? caught.message : "Unable to load dashboard data",
    };
  }
}

/** Returns an error only when nothing could be loaded, which means the API is unreachable. */
export function totalFailure(shell: ShellData, page: LoadedPage): string | null {
  const resources: Array<Resource<unknown> | null> = [
    ...Object.values(shell),
    ...Object.values(page.data),
  ];
  let error: string | null = null;
  for (const resource of resources) {
    if (resource?.ok) return null;
    error ??= resource?.error ?? null;
  }
  return error;
}

export async function loadShell(signal: AbortSignal): Promise<ShellData> {
  const [health, metadata] = await Promise.all([
    settle(fetchHealth(signal)),
    settle(fetchMetadata(signal)),
  ]);
  return { health, metadata };
}

export async function loadPage(
  page: DashboardPageId,
  filters: DashboardFilters,
  signal: AbortSignal,
): Promise<LoadedPage> {
  const dates = dateQuery(filters);

  switch (page) {
    case "overview": {
      const [overview, dailyTrend, hourly] = await Promise.all([
        settle(fetchOverview(dates, signal)),
        settle(fetchDailyTrend(dates, signal)),
        settle(fetchHourlyTotals(dates, signal)),
      ]);
      return { page, data: { overview, dailyTrend, hourly } };
    }
    case "demand": {
      const [daily, dailyTrend] = await Promise.all([
        settle(fetchDailyMetrics(filters, signal)),
        settle(fetchDailyTrend(dates, signal)),
      ]);
      return { page, data: { daily, dailyTrend } };
    }
    case "zones": {
      const zones = await settle(fetchZones(filters, signal));
      const firstZone = zones.ok ? zones.value.items[0] : undefined;
      const zoneSummary = firstZone
        ? await settle(fetchZoneSummary(firstZone.zone_id, filters, signal))
        : null;
      return { page, data: { zones, zoneSummary } };
    }
    case "routes":
      return { page, data: { routes: await settle(fetchTopRoutes(filters, signal)) } };
    case "revenue":
      return { page, data: { revenue: await settle(fetchRevenueMetrics(filters, signal)) } };
    case "anomalies":
      return { page, data: { anomalies: await settle(fetchAnomalies(filters, signal)) } };
    case "quality":
      return { page, data: { quality: await settle(fetchQualitySummary(signal)) } };
  }
}

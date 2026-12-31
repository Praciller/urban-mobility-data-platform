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

/** Health and dataset metadata, shown around every page. */
export interface ShellData {
  health: HealthResponse;
  metadata: MetadataResponse;
}

/** The endpoints each page reads. A page must not load data that another page shows. */
export interface PageData {
  overview: { overview: OverviewMetrics; dailyTrend: DailyMetric[]; hourly: HourlyTotal[] };
  demand: { daily: DailyMetricsResponse; dailyTrend: DailyMetric[] };
  zones: { zones: ZonesResponse; zoneSummary: ZoneSummary | null };
  routes: { routes: RoutesResponse };
  revenue: { revenue: RevenueMetricsResponse };
  anomalies: { anomalies: AnomaliesResponse };
  quality: { quality: QualitySummary | null; qualityError: string | null };
}

export type LoadedPage = {
  [Page in DashboardPageId]: { page: Page; data: PageData[Page] };
}[DashboardPageId];

export async function loadShell(signal: AbortSignal): Promise<ShellData> {
  const [health, metadata] = await Promise.all([fetchHealth(signal), fetchMetadata(signal)]);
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
        fetchOverview(dates, signal),
        fetchDailyTrend(dates, signal),
        fetchHourlyTotals(dates, signal),
      ]);
      return { page, data: { overview, dailyTrend, hourly } };
    }
    case "demand": {
      const [daily, dailyTrend] = await Promise.all([
        fetchDailyMetrics(filters, signal),
        fetchDailyTrend(dates, signal),
      ]);
      return { page, data: { daily, dailyTrend } };
    }
    case "zones": {
      const zones = await fetchZones(filters, signal);
      const firstZone = zones.items[0];
      const zoneSummary = firstZone
        ? await fetchZoneSummary(firstZone.zone_id, filters, signal)
        : null;
      return { page, data: { zones, zoneSummary } };
    }
    case "routes":
      return { page, data: { routes: await fetchTopRoutes(filters, signal) } };
    case "revenue":
      return { page, data: { revenue: await fetchRevenueMetrics(filters, signal) } };
    case "anomalies":
      return { page, data: { anomalies: await fetchAnomalies(filters, signal) } };
    case "quality": {
      const { data: quality, error: qualityError } = await fetchQualitySummary(signal);
      return { page, data: { quality, qualityError } };
    }
  }
}

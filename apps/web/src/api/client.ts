import type {
  AnomaliesResponse,
  DailyMetricsResponse,
  DailyMetric,
  HealthResponse,
  HourlyDemandMetric,
  HourlyTotal,
  MetadataResponse,
  OverviewMetrics,
  PaginatedResponse,
  QualitySummary,
  RevenueMetricsResponse,
  RoutesResponse,
  ZonesResponse,
  ZoneSummary,
} from "./types";
import type { DashboardFilters } from "../lib/filters";
import { dateQuery } from "../lib/filters";

const DEFAULT_API_BASE_URL = "http://localhost:8000";

type QueryValue = string | number | boolean | null | undefined;
type QueryParams = Record<string, QueryValue>;

export class ApiError extends Error {
  readonly status?: number;
  readonly endpoint: string;

  constructor(message: string, endpoint: string, status?: number) {
    super(message);
    this.name = "ApiError";
    this.endpoint = endpoint;
    this.status = status;
  }
}

export function getApiBaseUrl(): string {
  const configured = import.meta.env.VITE_API_BASE_URL?.trim();
  return (configured || DEFAULT_API_BASE_URL).replace(/\/+$/, "");
}

export function buildApiUrl(path: string, params: QueryParams = {}): string {
  const url = new URL(path, `${getApiBaseUrl()}/`);
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === "") return;
    url.searchParams.set(key, String(value));
  });
  return url.toString();
}

export async function requestJson<ResponseT>(
  path: string,
  params: QueryParams = {},
  signal?: AbortSignal,
): Promise<ResponseT> {
  const url = buildApiUrl(path, params);
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    signal,
  });

  if (!response.ok) {
    const detail = await readErrorDetail(response);
    throw new ApiError(
      detail || `Request failed with HTTP ${response.status}`,
      path,
      response.status,
    );
  }

  return (await response.json()) as ResponseT;
}

export function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  return requestJson<HealthResponse>("/health", {}, signal);
}

export function fetchMetadata(signal?: AbortSignal): Promise<MetadataResponse> {
  return requestJson<MetadataResponse>("/metadata", {}, signal);
}

export function fetchDailyMetrics(
  filters: DashboardFilters,
  signal?: AbortSignal,
): Promise<DailyMetricsResponse> {
  return requestPageOrEmpty<DailyMetricsResponse>(
    "/metrics/daily",
    {
      limit: filters.limit,
      ...dateQuery(filters),
      sort_by: "pickup_date",
      sort_order: "asc",
    },
    filters.limit,
    signal,
  );
}

export function fetchRevenueMetrics(
  filters: DashboardFilters,
  signal?: AbortSignal,
): Promise<RevenueMetricsResponse> {
  return requestPageOrEmpty<RevenueMetricsResponse>(
    "/metrics/revenue",
    {
      limit: filters.limit,
      ...dateQuery(filters),
      sort_by: "pickup_date",
      sort_order: "asc",
    },
    filters.limit,
    signal,
  );
}

export function fetchZones(
  { limit }: DashboardFilters,
  signal?: AbortSignal,
): Promise<ZonesResponse> {
  return requestPageOrEmpty<ZonesResponse>(
    "/zones",
    { limit, sort_by: "pickup_trip_count", sort_order: "desc" },
    limit,
    signal,
  );
}

export function fetchTopRoutes(
  { limit }: DashboardFilters,
  signal?: AbortSignal,
): Promise<RoutesResponse> {
  return requestPageOrEmpty<RoutesResponse>(
    "/routes/top",
    { limit, sort_by: "trip_count", sort_order: "desc" },
    limit,
    signal,
  );
}

export function fetchAnomalies(
  filters: DashboardFilters,
  signal?: AbortSignal,
): Promise<AnomaliesResponse> {
  return requestPageOrEmpty<AnomaliesResponse>(
    "/anomalies",
    {
      limit: filters.limit,
      ...dateQuery(filters),
      sort_by: "pickup_datetime",
      sort_order: "desc",
    },
    filters.limit,
    signal,
  );
}

// Charts fetch the full selected date range independently of the visible table limit.
// The API limits each page to 500 rows; stop explicitly rather than silently
// truncating a chart if a request exceeds the supported display budget.
async function fetchAllRows<RowT>(
  path: string,
  params: QueryParams,
  maximumRows: number,
  tooLargeMessage: string,
  signal?: AbortSignal,
): Promise<RowT[]> {
  const rows: RowT[] = [];
  const pageSize = 500;

  for (let offset = 0; ; offset += pageSize) {
    if (offset >= maximumRows) throw new ApiError(tooLargeMessage, path);
    const page = await requestPageOrEmpty<PaginatedResponse<RowT>>(
      path,
      { ...params, limit: pageSize, offset, sort_by: "pickup_date", sort_order: "asc" },
      pageSize,
      signal,
    );
    rows.push(...page.items);
    if (rows.length >= page.total || page.items.length === 0) return rows;
  }
}

export function fetchDailyTrend(params: QueryParams, signal?: AbortSignal): Promise<DailyMetric[]> {
  return fetchAllRows<DailyMetric>(
    "/metrics/daily",
    params,
    5000,
    "Date range too large for daily trends; narrow the filters",
    signal,
  );
}

// The mart has one row per date and hour, so an hour-of-day chart must sum across dates.
// Hours without trips have no mart row and are reported as zero.
export async function fetchHourlyTotals(
  params: QueryParams,
  signal?: AbortSignal,
): Promise<HourlyTotal[]> {
  const rows = await fetchAllRows<HourlyDemandMetric>(
    "/metrics/hourly-demand",
    params,
    5000 * 24,
    "Date range too large for hourly totals; narrow the filters",
    signal,
  );
  if (rows.length === 0) return [];

  const totals: HourlyTotal[] = Array.from({ length: 24 }, (_, hour) => ({
    pickup_hour: hour,
    trip_count: 0,
    passenger_count: 0,
    total_revenue: 0,
  }));
  for (const row of rows) {
    const total = totals[row.pickup_hour];
    total.trip_count += row.trip_count;
    total.passenger_count += row.passenger_count;
    total.total_revenue += row.total_revenue;
  }
  return totals;
}

export async function fetchQualitySummary(
  signal?: AbortSignal,
): Promise<{ data: QualitySummary | null; error: string | null }> {
  try {
    const data = await requestJson<QualitySummary>("/quality/summary", {}, signal);
    return { data, error: null };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return { data: null, error: null };
    }
    if (error instanceof ApiError && error.status === 503) {
      return { data: null, error: error.message };
    }
    throw error;
  }
}

export async function fetchOverview(
  params: QueryParams,
  signal?: AbortSignal,
): Promise<OverviewMetrics> {
  try {
    return await requestJson<OverviewMetrics>("/metrics/overview", params, signal);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return {
        total_trips: 0,
        total_revenue: 0,
        average_fare: 0,
        average_duration_minutes: 0,
        total_distance: 0,
        airport_trip_count: 0,
        warning_trip_count: 0,
      };
    }
    throw error;
  }
}

async function requestPageOrEmpty<ResponseT extends PaginatedResponse<unknown>>(
  path: string,
  params: QueryParams,
  limit: number,
  signal?: AbortSignal,
): Promise<ResponseT> {
  try {
    return await requestJson<ResponseT>(path, params, signal);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return { items: [], total: 0, limit, offset: 0 } as unknown as ResponseT;
    }
    throw error;
  }
}

export function fetchZoneSummary(
  zoneId: number,
  filters: DashboardFilters,
  signal?: AbortSignal,
): Promise<ZoneSummary> {
  return requestJson<ZoneSummary>(`/zones/${zoneId}/summary`, dateQuery(filters), signal);
}

export function dailyMetricsCsvUrl(filters: DashboardFilters): string {
  return buildApiUrl("/exports/daily-metrics.csv", dateQuery(filters));
}

async function readErrorDetail(response: Response): Promise<string> {
  try {
    const payload = (await response.json()) as { detail?: unknown };
    if (typeof payload.detail === "string") return payload.detail;
    if (Array.isArray(payload.detail)) return payload.detail.map(String).join(", ");
  } catch {
    return response.statusText;
  }
  return response.statusText;
}

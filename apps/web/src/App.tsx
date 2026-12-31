import { lazy, Suspense, useCallback, useMemo, useState } from "react";

import { dailyMetricsCsvUrl, getApiBaseUrl } from "./api/client";
import { loadPage, loadShell } from "./api/pages";
import { AppShell } from "./components/AppShell";
import { ErrorState, LoadingState } from "./components/StateBlocks";
import { defaultFilters } from "./lib/filters";
import type { DashboardFilters, DashboardPageId } from "./lib/filters";
import { useLoader } from "./lib/useLoader";

const AnomalyExplorerPage = lazy(() =>
  import("./pages/AnomalyExplorerPage").then((module) => ({
    default: module.AnomalyExplorerPage,
  })),
);
const DataQualityPage = lazy(() =>
  import("./pages/DataQualityPage").then((module) => ({ default: module.DataQualityPage })),
);
const DemandTrendsPage = lazy(() =>
  import("./pages/DemandTrendsPage").then((module) => ({ default: module.DemandTrendsPage })),
);
const OverviewPage = lazy(() =>
  import("./pages/OverviewPage").then((module) => ({ default: module.OverviewPage })),
);
const RevenueAnalyticsPage = lazy(() =>
  import("./pages/RevenueAnalyticsPage").then((module) => ({
    default: module.RevenueAnalyticsPage,
  })),
);
const RouteAnalyticsPage = lazy(() =>
  import("./pages/RouteAnalyticsPage").then((module) => ({
    default: module.RouteAnalyticsPage,
  })),
);
const ZoneAnalyticsPage = lazy(() =>
  import("./pages/ZoneAnalyticsPage").then((module) => ({ default: module.ZoneAnalyticsPage })),
);

export function App() {
  const [activePage, setActivePage] = useState<DashboardPageId>("overview");
  const [filters, setFilters] = useState<DashboardFilters>(defaultFilters);
  const [reloadToken, setReloadToken] = useState(0);

  const hosted = new URL(getApiBaseUrl()).hostname.endsWith(".onrender.com");
  const exportUrl = useMemo(() => dailyMetricsCsvUrl(filters), [filters]);

  const loadActivePage = useCallback(
    (signal: AbortSignal) => loadPage(activePage, filters, signal),
    [activePage, filters],
  );
  const shell = useLoader(loadShell, reloadToken);
  const page = useLoader(loadActivePage, reloadToken);
  const error = shell.error ?? page.error;

  function updateFilters(nextFilters: Partial<DashboardFilters>): void {
    setFilters((current) => ({ ...current, ...nextFilters }));
  }

  function renderPage() {
    const loaded = page.value;
    if (!shell.value || loaded?.page !== activePage) {
      return <LoadingState hosted={hosted} />;
    }

    switch (loaded.page) {
      case "demand":
        return <DemandTrendsPage data={loaded.data} />;
      case "zones":
        return <ZoneAnalyticsPage data={loaded.data} />;
      case "routes":
        return <RouteAnalyticsPage data={loaded.data} />;
      case "revenue":
        return <RevenueAnalyticsPage data={loaded.data} />;
      case "anomalies":
        return <AnomalyExplorerPage data={loaded.data} />;
      case "quality":
        return <DataQualityPage data={loaded.data} exportUrl={exportUrl} shell={shell.value} />;
      case "overview":
        return <OverviewPage data={loaded.data} shell={shell.value} />;
    }
  }

  return (
    <AppShell
      activePage={activePage}
      exportUrl={exportUrl}
      filters={filters}
      health={shell.value?.health}
      isLoading={shell.isLoading || page.isLoading}
      metadata={shell.value?.metadata}
      onFilterChange={updateFilters}
      onPageChange={setActivePage}
      onReload={() => setReloadToken((current) => current + 1)}
    >
      {error ? (
        <ErrorState
          hosted={hosted}
          message={error}
          onRetry={() => setReloadToken((current) => current + 1)}
        />
      ) : (
        <Suspense fallback={<LoadingState hosted={hosted} />}>{renderPage()}</Suspense>
      )}
    </AppShell>
  );
}

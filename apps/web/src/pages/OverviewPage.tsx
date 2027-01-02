import { BarChartPanel, LineChartPanel } from "../components/Charts";
import { EmptyState, ResourceView } from "../components/StateBlocks";
import { StatCard } from "../components/StatCard";
import type { PageData, ShellData } from "../api/pages";
import {
  formatCompactNumber,
  formatCurrency,
  formatDuration,
  formatMiles,
  formatNumber,
  formatServices,
} from "../lib/format";

export function OverviewPage({
  data,
  onRetry,
  shell,
}: {
  data: PageData["overview"];
  onRetry: () => void;
  shell: ShellData;
}) {
  const { overview, dailyTrend, hourly } = data;
  const { health, metadata } = shell;

  return (
    <div className="page-stack">
      <section className="hero-card">
        <div>
          <h2>Overview</h2>
          <p>
            {metadata.ok ? (
              <strong className="inline-highlight">
                {formatServices(metadata.value.supported_services)}
              </strong>
            ) : (
              "Yellow Taxi analytics"
            )}
            <span> with local sample data, read-only API calls, and no cloud dependencies.</span>
          </p>
        </div>
        <div className="hero-meta">
          <span>
            {formatNumber(metadata.ok ? metadata.value.row_counts.fct_trips : null)} fact rows
          </span>
          <span>
            {formatNumber(health.ok ? health.value.available_marts.length : null)} available marts
          </span>
        </div>
      </section>

      {overview.ok && overview.value.total_trips === 0 ? (
        <EmptyState
          detail="Adjust the date filters or rerun the bounded local demo."
          title="No overview metrics available"
        />
      ) : (
        <>
          <ResourceView
            errorTitle="Overview metrics unavailable"
            onRetry={onRetry}
            resource={overview}
          >
            {(metrics) => (
              <section className="stat-grid">
                <StatCard
                  label="Trips"
                  value={formatCompactNumber(metrics.total_trips)}
                  detail="Filtered total"
                />
                <StatCard
                  label="Revenue"
                  value={formatCurrency(metrics.total_revenue)}
                  detail="Total amount"
                />
                <StatCard
                  label="Average fare"
                  value={formatCurrency(metrics.average_fare)}
                  detail="Per trip"
                />
                <StatCard
                  label="Average duration"
                  value={formatDuration(metrics.average_duration_minutes)}
                  detail="Trip time"
                />
                <StatCard
                  label="Distance"
                  value={formatMiles(metrics.total_distance)}
                  detail="Total miles"
                />
                <StatCard
                  detail={`${formatNumber(metrics.warning_trip_count)} warning trips`}
                  label="Airport trips"
                  tone={metrics.warning_trip_count > 0 ? "warning" : "success"}
                  value={formatNumber(metrics.airport_trip_count)}
                />
              </section>
            )}
          </ResourceView>

          <section className="panel-grid">
            <article className="panel panel--wide">
              <div className="panel-heading">
                <div>
                  <h3>Daily trip and revenue trend</h3>
                </div>
              </div>
              <ResourceView
                errorTitle="Daily trend unavailable"
                onRetry={onRetry}
                resource={dailyTrend}
              >
                {(rows) => (
                  <LineChartPanel
                    data={rows}
                    emptyTitle="No daily metrics available"
                    lines={[
                      { key: "trip_count", name: "Trips", tone: "primary" },
                      { key: "total_revenue", name: "Revenue", tone: "accent" },
                    ]}
                    xKey="pickup_date"
                  />
                )}
              </ResourceView>
            </article>

            <article className="panel">
              <div className="panel-heading">
                <div>
                  <h3>Pickup volume by hour</h3>
                </div>
              </div>
              <ResourceView
                errorTitle="Hourly demand unavailable"
                onRetry={onRetry}
                resource={hourly}
              >
                {(rows) => (
                  <BarChartPanel
                    bars={[{ key: "trip_count", name: "Trips", tone: "secondary" }]}
                    data={rows}
                    emptyTitle="No hourly demand metrics available"
                    xKey="pickup_hour"
                  />
                )}
              </ResourceView>
            </article>
          </section>
        </>
      )}
    </div>
  );
}

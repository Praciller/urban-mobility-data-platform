import { DataTable } from "../components/DataTable";
import { StatCard } from "../components/StatCard";
import type { PageData, ShellData } from "../api/pages";
import { formatDate, formatNumber, formatServices, formatUtcDateTime } from "../lib/format";
import { EmptyState, ResourceView } from "../components/StateBlocks";

interface DataQualityPageProps {
  data: PageData["quality"];
  exportUrl: string;
  onRetry: () => void;
  shell: ShellData;
}

export function DataQualityPage({ data, exportUrl, onRetry, shell }: DataQualityPageProps) {
  const health = shell.health.ok ? shell.health.value : null;
  const quality = data.quality.ok ? data.quality.value : null;
  const qualityError = data.quality.ok ? null : data.quality.error;
  const qualityRules = Object.entries(quality?.rule_counts ?? {}).map(([rule, rows]) => ({
    rule,
    rows,
  }));

  return (
    <div className="page-stack">
      <section className="page-heading">
        <h2>Data Quality / Pipeline Status</h2>
        <p>
          Local DuckDB health, mart availability, and row counts from `/health` and `/metadata`.
        </p>
      </section>

      <section className="stat-grid">
        <StatCard
          label="API status"
          value={health?.status ?? "unavailable"}
          detail={
            health
              ? health.duckdb_available
                ? "DuckDB available"
                : "DuckDB unavailable"
              : "DuckDB status unknown"
          }
        />
        <StatCard
          label="Data freshness"
          value={formatUtcDateTime(health?.data_freshness ?? null)}
          valueSize="compact"
        />
        <StatCard label="Available marts" value={formatNumber(health?.available_marts.length)} />
        <StatCard
          label="Missing marts"
          tone={health?.missing_marts.length === 0 ? "success" : "warning"}
          value={formatNumber(health?.missing_marts.length)}
        />
        <StatCard
          label="Rejected rows"
          tone={quality?.status_counts.rejected ? "warning" : "success"}
          value={formatNumber(quality?.status_counts.rejected)}
        />
        <StatCard
          label="Warning rows"
          tone={quality?.status_counts.warning ? "warning" : "success"}
          value={formatNumber(quality?.status_counts.warning)}
        />
      </section>

      <section className="panel-grid">
        <article className="panel">
          <h3>Validation rule evidence</h3>
          {quality ? (
            <DataTable
              columns={[
                {
                  header: "Rule",
                  render: (row: { rule: string; rows: number }) => <code>{row.rule}</code>,
                },
                {
                  header: "Rows",
                  align: "right",
                  render: (row: { rule: string; rows: number }) => formatNumber(row.rows),
                },
              ]}
              emptyTitle="No validation rules fired"
              getRowKey={(row) => row.rule}
              rows={qualityRules}
            />
          ) : (
            <EmptyState
              detail={qualityError ?? "Run the local demo to create a bounded validation summary."}
              title={
                qualityError ? "Validation summary unavailable" : "No validation summary available"
              }
            />
          )}
        </article>
        <article className="panel">
          <h3>Latest validation artifact</h3>
          {quality ? (
            <div className="metadata-grid metadata-grid--compact">
              <div>
                <span>Artifact</span>
                <strong>{quality.artifact_name}</strong>
              </div>
              <div>
                <span>Dataset</span>
                <strong>{`${quality.service} ${quality.year}-${String(quality.month).padStart(2, "0")}`}</strong>
              </div>
              <div>
                <span>Validated</span>
                <strong>{formatUtcDateTime(quality.validated_at)}</strong>
              </div>
              <div>
                <span>Total rows</span>
                <strong>{formatNumber(quality.total_rows)}</strong>
              </div>
            </div>
          ) : (
            <EmptyState
              detail={qualityError ?? undefined}
              title={
                qualityError ? "Validation artifact unreadable" : "No pipeline artifact available"
              }
            />
          )}
        </article>
      </section>

      <section className="panel-grid">
        <article className="panel">
          <h3>Mart status</h3>
          <ResourceView
            errorTitle="Mart status unavailable"
            onRetry={onRetry}
            resource={shell.health}
          >
            {({ available_marts, missing_marts }) => (
              <DataTable
                columns={[
                  { header: "Mart", render: (row: { mart: string; status: string }) => row.mart },
                  {
                    header: "Status",
                    render: (row: { mart: string; status: string }) => row.status,
                  },
                ]}
                emptyTitle="No mart metadata available"
                getRowKey={(row) => row.mart}
                rows={[
                  ...available_marts.map((mart) => ({ mart, status: "available" })),
                  ...missing_marts.map((mart) => ({ mart, status: "missing" })),
                ]}
              />
            )}
          </ResourceView>
        </article>
        <article className="panel">
          <h3>Relation row counts</h3>
          <ResourceView
            errorTitle="Row counts unavailable"
            onRetry={onRetry}
            resource={shell.metadata}
          >
            {(metadata) => (
              <DataTable
                columns={[
                  {
                    header: "Relation",
                    render: (row: { relation: string; rows: number }) => row.relation,
                  },
                  {
                    header: "Rows",
                    align: "right",
                    render: (row: { relation: string; rows: number }) => formatNumber(row.rows),
                  },
                ]}
                emptyTitle="No row counts available"
                getRowKey={(row) => row.relation}
                rows={Object.entries(metadata.row_counts).map(([relation, rows]) => ({
                  relation,
                  rows,
                }))}
              />
            )}
          </ResourceView>
        </article>
      </section>

      <section className="panel">
        <h3>Dataset metadata</h3>
        <ResourceView
          errorTitle="Dataset metadata unavailable"
          onRetry={onRetry}
          resource={shell.metadata}
        >
          {({ available_date_range: dateRange, supported_services }) => (
            <div className="metadata-grid">
              <div>
                <span>Service</span>
                <strong>{formatServices(supported_services)}</strong>
              </div>
              <div>
                <span>Date range</span>
                <strong>
                  {dateRange
                    ? `${formatDate(dateRange.start_date)} to ${formatDate(dateRange.end_date)}`
                    : "n/a"}
                </strong>
              </div>
              <div>
                <span>Storage mode</span>
                <strong>Local persisted dataset</strong>
              </div>
              <div>
                <span>dbt readiness</span>
                <strong>
                  {!health
                    ? "n/a"
                    : health.missing_marts.length === 0
                      ? `${health.available_marts.length} marts ready`
                      : `${health.missing_marts.length} marts missing`}
                </strong>
              </div>
            </div>
          )}
        </ResourceView>
      </section>

      <section className="panel">
        <h3>Local export</h3>
        <p>
          Download a bounded CSV from the read-only API. The dashboard does not write back to the
          API.
        </p>
        <a className="button button--primary" href={exportUrl}>
          Download daily metrics CSV
        </a>
        <p className="path-note">DuckDB is opened read-only by the local analytics API.</p>
      </section>
    </div>
  );
}

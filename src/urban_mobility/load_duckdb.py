from __future__ import annotations

import argparse
from dataclasses import dataclass
from pathlib import Path

import duckdb

from urban_mobility.config import get_data_dir, get_duckdb_path
from urban_mobility.download import validate_trip_request, zone_lookup_path
from urban_mobility.validate import validated_trip_path

_VALIDATED_INPUT_COLUMNS = (
    "trip_id",
    "stable_record_hash",
    "source_row_number",
    "vendor_id",
    "pickup_datetime",
    "dropoff_datetime",
    "passenger_count",
    "trip_distance",
    "rate_code_id",
    "store_and_fwd_flag",
    "pickup_zone_id",
    "dropoff_zone_id",
    "payment_type",
    "fare_amount",
    "extra",
    "mta_tax",
    "tip_amount",
    "tolls_amount",
    "improvement_surcharge",
    "total_amount",
    "congestion_surcharge",
    "airport_fee",
    "duration_minutes",
    "average_speed_mph",
    "revenue_per_mile",
    "is_airport_trip",
    "quality_status",
    "quality_reasons",
    "source_file",
    "ingested_at",
)
_STAGING_COLUMNS = (*_VALIDATED_INPUT_COLUMNS, "service", "source_year", "source_month")


class DuckDBLoadError(RuntimeError):
    """Raised when validated data cannot be loaded into DuckDB."""


@dataclass(frozen=True)
class DuckDBLoadResult:
    duckdb_path: Path
    loaded_rows: int
    zone_rows: int


def load_validated_to_duckdb(
    *,
    year: int,
    month: int,
    service: str,
    data_dir: Path | None = None,
    duckdb_path: Path | None = None,
    validated_path: Path | None = None,
) -> DuckDBLoadResult:
    """Replace one validated service/month partition in persisted DuckDB staging."""
    validate_trip_request(year, month, service)
    resolved_data_dir = (data_dir or get_data_dir()).expanduser().resolve()
    database = (duckdb_path or get_duckdb_path()).expanduser().resolve()
    trips = (
        validated_path.expanduser().resolve()
        if validated_path
        else validated_trip_path(resolved_data_dir, year, month, service)
    )
    zones = zone_lookup_path(resolved_data_dir)
    if not trips.is_file():
        raise DuckDBLoadError(
            f"Validated Parquet does not exist: {trips}. Run validation before loading DuckDB."
        )
    if not zones.is_file():
        raise DuckDBLoadError(f"Taxi zone lookup does not exist: {zones}")

    database.parent.mkdir(parents=True, exist_ok=True)
    trip_literal = _sql_string(trips.as_posix())
    zone_literal = _sql_string(zones.as_posix())
    service_literal = _sql_string(service)
    source_columns = ",\n            ".join(
        _quote_identifier(column) for column in _VALIDATED_INPUT_COLUMNS
    )
    target_columns = ", ".join(_quote_identifier(column) for column in _STAGING_COLUMNS)
    staged_select = f"""
        select
            {source_columns},
            {service_literal}::varchar as service,
            {year}::integer as source_year,
            {month}::integer as source_month
        from read_parquet({trip_literal}, hive_partitioning = false)
    """
    with duckdb.connect(str(database)) as connection:
        _validate_input_schema(connection, trips)
        transaction_started = False
        try:
            connection.execute("begin transaction")
            transaction_started = True
            connection.execute("create schema if not exists staging")
            connection.execute(
                f"""
                create or replace table staging.taxi_zones as
                select
                    try_cast(LocationID as integer) as location_id,
                    cast(Borough as varchar) as borough,
                    cast(Zone as varchar) as zone_name,
                    cast(service_zone as varchar) as service_zone
                from read_csv_auto({zone_literal}, header = true)
                where try_cast(LocationID as integer) is not null
                """
            )
            connection.execute(
                f"""
                create table if not exists staging.yellow_trips as
                select * from ({staged_select}) where false
                """
            )
            _validate_staging_schema(connection, trips)
            connection.execute(
                """
                delete from staging.yellow_trips
                where service = ? and source_year = ? and source_month = ?
                """,
                [service, year, month],
            )
            connection.execute(
                f"insert into staging.yellow_trips ({target_columns}) {staged_select}"
            )
            loaded_rows = connection.execute(
                """
                select count(*)
                from staging.yellow_trips
                where service = ? and source_year = ? and source_month = ?
                """,
                [service, year, month],
            ).fetchone()[0]
            zone_rows = connection.execute("select count(*) from staging.taxi_zones").fetchone()[0]
            connection.execute("commit")
            transaction_started = False
        except Exception as error:
            if transaction_started:
                try:
                    connection.execute("rollback")
                except Exception as rollback_error:
                    error.add_note(
                        "Rollback also failed after the load error: "
                        f"{type(rollback_error).__name__}: {rollback_error}"
                    )
            if isinstance(error, DuckDBLoadError):
                raise
            raise DuckDBLoadError(
                f"Unable to load validated Parquet {trips.name} into DuckDB"
            ) from error

    return DuckDBLoadResult(
        duckdb_path=database,
        loaded_rows=int(loaded_rows),
        zone_rows=int(zone_rows),
    )


def _validate_input_schema(connection: duckdb.DuckDBPyConnection, trips: Path) -> None:
    try:
        description = connection.execute(
            "describe select * from read_parquet(?, hive_partitioning = false)",
            [trips.as_posix()],
        ).fetchall()
    except duckdb.Error as error:
        raise DuckDBLoadError(
            f"Unable to inspect validated Parquet schema for {trips.name}"
        ) from error

    names = [column[0] for column in description]
    hash_fields = [
        name
        for name in names
        if name == "stable_record_hash" or name.startswith("stable_record_hash_")
    ]
    if not hash_fields:
        _raise_schema_error(
            connection,
            trips,
            "required stable_record_hash field is missing; expected VARCHAR",
        )
    if hash_fields != ["stable_record_hash"]:
        _raise_schema_error(
            connection,
            trips,
            f"stable_record_hash field is ambiguous: {hash_fields}",
        )

    hash_type = next(column[1] for column in description if column[0] == "stable_record_hash")
    if hash_type.upper() != "VARCHAR":
        _raise_schema_error(
            connection,
            trips,
            f"stable_record_hash expected VARCHAR, got {hash_type}",
        )

    expected = set(_VALIDATED_INPUT_COLUMNS)
    actual = set(names)
    if len(names) != len(_VALIDATED_INPUT_COLUMNS) or actual != expected:
        missing = sorted(expected - actual)
        unexpected = sorted(actual - expected)
        _raise_schema_error(
            connection,
            trips,
            f"validated input columns do not match the loader contract; "
            f"missing={missing}, unexpected={unexpected}",
        )


def _validate_staging_schema(connection: duckdb.DuckDBPyConnection, trips: Path) -> None:
    description = connection.execute("describe select * from staging.yellow_trips").fetchall()
    names = [column[0] for column in description]
    if len(names) != len(_STAGING_COLUMNS) or set(names) != set(_STAGING_COLUMNS):
        _raise_schema_error(
            connection,
            trips,
            "staging.yellow_trips columns do not match the loader contract",
        )
    hash_type = next(column[1] for column in description if column[0] == "stable_record_hash")
    if hash_type.upper() != "VARCHAR":
        _raise_schema_error(
            connection,
            trips,
            f"staging stable_record_hash expected VARCHAR, got {hash_type}",
        )


def _raise_schema_error(
    connection: duckdb.DuckDBPyConnection,
    trips: Path,
    detail: str,
) -> None:
    message = f"Invalid validated Parquet schema in {trips.name}: {detail}"
    try:
        connection.execute("select error(?)", [message])
    except duckdb.Error as error:
        raise DuckDBLoadError(message) from error
    raise DuckDBLoadError(message)


def _sql_string(value: str) -> str:
    return f"'{value.replace("'", "''")}'"


def _quote_identifier(value: str) -> str:
    return '"' + value.replace('"', '""') + '"'


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Load validated trips into persisted DuckDB.")
    parser.add_argument("--year", type=int, required=True)
    parser.add_argument("--month", type=int, required=True)
    parser.add_argument("--service", choices=("yellow",), default="yellow")
    return parser


def main(argv: list[str] | None = None) -> int:
    arguments = build_parser().parse_args(argv)
    result = load_validated_to_duckdb(
        year=arguments.year,
        month=arguments.month,
        service=arguments.service,
    )
    print(
        f"Loaded {result.loaded_rows} trip row(s) and {result.zone_rows} zone row(s) "
        f"into {result.duckdb_path}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

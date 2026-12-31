from __future__ import annotations

import json
from collections.abc import Callable
from datetime import datetime, timedelta
from pathlib import Path

import duckdb
import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from urban_mobility.config import get_duckdb_path
from urban_mobility.download import trip_data_path, zone_lookup_path
from urban_mobility.load_duckdb import DuckDBLoadError, load_validated_to_duckdb
from urban_mobility.validate import validate_trip_data


def base_trip() -> dict[str, object]:
    return {
        "VendorID": 1,
        "tpep_pickup_datetime": datetime(2026, 1, 1, 8, 0),
        "tpep_dropoff_datetime": datetime(2026, 1, 1, 8, 30),
        "passenger_count": 1,
        "trip_distance": 3.0,
        "RatecodeID": 1,
        "store_and_fwd_flag": "N",
        "PULocationID": 1,
        "DOLocationID": 2,
        "payment_type": 1,
        "fare_amount": 18.0,
        "extra": 1.0,
        "mta_tax": 0.5,
        "tip_amount": 3.0,
        "tolls_amount": 0.0,
        "improvement_surcharge": 1.0,
        "total_amount": 23.5,
        "congestion_surcharge": 0.0,
        "Airport_fee": 0.0,
    }


def write_fixture(
    data_dir: Path,
    rows: list[dict[str, object]],
    *,
    year: int = 2026,
    month: int = 1,
) -> Path:
    source = trip_data_path(data_dir, year, month, "yellow", sample=True, sample_rows=1000)
    source.parent.mkdir(parents=True, exist_ok=True)
    pq.write_table(pa.Table.from_pylist(rows), source)

    zones = zone_lookup_path(data_dir)
    zones.parent.mkdir(parents=True, exist_ok=True)
    zones.write_text(
        "LocationID,Borough,Zone,service_zone\n"
        "1,Manhattan,Alpha,Yellow Zone\n"
        "2,Queens,Beta,Boro Zone\n"
        "132,Queens,JFK Airport,Airports\n"
        "138,Queens,LaGuardia Airport,Airports\n",
        encoding="utf-8",
    )
    return source


def write_incompatible_replacement(source: Path, destination: Path) -> Path:
    table = pq.ParquetFile(source).read()
    hash_index = table.schema.get_field_index("stable_record_hash")
    assert hash_index >= 0
    incompatible_hashes = pa.array(
        [{"hash": f"incompatible-{index}"} for index in range(table.num_rows)],
        type=pa.struct([("hash", pa.string())]),
    )
    incompatible = table.set_column(hash_index, "stable_record_hash", incompatible_hashes)
    assert incompatible.num_rows == table.num_rows
    assert incompatible.num_columns == table.num_columns
    assert incompatible.column_names == table.column_names
    assert incompatible.schema.field("stable_record_hash").type == pa.struct(
        [("hash", pa.string())]
    )
    pq.write_table(incompatible, destination)
    replacement_schema = pq.read_schema(destination)
    assert replacement_schema.names == table.column_names
    assert replacement_schema.field("stable_record_hash").type == incompatible_hashes.type
    assert pq.ParquetFile(destination).metadata.num_rows == table.num_rows
    return destination


def write_schema_variant(source: Path, destination: Path, variant: str) -> Path:
    table = pq.ParquetFile(source).read()
    hash_index = table.schema.get_field_index("stable_record_hash")
    assert hash_index >= 0

    if variant == "same-width-struct":
        return write_incompatible_replacement(source, destination)
    if variant == "missing-hash":
        table = table.remove_column(hash_index)
    elif variant == "integer-hash":
        values = pa.array([index for index in range(table.num_rows)], type=pa.int64())
        table = table.set_column(hash_index, "stable_record_hash", values)
    elif variant == "binary-hash":
        values = pa.array([b"incompatible" for _ in range(table.num_rows)], type=pa.binary())
        table = table.set_column(hash_index, "stable_record_hash", values)
    elif variant == "empty-struct-hash":
        table = table.slice(0, 0)
        values = pa.array([], type=pa.struct([("hash", pa.string())]))
        table = table.set_column(hash_index, "stable_record_hash", values)
    elif variant == "ambiguous-hash":
        values = pa.array([f"second-{index}" for index in range(table.num_rows)])
        table = table.add_column(hash_index + 1, "stable_record_hash", values)
    elif variant == "historical-hive-columns":
        table = table.append_column("service", pa.array(["yellow"] * table.num_rows))
        table = table.append_column("year", pa.array([2026] * table.num_rows, type=pa.int64()))
        table = table.append_column("month", pa.array([1] * table.num_rows, type=pa.int64()))
    elif variant == "reordered-columns":
        names = table.column_names
        names[4], names[5] = names[5], names[4]
        table = table.select(names)
    else:
        raise AssertionError(f"Unknown schema variant: {variant}")

    pq.write_table(table, destination)
    return destination


def write_duplicate_trip_ids(source: Path, destination: Path) -> Path:
    table = pq.ParquetFile(source).read()
    assert table.num_rows >= 2
    duplicate_id = table.column("trip_id")[0].as_py()
    replacement_ids = pa.array([duplicate_id] * table.num_rows, type=pa.string())
    table = table.set_column(table.schema.get_field_index("trip_id"), "trip_id", replacement_ids)
    pq.write_table(table, destination)
    return destination


@pytest.mark.parametrize(
    ("variant", "expected_detail", "expected_rows"),
    [
        ("same-width-struct", "stable_record_hash", 1),
        ("missing-hash", "stable_record_hash", 1),
        ("integer-hash", "VARCHAR", 1),
        ("binary-hash", "VARCHAR", 1),
        ("empty-struct-hash", "STRUCT", 0),
        ("ambiguous-hash", "ambiguous", 1),
        ("historical-hive-columns", "unexpected", 1),
    ],
)
def test_duckdb_loader_rejects_incompatible_schema_before_mutation(
    tmp_path: Path,
    variant: str,
    expected_detail: str,
    expected_rows: int,
) -> None:
    source = write_fixture(tmp_path, [base_trip()])
    validation = validate_trip_data(
        year=2026,
        month=1,
        service="yellow",
        data_dir=tmp_path,
        input_path=source,
    )
    database = tmp_path / "processed" / "schema-contract.duckdb"
    valid_load = load_validated_to_duckdb(
        year=2026,
        month=1,
        service="yellow",
        data_dir=tmp_path,
        duckdb_path=database,
        validated_path=validation.validated_path,
    )
    assert valid_load.loaded_rows == 1

    with duckdb.connect(str(database), read_only=True) as connection:
        baseline_trip = read_partition_snapshot(connection, year=2026, month=1)
        baseline_zones = connection.execute(
            "select * from staging.taxi_zones order by location_id"
        ).fetchall()
        baseline_tables = connection.execute(
            "select table_name from information_schema.tables "
            "where table_schema = 'staging' order by table_name"
        ).fetchall()
        baseline_columns = connection.execute(
            "select table_name, column_name, data_type from information_schema.columns "
            "where table_schema = 'staging' order by table_name, ordinal_position"
        ).fetchall()

    invalid_path = write_schema_variant(
        validation.validated_path,
        tmp_path / f"invalid-{variant}.parquet",
        variant,
    )
    physical_schema = pq.read_schema(invalid_path)
    assert pq.ParquetFile(invalid_path).metadata.num_rows == expected_rows
    if variant == "same-width-struct":
        source_schema = pq.read_schema(validation.validated_path)
        assert physical_schema.names == source_schema.names
        assert len(physical_schema) == len(source_schema)
        assert physical_schema.field("stable_record_hash").type == pa.struct(
            [("hash", pa.string())]
        )
    elif variant == "historical-hive-columns":
        source_schema = pq.read_schema(validation.validated_path)
        assert physical_schema.names == [*source_schema.names, "service", "year", "month"]
        assert len(physical_schema) == 33
    with pytest.raises(DuckDBLoadError) as failure:
        load_validated_to_duckdb(
            year=2026,
            month=1,
            service="yellow",
            data_dir=tmp_path,
            duckdb_path=database,
            validated_path=invalid_path,
        )
    assert isinstance(failure.value.__cause__, duckdb.Error)
    assert expected_detail.casefold() in str(failure.value).casefold()

    with duckdb.connect(str(database), read_only=True) as connection:
        assert read_partition_snapshot(connection, year=2026, month=1) == baseline_trip
        assert (
            connection.execute("select * from staging.taxi_zones order by location_id").fetchall()
            == baseline_zones
        )
        assert (
            connection.execute(
                "select table_name from information_schema.tables "
                "where table_schema = 'staging' order by table_name"
            ).fetchall()
            == baseline_tables
        )
        assert (
            connection.execute(
                "select table_name, column_name, data_type from information_schema.columns "
                "where table_schema = 'staging' order by table_name, ordinal_position"
            ).fetchall()
            == baseline_columns
        )


def test_duckdb_loader_maps_reordered_input_columns_by_name(tmp_path: Path) -> None:
    source = write_fixture(tmp_path, [base_trip()])
    validation = validate_trip_data(
        year=2026,
        month=1,
        service="yellow",
        data_dir=tmp_path,
        input_path=source,
    )
    table = pq.ParquetFile(validation.validated_path).read()
    names = table.column_names
    names[6], names[7] = names[7], names[6]
    reordered = table.select(names)
    reordered_path = tmp_path / "reordered-valid.parquet"
    pq.write_table(reordered, reordered_path)
    assert pq.read_schema(reordered_path).names == names
    assert names != table.column_names

    result = load_validated_to_duckdb(
        year=2026,
        month=1,
        service="yellow",
        data_dir=tmp_path,
        duckdb_path=tmp_path / "processed" / "reordered.duckdb",
        validated_path=reordered_path,
    )
    assert result.loaded_rows == 1
    with duckdb.connect(str(result.duckdb_path), read_only=True) as connection:
        assert connection.execute(
            "select trip_distance, fare_amount, stable_record_hash from staging.yellow_trips"
        ).fetchone() == (
            3.0,
            18.0,
            pq.read_table(validation.validated_path)["stable_record_hash"][0].as_py(),
        )


def test_duckdb_loader_rejects_invalid_first_load_without_creating_staging(
    tmp_path: Path,
) -> None:
    source = write_fixture(tmp_path, [base_trip()])
    validation = validate_trip_data(
        year=2026,
        month=1,
        service="yellow",
        data_dir=tmp_path,
        input_path=source,
    )
    invalid_path = write_schema_variant(
        validation.validated_path,
        tmp_path / "invalid-first-load.parquet",
        "same-width-struct",
    )
    database = tmp_path / "processed" / "first-load.duckdb"

    with pytest.raises(DuckDBLoadError, match="stable_record_hash") as failure:
        load_validated_to_duckdb(
            year=2026,
            month=1,
            service="yellow",
            data_dir=tmp_path,
            duckdb_path=database,
            validated_path=invalid_path,
        )
    assert isinstance(failure.value.__cause__, duckdb.Error)
    with duckdb.connect(str(database), read_only=True) as connection:
        assert (
            connection.execute(
                "select schema_name from information_schema.schemata where schema_name = 'staging'"
            ).fetchall()
            == []
        )
        assert (
            connection.execute(
                "select table_name from information_schema.tables where table_schema = 'main'"
            ).fetchall()
            == []
        )


def read_partition_snapshot(
    connection: duckdb.DuckDBPyConnection,
    *,
    year: int,
    month: int,
) -> list[tuple[object, ...]]:
    return connection.execute(
        """
        select
            trip_id,
            stable_record_hash,
            pickup_datetime,
            dropoff_datetime,
            trip_distance,
            fare_amount,
            tip_amount,
            total_amount
        from staging.yellow_trips
        where service = 'yellow' and source_year = ? and source_month = ?
        order by trip_id
        """,
        [year, month],
    ).fetchall()


def read_parquet_trip_snapshot(path: Path) -> list[tuple[object, ...]]:
    table = pq.read_table(path)
    fields = (
        "trip_id",
        "stable_record_hash",
        "pickup_datetime",
        "dropoff_datetime",
        "trip_distance",
        "fare_amount",
        "tip_amount",
        "total_amount",
    )
    return sorted(
        (tuple(row[field] for field in fields) for row in table.to_pylist()),
        key=lambda row: row[0],
    )


def test_duckdb_path_defaults_under_data_dir(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv("DUCKDB_PATH", raising=False)

    assert get_duckdb_path() == tmp_path / "processed" / "urban_mobility.duckdb"

    configured = tmp_path / "warehouse" / "mobility.duckdb"
    monkeypatch.setenv("DUCKDB_PATH", str(configured))
    assert get_duckdb_path() == configured


@pytest.mark.parametrize(
    ("mutate", "reason"),
    [
        (lambda row: row.update(tpep_pickup_datetime=None), "missing_pickup_datetime"),
        (lambda row: row.update(tpep_dropoff_datetime=None), "missing_dropoff_datetime"),
        (
            lambda row: row.update(
                tpep_dropoff_datetime=row["tpep_pickup_datetime"] - timedelta(minutes=1)
            ),
            "pickup_after_dropoff",
        ),
        (
            lambda row: row.update(
                tpep_dropoff_datetime=row["tpep_pickup_datetime"] + timedelta(hours=25)
            ),
            "duration_out_of_range",
        ),
        (lambda row: row.update(trip_distance=-1.0), "negative_trip_distance"),
        (lambda row: row.update(fare_amount=-1.0), "negative_fare_amount"),
        (lambda row: row.update(total_amount=-1.0), "negative_total_amount"),
        (lambda row: row.update(passenger_count=-1), "negative_passenger_count"),
        (lambda row: row.update(PULocationID=999), "invalid_pickup_zone"),
        (lambda row: row.update(DOLocationID=999), "invalid_dropoff_zone"),
        (
            lambda row: row.update(
                tpep_dropoff_datetime=row["tpep_pickup_datetime"] + timedelta(minutes=1),
                trip_distance=10.0,
            ),
            "unreasonable_average_speed",
        ),
    ],
)
def test_validation_rejects_required_rule_failures(
    tmp_path: Path,
    mutate: Callable[[dict[str, object]], None],
    reason: str,
) -> None:
    row = base_trip()
    mutate(row)
    source = write_fixture(tmp_path, [row])

    result = validate_trip_data(
        year=2026,
        month=1,
        service="yellow",
        data_dir=tmp_path,
        input_path=source,
    )

    assert result.summary["status_counts"]["rejected"] == 1
    rejected = pq.read_table(result.rejected_path)
    assert reason in rejected.column("quality_reasons")[0].as_py()


def test_validation_writes_classified_outputs_and_summary(tmp_path: Path) -> None:
    valid = base_trip()
    duplicate = valid.copy()
    invalid = base_trip()
    invalid["tpep_pickup_datetime"] = datetime(2026, 1, 2, 8, 0)
    invalid["tpep_dropoff_datetime"] = datetime(2026, 1, 2, 8, 30)
    invalid["fare_amount"] = -1.0
    source = write_fixture(tmp_path, [valid, duplicate, invalid])

    result = validate_trip_data(
        year=2026,
        month=1,
        service="yellow",
        data_dir=tmp_path,
        input_path=source,
    )

    assert result.summary["status_counts"] == {"valid": 1, "warning": 1, "rejected": 1}
    assert result.summary["rule_counts"]["duplicate_record"] == 1
    assert result.validated_path.parent == result.rejected_path.parent
    assert result.validated_path.name == "validated.parquet"
    assert result.rejected_path.name == "rejected.parquet"
    assert "publications" in result.validated_path.parts

    validated = pq.read_table(result.validated_path)
    assert validated.num_rows == 2
    assert sorted(validated.column("quality_status").to_pylist()) == ["valid", "warning"]
    assert len(set(validated.column("trip_id").to_pylist())) == 2
    assert len(set(validated.column("stable_record_hash").to_pylist())) == 1

    rejected = pq.read_table(result.rejected_path)
    assert rejected.num_rows == 1
    assert rejected.column("quality_status")[0].as_py() == "rejected"

    saved_summary = json.loads(result.summary_path.read_text(encoding="utf-8"))
    assert saved_summary["total_rows"] == 3
    assert saved_summary["outputs"]["validated"] == str(result.validated_path)


def test_zero_duration_with_positive_distance_is_warning(tmp_path: Path) -> None:
    row = base_trip()
    row["tpep_dropoff_datetime"] = row["tpep_pickup_datetime"]
    source = write_fixture(tmp_path, [row])

    result = validate_trip_data(
        year=2026,
        month=1,
        service="yellow",
        data_dir=tmp_path,
        input_path=source,
    )

    assert result.summary["status_counts"]["warning"] == 1
    validated = pq.read_table(result.validated_path)
    assert validated.column("quality_status")[0].as_py() == "warning"
    assert "zero_duration_positive_distance" in validated.column("quality_reasons")[0].as_py()


def test_duckdb_load_is_idempotent_for_service_month(tmp_path: Path) -> None:
    source = write_fixture(tmp_path, [base_trip()])
    validation = validate_trip_data(
        year=2026,
        month=1,
        service="yellow",
        data_dir=tmp_path,
        input_path=source,
    )
    database = tmp_path / "processed" / "test.duckdb"

    first = load_validated_to_duckdb(
        year=2026,
        month=1,
        service="yellow",
        data_dir=tmp_path,
        duckdb_path=database,
        validated_path=validation.validated_path,
    )
    second = load_validated_to_duckdb(
        year=2026,
        month=1,
        service="yellow",
        data_dir=tmp_path,
        duckdb_path=database,
        validated_path=validation.validated_path,
    )

    assert first.loaded_rows == 1
    assert second.loaded_rows == 1
    with duckdb.connect(str(database), read_only=True) as connection:
        trip_count = connection.execute("select count(*) from staging.yellow_trips").fetchone()
        distinct_trip_ids = connection.execute(
            "select count(distinct trip_id) from staging.yellow_trips"
        ).fetchone()
        zone_count = connection.execute("select count(*) from staging.taxi_zones").fetchone()
        month_count = connection.execute(
            """
            select count(*)
            from staging.yellow_trips
            where service = 'yellow' and source_year = 2026 and source_month = 1
            """
        ).fetchone()

    assert trip_count == (1,)
    assert distinct_trip_ids == (1,)
    assert zone_count == (4,)
    assert month_count == (1,)


def test_duckdb_partition_replacement_rolls_back_failed_sql_and_retries(
    tmp_path: Path,
) -> None:
    january_baseline = [
        base_trip(),
        {
            **base_trip(),
            "VendorID": 2,
            "tpep_pickup_datetime": datetime(2026, 1, 2, 9, 0),
            "tpep_dropoff_datetime": datetime(2026, 1, 2, 9, 45),
            "PULocationID": 2,
            "DOLocationID": 1,
            "fare_amount": 22.0,
            "tip_amount": 4.0,
            "total_amount": 28.5,
        },
    ]
    february_rows = [
        {
            **base_trip(),
            "VendorID": 3,
            "tpep_pickup_datetime": datetime(2026, 2, 1, 10, 0),
            "tpep_dropoff_datetime": datetime(2026, 2, 1, 10, 30),
        }
    ]
    replacement_rows = [
        {
            **base_trip(),
            "VendorID": 4,
            "tpep_pickup_datetime": datetime(2026, 1, 10, 11, 0),
            "tpep_dropoff_datetime": datetime(2026, 1, 10, 11, 20),
            "fare_amount": 14.0,
            "tip_amount": 2.0,
            "total_amount": 18.5,
        },
        {
            **base_trip(),
            "VendorID": 5,
            "tpep_pickup_datetime": datetime(2026, 1, 11, 12, 0),
            "tpep_dropoff_datetime": datetime(2026, 1, 11, 12, 50),
            "PULocationID": 2,
            "DOLocationID": 1,
            "fare_amount": 25.0,
            "tip_amount": 5.0,
            "total_amount": 32.5,
        },
    ]

    january_source = write_fixture(tmp_path, january_baseline, month=1)
    january_validation = validate_trip_data(
        year=2026,
        month=1,
        service="yellow",
        data_dir=tmp_path,
        input_path=january_source,
    )
    february_source = write_fixture(tmp_path, february_rows, month=2)
    february_validation = validate_trip_data(
        year=2026,
        month=2,
        service="yellow",
        data_dir=tmp_path,
        input_path=february_source,
    )
    assert january_validation.summary["status_counts"] == {"valid": 2, "warning": 0, "rejected": 0}
    assert february_validation.summary["status_counts"] == {"valid": 1, "warning": 0, "rejected": 0}

    database = tmp_path / "processed" / "rollback-evidence.duckdb"
    load_validated_to_duckdb(
        year=2026,
        month=1,
        service="yellow",
        data_dir=tmp_path,
        duckdb_path=database,
        validated_path=january_validation.validated_path,
    )
    load_validated_to_duckdb(
        year=2026,
        month=2,
        service="yellow",
        data_dir=tmp_path,
        duckdb_path=database,
        validated_path=february_validation.validated_path,
    )
    replacement_source = write_fixture(tmp_path, replacement_rows, month=1)
    replacement_validation = validate_trip_data(
        year=2026,
        month=1,
        service="yellow",
        data_dir=tmp_path,
        input_path=replacement_source,
    )

    with duckdb.connect(str(database), read_only=True) as connection:
        baseline_january = read_partition_snapshot(connection, year=2026, month=1)
        baseline_february = read_partition_snapshot(connection, year=2026, month=2)
        baseline_zones = connection.execute(
            "select * from staging.taxi_zones order by location_id"
        ).fetchall()
        baseline_tables = connection.execute(
            """
            select table_name
            from information_schema.tables
            where table_schema = 'staging'
            order by table_name
            """
        ).fetchall()
        baseline_columns = connection.execute(
            """
            select table_name, column_name, data_type
            from information_schema.columns
            where table_schema = 'staging'
            order by table_name, ordinal_position
            """
        ).fetchall()
        baseline_counts = connection.execute(
            """
            select count(*), count(distinct trip_id), count(distinct stable_record_hash)
            from staging.yellow_trips
            """
        ).fetchone()

    with duckdb.connect(str(database)) as connection:
        connection.execute(
            "create unique index rollback_unique_trip_id on staging.yellow_trips (trip_id)"
        )

    invalid_replacement = write_duplicate_trip_ids(
        replacement_validation.validated_path,
        tmp_path / "duplicate-trip-ids.parquet",
    )
    source_schema = pq.read_schema(replacement_validation.validated_path)
    invalid_schema = pq.read_schema(invalid_replacement)
    assert invalid_schema.names == source_schema.names
    assert invalid_schema.field("stable_record_hash").type == pa.string()
    assert pq.ParquetFile(invalid_replacement).metadata.num_rows == 2
    assert len(pq.read_table(invalid_replacement)["trip_id"].unique()) == 1

    with pytest.raises(DuckDBLoadError) as failure:
        load_validated_to_duckdb(
            year=2026,
            month=1,
            service="yellow",
            data_dir=tmp_path,
            duckdb_path=database,
            validated_path=invalid_replacement,
        )
    assert isinstance(failure.value.__cause__, duckdb.Error)
    assert "duplicate key" in str(failure.value.__cause__).casefold()

    with duckdb.connect(str(database), read_only=True) as connection:
        assert read_partition_snapshot(connection, year=2026, month=1) == baseline_january
        assert read_partition_snapshot(connection, year=2026, month=2) == baseline_february
        assert (
            connection.execute("select * from staging.taxi_zones order by location_id").fetchall()
            == baseline_zones
        )
        assert (
            connection.execute(
                "select table_name from information_schema.tables where table_schema = 'staging' "
                "order by table_name"
            ).fetchall()
            == baseline_tables
        )
        assert (
            connection.execute(
                """
            select table_name, column_name, data_type
            from information_schema.columns
            where table_schema = 'staging'
            order by table_name, ordinal_position
                """
            ).fetchall()
            == baseline_columns
        )
        assert (
            connection.execute(
                """
            select count(*), count(distinct trip_id), count(distinct stable_record_hash)
            from staging.yellow_trips
                """
            ).fetchone()
            == baseline_counts
        )
        assert connection.execute(
            "select index_name from duckdb_indexes() where index_name = 'rollback_unique_trip_id'"
        ).fetchall() == [("rollback_unique_trip_id",)]

    retry = load_validated_to_duckdb(
        year=2026,
        month=1,
        service="yellow",
        data_dir=tmp_path,
        duckdb_path=database,
        validated_path=replacement_validation.validated_path,
    )
    with duckdb.connect(str(database), read_only=True) as connection:
        assert retry.loaded_rows == 2
        assert retry.zone_rows == 4
        assert read_partition_snapshot(connection, year=2026, month=1) == (
            read_parquet_trip_snapshot(replacement_validation.validated_path)
        )
        assert read_partition_snapshot(connection, year=2026, month=2) == baseline_february
        assert connection.execute(
            """
            select count(*)
            from (
                select service, source_year, source_month
                from staging.yellow_trips
                where service = 'yellow' and source_year = 2026 and source_month = 1
                group by service, source_year, source_month
            )
            """
        ).fetchone() == (1,)
        assert connection.execute(
            """
            select count(*), count(distinct trip_id), count(distinct stable_record_hash)
            from staging.yellow_trips
            """
        ).fetchone() == (3, 3, 3)

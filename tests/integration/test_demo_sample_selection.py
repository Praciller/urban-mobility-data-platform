"""Check that a stale, earlier-sorting sample never reaches the demo database."""

import subprocess
from pathlib import Path

import duckdb

from scripts.run_demo import run_demo
from urban_mobility.download import trip_data_path


def test_demo_uses_one_sample_for_profile_validation_and_load(tmp_path: Path) -> None:
    stale = trip_data_path(tmp_path, 2026, 1, "yellow", sample=True, sample_rows=1000)
    stale.parent.mkdir(parents=True, exist_ok=True)
    stale.write_bytes(b"this unrelated sample must never be opened")
    database = tmp_path / "sample.duckdb"

    def run_local_stages(command: list[str], **kwargs: object) -> subprocess.CompletedProcess:
        if Path(command[0]).stem == "dbt":
            return subprocess.CompletedProcess(command, 0)
        return subprocess.run(command, **kwargs)

    run_demo(
        data_dir=tmp_path,
        duckdb_path=database,
        year=2026,
        month=1,
        service="yellow",
        sample_rows=2000,
        command_runner=run_local_stages,
    )
    with duckdb.connect(str(database), read_only=True) as db:
        assert db.execute("select count(*) from staging.yellow_trips").fetchone() == (2,)

# Licensed to the Apache Software Foundation (ASF) under one
# or more contributor license agreements.  See the NOTICE file
# distributed with this work for additional information
# regarding copyright ownership.  The ASF licenses this file
# to you under the Apache License, Version 2.0 (the
# "License"); you may not use this file except in compliance
# with the License.  You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing,
# software distributed under the License is distributed on an
# "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
# KIND, either express or implied.  See the License for the
# specific language governing permissions and limitations
# under the License.

"""Unit tests for path sandboxing, symlink defenses, URI policy, and SQL guards."""

from __future__ import annotations

import json
from pathlib import Path

import pyarrow as pa
import pytest

from tsfile_mcp.security import (
    SecurityError,
    SecurityPolicy,
    serialize_bounded_json,
)
from tsfile_mcp.sql_engine import execute_readonly_sql, validate_readonly_sql


def test_root_sandbox_allows_relative_and_inside_paths(tmp_path: Path) -> None:
    root = tmp_path / "lake"
    sub = root / "2026"
    sub.mkdir(parents=True)
    f = sub / "part1.tsfile"
    f.write_bytes(b"TsFile")

    policy = SecurityPolicy(root_dir=root, allow_remote=False)
    assert Path(policy.validate_target("2026/part1.tsfile")) == f.resolve()
    assert Path(policy.validate_target(str(f))) == f.resolve()


def test_root_sandbox_blocks_traversal_and_absolute_escape(tmp_path: Path) -> None:
    root = tmp_path / "lake"
    root.mkdir()
    outside = tmp_path / "secret.tsfile"
    outside.write_bytes(b"secret")

    policy = SecurityPolicy(root_dir=root, allow_remote=False)
    with pytest.raises(SecurityError):
        policy.validate_target("../secret.tsfile")
    with pytest.raises(SecurityError):
        policy.validate_target(str(outside))


def test_root_sandbox_blocks_symlink_escape(tmp_path: Path) -> None:
    root = tmp_path / "lake"
    root.mkdir()
    outside = tmp_path / "outside.tsfile"
    outside.write_bytes(b"outside")
    link = root / "evil.tsfile"
    link.symlink_to(outside)

    policy = SecurityPolicy(root_dir=root, allow_remote=False)
    with pytest.raises(SecurityError):
        policy.validate_target("evil.tsfile")
    with pytest.raises(SecurityError):
        policy.validate_target("**/*.tsfile")


def test_remote_uri_policy(tmp_path: Path) -> None:
    denied = SecurityPolicy(root_dir=tmp_path, allow_remote=False)
    with pytest.raises(SecurityError):
        denied.validate_target("s3://bucket/a.tsfile")
    with pytest.raises(SecurityError):
        denied.validate_target("https://example.com/a.tsfile")

    allowed = SecurityPolicy(root_dir=tmp_path, allow_remote=True)
    assert allowed.validate_target("s3://bucket/a.tsfile") == "s3://bucket/a.tsfile"
    assert (
        allowed.validate_target("oss://bucket/a.tsfile") == "oss://bucket/a.tsfile"
    )


def test_serialize_bounded_json_truncates_rows() -> None:
    payload = {
        "rows": [{"time": i, "val": "x" * 100} for i in range(50)],
        "row_count": 50,
        "truncated": False,
    }
    raw = serialize_bounded_json(payload, max_bytes=1024)
    assert len(raw.encode("utf-8")) <= 1024
    parsed = json.loads(raw)
    assert parsed["truncated"] is True
    assert parsed["row_count"] < 50
    assert "hint" in parsed


@pytest.mark.parametrize(
    "bad_sql",
    [
        "",
        "DROP TABLE data",
        "COPY data TO '/tmp/out.csv'",
        "SELECT 1; SELECT 2",
        "WITH t AS (SELECT 1) INSERT INTO data SELECT * FROM t",
        "ATTACH '/tmp/a.db' AS a",
        "PRAGMA version",
        "SET enable_external_access = true",
    ],
)
def test_validate_readonly_sql_rejects_unsafe(bad_sql: str) -> None:
    with pytest.raises(SecurityError):
        validate_readonly_sql(bad_sql)


def test_validate_readonly_sql_accepts_select_and_cte() -> None:
    assert (
        validate_readonly_sql("  SELECT site, avg(temp) FROM data GROUP BY 1; ")
        == "SELECT site, avg(temp) FROM data GROUP BY 1"
    )
    assert validate_readonly_sql(
        "-- note: contains DROP inside comment\n"
        "WITH s AS (SELECT 'DELETE' AS tag, temp FROM data) SELECT * FROM s"
    ).startswith("-- note")


def test_duckdb_external_access_disabled() -> None:
    duckdb = pytest.importorskip("duckdb")
    tbl = pa.table({"time": [1, 2, 3], "temp": [10.0, 20.0, 30.0]})
    cols, rows, truncated = execute_readonly_sql(
        tbl, "SELECT count(*) AS cnt, avg(temp) AS avg_t FROM data", max_rows=10
    )
    assert cols == ["cnt", "avg_t"]
    assert rows == [{"cnt": 3, "avg_t": 20.0}]
    assert truncated is False

    # External file access must be blocked by enable_external_access=false.
    with pytest.raises(duckdb.Error):
        execute_readonly_sql(
            tbl, "SELECT * FROM read_csv('/etc/hosts')", max_rows=10
        )


def test_decimal_values_preserve_exact_precision() -> None:
    pytest.importorskip("duckdb")
    tbl = pa.table({"time": [1], "reading": [9007199254740993]})
    cols, rows, truncated = execute_readonly_sql(
        tbl,
        "SELECT 9007199254740993::DECIMAL(20,0) AS a, "
        "9007199254740992::DECIMAL(20,0) AS b, "
        "SUM(CAST(reading AS DECIMAL(20,0))) AS s, "
        "12.340::DECIMAL(10,3) AS frac "
        "FROM data",
        max_rows=10,
    )
    assert cols == ["a", "b", "s", "frac"]
    assert truncated is False
    assert rows == [
        {
            "a": "9007199254740993",
            "b": "9007199254740992",
            "s": "9007199254740993",
            "frac": "12.340",
        }
    ]
    assert rows[0]["a"] != rows[0]["b"]

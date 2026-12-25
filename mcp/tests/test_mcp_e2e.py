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

"""End-to-end tests of tsfile-mcp against a real tsfile-cli binary."""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

from tsfile_mcp.security import SecurityError, SecurityPolicy
from tsfile_mcp.server import ServerConfig, create_server


def _find_tsfile_cli() -> str | None:
    env_bin = os.environ.get("TSFILE_CLI_BIN")
    if env_bin and os.path.isfile(env_bin) and os.access(env_bin, os.X_OK):
        return env_bin
    return shutil.which("tsfile-cli")


def _write_sample_tsfile(
    cli_bin: str, csv_path: Path, out_tsfile: Path, rows: list[str]
) -> None:
    csv_path.write_text(
        "time,site,temp,flag\n" + "\n".join(rows) + "\n", encoding="utf-8"
    )
    proc = subprocess.run(
        [
            cli_bin,
            "write",
            "--table",
            "sensors",
            "--tag",
            "site",
            "STRING",
            "--field",
            "temp",
            "DOUBLE",
            "--field",
            "flag",
            "BOOLEAN",
            "-i",
            str(csv_path),
            "-o",
            str(out_tsfile),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, f"tsfile-cli write failed: {proc.stderr}"


@pytest.fixture()
def sample_lake(tmp_path: Path) -> tuple[str, Path, Path, Path]:
    cli_bin = _find_tsfile_cli()
    if not cli_bin:
        pytest.skip("Set TSFILE_CLI_BIN or install tsfile-cli on PATH for E2E tests")

    lake = tmp_path / "lake"
    p1_dir = lake / "2026" / "01"
    p2_dir = lake / "2026" / "02"
    p1_dir.mkdir(parents=True)
    p2_dir.mkdir(parents=True)

    f1 = p1_dir / "part1.tsfile"
    f2 = p2_dir / "part2.tsfile"
    _write_sample_tsfile(
        cli_bin,
        tmp_path / "p1.csv",
        f1,
        [
            "100,bj,21.5,true",
            "101,bj,\\N,false",
            "102,sh,25.25,true",
        ],
    )
    _write_sample_tsfile(
        cli_bin,
        tmp_path / "p2.csv",
        f2,
        [
            "200,sh,29.0,true",
            "201,sh,31.5,false",
            "202,bj,19.0,true",
        ],
    )
    return cli_bin, lake, f1, f2


def test_mcp_surface_tools_resources_prompts(
    sample_lake: tuple[str, Path, Path, Path],
) -> None:
    cli_bin, lake, _, _ = sample_lake
    server = create_server(
        ServerConfig(
            cli_bin=cli_bin,
            policy=SecurityPolicy(root_dir=lake, allow_remote=False, max_rows=50),
        )
    )

    tools = asyncio.run(server.list_tools())
    tool_names = {t.name for t in tools}
    assert tool_names == {
        "tsfile_discover",
        "tsfile_meta",
        "tsfile_ls",
        "tsfile_schema",
        "tsfile_stats",
        "tsfile_count",
        "tsfile_analyze",
        "tsfile_preview",
        "tsfile_query",
        "tsfile_sql",
    }
    for tool in tools:
        assert tool.annotations is not None
        dumped = tool.annotations.model_dump(by_alias=True)
        assert dumped["readOnlyHint"] is True
        assert dumped["destructiveHint"] is False

    prompts = asyncio.run(server.list_prompts())
    assert {p.name for p in prompts} == {
        "explore_dataset",
        "diagnose_anomalies",
        "analyze_storage_efficiency",
    }

    resources = asyncio.run(server.list_resources())
    assert any(str(r.uri) == "tsfile://index" for r in resources)


def test_all_tools_and_caching_end_to_end(
    sample_lake: tuple[str, Path, Path, Path],
) -> None:
    cli_bin, lake, f1, _ = sample_lake
    server = create_server(
        ServerConfig(
            cli_bin=cli_bin,
            policy=SecurityPolicy(root_dir=lake, allow_remote=False, max_rows=2),
        )
    )
    backend = server.tsfile_backend  # type: ignore[attr-defined]

    # 1. Discover across nested directory (footer-only meta -r)
    disc = json.loads(backend.discover("."))
    assert disc["count"] == 2
    assert disc["total_discovered"] == 2
    assert all("sensors" in row.get("objects", "") for row in disc["files"])

    # 2. Single-file metadata + cache hit on second call
    m1 = json.loads(backend.meta(str(f1)))
    m2 = json.loads(backend.meta(str(f1)))
    assert m1["cache_hit"] is False
    assert m2["cache_hit"] is True
    assert m1["items"][0]["model"] == "table"

    # 3. ls, schema, stats, count, analyze, preview
    ls_res = json.loads(backend.ls(str(f1)))
    assert ls_res["items"][0]["object"] == "sensors"

    schema_res = json.loads(backend.schema(str(f1), table="sensors"))
    assert len(schema_res["items"]) >= 2

    stats_res = json.loads(backend.stats(str(f1), table="sensors"))
    assert len(stats_res["items"]) >= 1

    count_res = json.loads(backend.count(str(f1), table="sensors"))
    assert len(count_res["items"]) >= 1

    analyze_res = json.loads(backend.analyze(str(f1), by="column"))
    assert len(analyze_res["items"]) >= 1

    preview_res = json.loads(backend.preview(str(f1), limit=3))
    assert len(preview_res["items"]) == 1

    # 4. Bounded query with multi-file pruning + TAG/FIELD pushdown + max_rows cap
    q_res = json.loads(
        backend.query(
            path=".",
            table="sensors",
            tag_filters=[{"column": "site", "op": "eq", "value": "sh"}],
            field_filters=[{"column": "temp", "op": "ge", "value": 25.0}],
            limit=10,  # clamped to server max_rows=2
        )
    )
    assert q_res["row_count"] == 2
    assert q_res["truncated"] is True
    assert "hint" in q_res

    # 5. Arrow IPC -> DuckDB SQL aggregation + Arrow LRU cache hit
    pytest.importorskip("duckdb")
    sql1 = json.loads(
        backend.sql(
            path=str(f1),
            table="sensors",
            sql="SELECT site, count(*) AS cnt, max(temp) AS max_t FROM data GROUP BY site ORDER BY site",
        )
    )
    sql2 = json.loads(
        backend.sql(
            path=str(f1),
            table="sensors",
            sql="SELECT count(*) AS total FROM data WHERE temp IS NOT NULL",
        )
    )
    assert sql1["cache_hit"] is False
    assert sql2["cache_hit"] is True
    assert sql1["rows"] == [
        {"site": "bj", "cnt": 2, "max_t": 21.5},
        {"site": "sh", "cnt": 1, "max_t": 25.25},
    ]
    assert sql2["rows"] == [{"total": 2}]

    # 6. Sandbox guard enforced on real backend
    with pytest.raises(SecurityError):
        backend.meta("/etc/passwd")
    with pytest.raises(SecurityError):
        backend.meta("s3://bucket/data.tsfile")


def test_mcp_protocol_dispatch_tools_resources_prompts(
    sample_lake: tuple[str, Path, Path, Path],
) -> None:
    cli_bin, lake, _, _ = sample_lake
    server = create_server(
        ServerConfig(
            cli_bin=cli_bin,
            policy=SecurityPolicy(root_dir=lake, allow_remote=False, max_rows=20),
        )
    )

    tool_res = asyncio.run(
        server.call_tool("tsfile_discover", {"path": "."})
    )
    # Compatible with both mcp v1 (tuple/list of ContentBlock) and v2 (CallToolResult)
    blocks = getattr(tool_res, "content", tool_res)
    if isinstance(blocks, tuple):
        blocks = blocks[0]
    discovered = json.loads(blocks[0].text)
    assert discovered["count"] == 2

    res_contents = list(asyncio.run(server.read_resource("tsfile://index")))
    index_data = json.loads(res_contents[0].content)
    assert index_data["count"] == 2

    prompt_res = asyncio.run(
        server.get_prompt("explore_dataset", {"path": "."})
    )
    assert len(prompt_res.messages) >= 1


def test_decimal_precision_and_file_replacement_invalidation_e2e(
    sample_lake: tuple[str, Path, Path, Path],
    tmp_path: Path,
) -> None:
    pytest.importorskip("duckdb")
    cli_bin, lake, f1, _ = sample_lake
    backend = create_server(
        ServerConfig(
            cli_bin=cli_bin,
            policy=SecurityPolicy(root_dir=lake, allow_remote=False),
        )
    ).tsfile_backend  # type: ignore[attr-defined]

    # 1. Exact DECIMAL precision preserved in SQL responses.
    dec = json.loads(
        backend.sql(
            path=str(f1),
            table="sensors",
            sql=(
                "SELECT 9007199254740993::DECIMAL(20,0) AS a, "
                "9007199254740992::DECIMAL(20,0) AS b FROM data LIMIT 1"
            ),
        )
    )
    assert dec["rows"] == [
        {"a": "9007199254740993", "b": "9007199254740992"}
    ]

    # 2. Same-size replacement preserving mtime invalidates both stats & SQL caches.
    a = lake / "replace_a.tsfile"
    b = lake / "replace_b.tsfile"
    for target_file, val in [(a, 21.5), (b, 31.5)]:
        _write_sample_tsfile(
            cli_bin, tmp_path / f"{target_file.stem}.csv", target_file, [f"100,bj,{val},true"]
        )
        os.utime(target_file, (1700000000, 1700000000))
    assert a.stat().st_size == b.stat().st_size

    sql_before = json.loads(
        backend.sql(path=str(a), table="sensors", sql="SELECT temp FROM data")
    )
    stats_before = json.loads(backend.stats(path=str(a), table="sensors"))
    assert sql_before["rows"] == [{"temp": 21.5}]
    assert sql_before["cache_hit"] is False
    assert stats_before["cache_hit"] is False

    # Overwrite a with b while preserving mtime and size.
    shutil.copy2(b, a)
    sql_after = json.loads(
        backend.sql(path=str(a), table="sensors", sql="SELECT temp FROM data")
    )
    stats_after = json.loads(backend.stats(path=str(a), table="sensors"))
    assert sql_after["rows"] == [{"temp": 31.5}]
    assert sql_after["cache_hit"] is False
    assert stats_after["cache_hit"] is False
    temp_stat = next(
        row for row in stats_after["items"] if row.get("field") == "temp"
    )
    assert float(temp_stat["max"]) == 31.5

    # 3. cache_enabled=False (--no-cache) never returns cache_hit=True.
    nocache_backend = create_server(
        ServerConfig(
            cli_bin=cli_bin,
            policy=SecurityPolicy(root_dir=lake, allow_remote=False),
            cache_enabled=False,
        )
    ).tsfile_backend  # type: ignore[attr-defined]
    assert json.loads(nocache_backend.meta(str(f1)))["cache_hit"] is False
    assert json.loads(nocache_backend.meta(str(f1)))["cache_hit"] is False
    assert (
        json.loads(
            nocache_backend.sql(
                path=str(f1), table="sensors", sql="SELECT count(*) AS c FROM data"
            )
        )["cache_hit"]
        is False
    )
    assert (
        json.loads(
            nocache_backend.sql(
                path=str(f1), table="sensors", sql="SELECT count(*) AS c FROM data"
            )
        )["cache_hit"]
        is False
    )

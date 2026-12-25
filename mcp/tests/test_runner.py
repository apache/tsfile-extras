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

"""Unit tests for filter argument builder and LRU caches."""

from __future__ import annotations

import os
import shutil
from pathlib import Path

import pyarrow as pa
import pytest

from tsfile_mcp.cache import ArrowTableLRUCache, MetadataLRUCache, file_fingerprint
from tsfile_mcp.cli import build_parser
from tsfile_mcp.runner import build_filter_args


def test_build_filter_args_valid() -> None:
    args = build_filter_args(
        tag_filters=[
            {"column": "site", "op": "eq", "value": "sh"},
            {"column": "rack", "op": "not-null"},
        ],
        tag_match="any",
        field_filters=[
            {"column": "temp", "op": "ge", "value": 25.5},
            {"column": "flag", "op": "eq", "value": True},
        ],
        field_match="all",
    )
    assert args == [
        "--tag-filter",
        "site",
        "eq",
        "sh",
        "--tag-filter",
        "rack",
        "not-null",
        "--tag-match",
        "any",
        "--field-filter",
        "temp",
        "ge",
        "25.5",
        "--field-filter",
        "flag",
        "eq",
        "true",
        "--field-match",
        "all",
    ]


def test_build_filter_args_rejects_invalid_ops() -> None:
    with pytest.raises(ValueError):
        build_filter_args(
            tag_filters=[{"column": "site", "op": "gt", "value": "a"}],
            tag_match="all",
            field_filters=None,
            field_match="all",
        )
    with pytest.raises(ValueError):
        build_filter_args(
            tag_filters=None,
            tag_match="all",
            field_filters=[{"column": "temp", "op": "gt"}],
            field_match="all",
        )


def test_metadata_lru_cache_eviction() -> None:
    cache = MetadataLRUCache(max_entries=2)
    cache.put(("a",), [1])
    cache.put(("b",), [2])
    assert cache.get(("a",)) == (True, [1])
    cache.put(("c",), [3])  # evicts ("b",)
    assert cache.get(("b",)) == (False, None)
    assert cache.get(("a",)) == (True, [1])
    assert cache.get(("c",)) == (True, [3])


def test_arrow_table_lru_cache_budget() -> None:
    # 1 MiB minimum budget; insert two ~600 KiB tables to trigger eviction.
    cache = ArrowTableLRUCache(max_bytes=1024 * 1024)
    t1 = pa.table({"v": pa.array(range(80_000), type=pa.int64())})
    t2 = pa.table({"v": pa.array(range(80_000), type=pa.int64())})
    cache.put(("k1",), t1)
    assert cache.get(("k1",)) is t1
    cache.put(("k2",), t2)
    assert cache.get(("k1",)) is None
    assert cache.get(("k2",)) is t2


def test_file_fingerprint_detects_preserved_mtime_overwrite_and_atomic_swap(
    tmp_path: Path,
) -> None:
    a = tmp_path / "a.tsfile"
    b = tmp_path / "b.tsfile"
    a.write_bytes(b"11111111")
    b.write_bytes(b"22222222")
    os.utime(a, (1700000000, 1700000000))
    os.utime(b, (1700000000, 1700000000))
    assert a.stat().st_size == b.stat().st_size

    fp1 = file_fingerprint(str(a))
    assert fp1 is not None

    # In-place copy preserving mtime (same size, same mtime, same inode -> ctime changes).
    shutil.copy2(b, a)
    fp2 = file_fingerprint(str(a))
    assert fp2 is not None
    assert fp2 != fp1

    # Atomic replace preserving mtime (new inode + new ctime).
    c = tmp_path / "c.tsfile"
    c.write_bytes(b"33333333")
    os.utime(c, (1700000000, 1700000000))
    os.replace(c, a)
    fp3 = file_fingerprint(str(a))
    assert fp3 is not None
    assert fp3 != fp2


def test_cli_parser_supports_no_cache_flag() -> None:
    parser = build_parser()
    assert parser.parse_args([]).no_cache is False
    assert parser.parse_args(["--no-cache"]).no_cache is True

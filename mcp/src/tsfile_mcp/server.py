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

"""FastMCP server exposing read-only Apache TsFile tools, resources, and prompts."""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Any, Literal

try:
    from mcp.server.mcpserver import MCPServer as _McpServerClass
except ImportError:
    from mcp.server.fastmcp import FastMCP as _McpServerClass  # type: ignore[no-redef]
from mcp.types import ToolAnnotations

from .cache import ArrowTableLRUCache, MetadataLRUCache, file_fingerprint
from .runner import (
    ANALYZE_BY_VALUES,
    TsFileCliRunner,
    build_filter_args,
)
from .security import (
    SecurityPolicy,
    clamp_rows,
    is_glob_pattern,
    is_remote_uri,
    serialize_bounded_json,
)
from .sql_engine import execute_readonly_sql


@dataclass
class ServerConfig:
    cli_bin: str
    policy: SecurityPolicy
    timeout_seconds: float = 60.0
    cache_enabled: bool = True
    metadata_cache_entries: int = 256
    arrow_cache_bytes: int = 256 * 1024 * 1024


class TsFileMcpBackend:
    """Stateless-interface facade combining security, caching, and tsfile-cli."""

    def __init__(self, config: ServerConfig) -> None:
        self.config = config
        self.policy = config.policy
        self.runner = TsFileCliRunner(
            cli_bin=config.cli_bin,
            policy=config.policy,
            timeout_seconds=config.timeout_seconds,
        )
        self.meta_cache = MetadataLRUCache(
            max_entries=config.metadata_cache_entries
        )
        self.arrow_cache = ArrowTableLRUCache(
            max_bytes=config.arrow_cache_bytes
        )

    def clear_caches(self) -> None:
        self.meta_cache.clear()
        self.arrow_cache.clear()

    def _is_local_dir(self, target: str) -> bool:
        return (not is_remote_uri(target)) and (not is_glob_pattern(target)) and os.path.isdir(target)

    def _run_cached_ndjson(
        self, cmd: str, target: str, extra_args: list[str]
    ) -> tuple[list[dict[str, Any]], bool]:
        fp = file_fingerprint(target) if self.config.cache_enabled else None
        cache_key = (cmd, target, fp, tuple(extra_args)) if fp is not None else None
        if cache_key is not None:
            hit, cached = self.meta_cache.get(cache_key)
            if hit:
                return cached, True

        cli_args = [cmd, *extra_args, *self.runner.s3_args_for_target(target), target]
        rows = self.runner.run_ndjson(cli_args)
        if cache_key is not None:
            self.meta_cache.put(cache_key, rows)
        return rows, False

    def discover(self, path: str) -> str:
        target = self.policy.validate_target(path)
        extra = ["-f", "ndjson"]
        if self._is_local_dir(target):
            extra.append("-r")
        rows, cache_hit = self._run_cached_ndjson("meta", target, extra)

        validated_rows: list[dict[str, Any]] = []
        for row in rows:
            if "file" in row and isinstance(row["file"], str):
                self.policy.validate_concrete_file(row["file"])
            validated_rows.append(row)

        bounded, truncated = clamp_rows(validated_rows, self.policy.max_rows)
        payload: dict[str, Any] = {
            "files": bounded,
            "count": len(bounded),
            "total_discovered": len(validated_rows),
            "truncated": truncated,
            "cache_hit": cache_hit,
        }
        return serialize_bounded_json(payload, self.policy.max_bytes)

    def meta(self, path: str) -> str:
        target = self.policy.validate_target(path)
        extra = ["-f", "ndjson"]
        if self._is_local_dir(target):
            extra.append("-r")
        rows, cache_hit = self._run_cached_ndjson("meta", target, extra)
        bounded, truncated = clamp_rows(rows, self.policy.max_rows)
        return serialize_bounded_json(
            {"items": bounded, "truncated": truncated, "cache_hit": cache_hit},
            self.policy.max_bytes,
        )

    def ls(self, path: str) -> str:
        target = self.policy.validate_target(path)
        extra = ["-f", "ndjson"]
        if self._is_local_dir(target):
            extra.append("-r")
        rows, cache_hit = self._run_cached_ndjson("ls", target, extra)
        bounded, truncated = clamp_rows(rows, self.policy.max_rows)
        return serialize_bounded_json(
            {"items": bounded, "truncated": truncated, "cache_hit": cache_hit},
            self.policy.max_bytes,
        )

    def schema(
        self,
        path: str,
        table: str | None = None,
        device: str | None = None,
    ) -> str:
        target = self.policy.validate_target(path)
        extra = ["-f", "ndjson"]
        if table:
            extra.extend(["-t", table])
        if device:
            extra.extend(["-d", device])
        rows, cache_hit = self._run_cached_ndjson("schema", target, extra)
        bounded, truncated = clamp_rows(rows, self.policy.max_rows)
        return serialize_bounded_json(
            {"items": bounded, "truncated": truncated, "cache_hit": cache_hit},
            self.policy.max_bytes,
        )

    def stats(
        self,
        path: str,
        table: str | None = None,
        device: str | None = None,
        measurements: list[str] | None = None,
    ) -> str:
        target = self.policy.validate_target(path)
        extra = ["-f", "ndjson"]
        if table:
            extra.extend(["-t", table])
        if device:
            extra.extend(["-d", device])
        for m in measurements or []:
            extra.extend(["-m", m])
        rows, cache_hit = self._run_cached_ndjson("stats", target, extra)
        bounded, truncated = clamp_rows(rows, self.policy.max_rows)
        return serialize_bounded_json(
            {"items": bounded, "truncated": truncated, "cache_hit": cache_hit},
            self.policy.max_bytes,
        )

    def count(
        self,
        path: str,
        table: str | None = None,
        device: str | None = None,
        measurements: list[str] | None = None,
    ) -> str:
        target = self.policy.validate_target(path)
        extra = ["-f", "ndjson"]
        if table:
            extra.extend(["-t", table])
        if device:
            extra.extend(["-d", device])
        for m in measurements or []:
            extra.extend(["-m", m])
        rows, cache_hit = self._run_cached_ndjson("count", target, extra)
        bounded, truncated = clamp_rows(rows, self.policy.max_rows)
        return serialize_bounded_json(
            {"items": bounded, "truncated": truncated, "cache_hit": cache_hit},
            self.policy.max_bytes,
        )

    def analyze(
        self,
        path: str,
        by: str | None = None,
    ) -> str:
        target = self.policy.validate_target(path)
        extra = ["-f", "ndjson"]
        if by is not None:
            if by not in ANALYZE_BY_VALUES:
                raise ValueError(
                    f"Unsupported analyze grouping '{by}'; expected one of "
                    f"{sorted(ANALYZE_BY_VALUES)}"
                )
            extra.extend(["--by", by])
        rows, cache_hit = self._run_cached_ndjson("analyze", target, extra)
        bounded, truncated = clamp_rows(rows, self.policy.max_rows)
        return serialize_bounded_json(
            {"items": bounded, "truncated": truncated, "cache_hit": cache_hit},
            self.policy.max_bytes,
        )

    def preview(
        self,
        path: str,
        table: str | None = None,
        device: str | None = None,
        limit: int = 5,
    ) -> str:
        target = self.policy.validate_target(path)
        bounded_limit = max(0, min(limit, 50, self.policy.max_rows))
        extra = ["-f", "ndjson", "-n", str(bounded_limit)]
        if table:
            extra.extend(["-t", table])
        if device:
            extra.extend(["-d", device])
        rows, cache_hit = self._run_cached_ndjson("preview", target, extra)
        bounded, truncated = clamp_rows(rows, self.policy.max_rows)
        return serialize_bounded_json(
            {"items": bounded, "truncated": truncated, "cache_hit": cache_hit},
            self.policy.max_bytes,
        )

    def query(
        self,
        path: str,
        table: str | None = None,
        device: str | None = None,
        measurements: list[str] | None = None,
        start: int | None = None,
        end: int | None = None,
        offset: int = 0,
        limit: int | None = None,
        tag_filters: list[dict[str, Any]] | None = None,
        tag_match: str = "all",
        field_filters: list[dict[str, Any]] | None = None,
        field_match: str = "all",
    ) -> str:
        target = self.policy.validate_target(path)
        effective_limit = self.policy.clamp_limit(limit)
        if offset < 0:
            raise ValueError("offset must be >= 0")

        args = ["cat", "-f", "ndjson"]
        if self._is_local_dir(target):
            args.append("-r")
        if table:
            args.extend(["-t", table])
        if device:
            args.extend(["-d", device])
        for m in measurements or []:
            args.extend(["-m", m])
        if start is not None:
            args.extend(["--start", str(int(start))])
        if end is not None:
            args.extend(["--end", str(int(end))])
        if offset > 0:
            args.extend(["--offset", str(int(offset))])
        # Fetch effective_limit + 1 rows so we know accurately whether more exist.
        args.extend(["-n", str(effective_limit + 1)])
        args.extend(
            build_filter_args(tag_filters, tag_match, field_filters, field_match)
        )
        args.extend(self.runner.s3_args_for_target(target))
        args.append(target)

        rows = self.runner.run_ndjson(args)
        truncated = len(rows) > effective_limit
        if truncated:
            rows = rows[:effective_limit]
        payload: dict[str, Any] = {
            "rows": rows,
            "row_count": len(rows),
            "truncated": truncated,
        }
        if truncated:
            payload["hint"] = (
                f"Returned {effective_limit} rows (server cap {self.policy.max_rows}). "
                "Use --offset, narrower start/end bounds, filters, or tsfile_sql for aggregation."
            )
        return serialize_bounded_json(payload, self.policy.max_bytes)

    def sql(
        self,
        path: str,
        sql: str,
        table: str | None = None,
        device: str | None = None,
        measurements: list[str] | None = None,
        start: int | None = None,
        end: int | None = None,
        tag_filters: list[dict[str, Any]] | None = None,
        tag_match: str = "all",
        field_filters: list[dict[str, Any]] | None = None,
        field_match: str = "all",
        limit: int | None = None,
    ) -> str:
        target = self.policy.validate_target(path)
        effective_limit = self.policy.clamp_limit(limit)

        filter_args = build_filter_args(
            tag_filters, tag_match, field_filters, field_match
        )
        fp = file_fingerprint(target) if self.config.cache_enabled else None
        cache_key = (
            (
                target,
                fp,
                table,
                device,
                tuple(measurements or ()),
                start,
                end,
                tuple(filter_args),
            )
            if fp is not None
            else None
        )

        arrow_table = (
            self.arrow_cache.get(cache_key) if cache_key is not None else None
        )
        cache_hit = arrow_table is not None
        if arrow_table is None:
            args = ["cat", "-f", "arrow-stream"]
            if self._is_local_dir(target):
                args.append("-r")
            if table:
                args.extend(["-t", table])
            if device:
                args.extend(["-d", device])
            for m in measurements or []:
                args.extend(["-m", m])
            if start is not None:
                args.extend(["--start", str(int(start))])
            if end is not None:
                args.extend(["--end", str(int(end))])
            args.extend(filter_args)
            args.extend(self.runner.s3_args_for_target(target))
            args.append(target)

            arrow_table = self.runner.run_arrow_stream(args)
            if cache_key is not None:
                self.arrow_cache.put(cache_key, arrow_table)

        columns, records, truncated = execute_readonly_sql(
            table=arrow_table,
            sql=sql,
            max_rows=effective_limit,
            alias_name=table,
        )
        payload: dict[str, Any] = {
            "columns": columns,
            "rows": records,
            "row_count": len(records),
            "truncated": truncated,
            "cache_hit": cache_hit,
        }
        return serialize_bounded_json(payload, self.policy.max_bytes)


def create_server(config: ServerConfig) -> _McpServerClass:
    """Create and configure an MCP server bound to TsFileMcpBackend."""
    backend = TsFileMcpBackend(config)
    annotations = ToolAnnotations(
        readOnlyHint=True,
        destructiveHint=False,
        idempotentHint=True,
        openWorldHint=config.policy.allow_remote,
    )

    mcp = _McpServerClass(
        "tsfile-mcp",
        instructions=(
            "Read-only Apache TsFile exploration server backed by tsfile-cli. "
            "Start with tsfile_discover or tsfile_preview to inspect metadata "
            "and schemas, then use tsfile_query for bounded row reads or "
            "tsfile_sql (querying table `data`) for local aggregation and downsampling."
        ),
    )
    # Expose backend on the server instance for programmatic inspection and tests.
    mcp.tsfile_backend = backend  # type: ignore[attr-defined]

    @mcp.tool(name="tsfile_discover", annotations=annotations)
    def tsfile_discover(path: str) -> str:
        """Discover .tsfile files and footer metadata (size, model, objects, time range) without scanning data chunks."""
        return backend.discover(path)

    @mcp.tool(name="tsfile_meta", annotations=annotations)
    def tsfile_meta(path: str) -> str:
        """Return file-level metadata (size_bytes, format_version, model, and time range for directories/globs)."""
        return backend.meta(path)

    @mcp.tool(name="tsfile_ls", annotations=annotations)
    def tsfile_ls(path: str) -> str:
        """List tables (table model) or devices (tree model) in a TsFile, directory, glob, or remote URI."""
        return backend.ls(path)

    @mcp.tool(name="tsfile_schema", annotations=annotations)
    def tsfile_schema(
        path: str,
        table: str | None = None,
        device: str | None = None,
    ) -> str:
        """Inspect TIME/TAG/ATTRIBUTE/FIELD schema, data types, encodings, and compression."""
        return backend.schema(path=path, table=table, device=device)

    @mcp.tool(name="tsfile_stats", annotations=annotations)
    def tsfile_stats(
        path: str,
        table: str | None = None,
        device: str | None = None,
        measurements: list[str] | None = None,
    ) -> str:
        """Return per-FIELD statistics (non_null_count, null_count, min_time, max_time, min, max, first, last, sum)."""
        return backend.stats(
            path=path, table=table, device=device, measurements=measurements
        )

    @mcp.tool(name="tsfile_count", annotations=annotations)
    def tsfile_count(
        path: str,
        table: str | None = None,
        device: str | None = None,
        measurements: list[str] | None = None,
    ) -> str:
        """Return read-only per-column point counts."""
        return backend.count(
            path=path, table=table, device=device, measurements=measurements
        )

    @mcp.tool(name="tsfile_analyze", annotations=annotations)
    def tsfile_analyze(
        path: str,
        by: Literal["column", "type", "encoding", "compression"] | None = None,
    ) -> str:
        """Analyze storage footprint, compression ratios, and chunk/page distributions without decoding payloads."""
        return backend.analyze(path=path, by=by)

    @mcp.tool(name="tsfile_preview", annotations=annotations)
    def tsfile_preview(
        path: str,
        table: str | None = None,
        device: str | None = None,
        limit: int = 5,
    ) -> str:
        """Fast structured preview with metadata, schema, trend summary, and sample rows."""
        return backend.preview(
            path=path, table=table, device=device, limit=limit
        )

    @mcp.tool(name="tsfile_query", annotations=annotations)
    def tsfile_query(
        path: str,
        table: str | None = None,
        device: str | None = None,
        measurements: list[str] | None = None,
        start: int | None = None,
        end: int | None = None,
        offset: int = 0,
        limit: int | None = None,
        tag_filters: list[dict[str, Any]] | None = None,
        tag_match: Literal["all", "any"] = "all",
        field_filters: list[dict[str, Any]] | None = None,
        field_match: Literal["all", "any"] = "all",
    ) -> str:
        """Run a bounded read-only row query with time-range, TAG, and FIELD filter pushdown."""
        return backend.query(
            path=path,
            table=table,
            device=device,
            measurements=measurements,
            start=start,
            end=end,
            offset=offset,
            limit=limit,
            tag_filters=tag_filters,
            tag_match=tag_match,
            field_filters=field_filters,
            field_match=field_match,
        )

    @mcp.tool(name="tsfile_sql", annotations=annotations)
    def tsfile_sql(
        path: str,
        sql: str,
        table: str | None = None,
        device: str | None = None,
        measurements: list[str] | None = None,
        start: int | None = None,
        end: int | None = None,
        tag_filters: list[dict[str, Any]] | None = None,
        tag_match: Literal["all", "any"] = "all",
        field_filters: list[dict[str, Any]] | None = None,
        field_match: Literal["all", "any"] = "all",
        limit: int | None = None,
    ) -> str:
        """Stream TsFile columns via Arrow IPC into sandboxed in-memory DuckDB and run a read-only SELECT/WITH query over table `data`."""
        return backend.sql(
            path=path,
            sql=sql,
            table=table,
            device=device,
            measurements=measurements,
            start=start,
            end=end,
            tag_filters=tag_filters,
            tag_match=tag_match,
            field_filters=field_filters,
            field_match=field_match,
            limit=limit,
        )

    @mcp.resource("tsfile://index", mime_type="application/json")
    def resource_index() -> str:
        """List .tsfile files discovered beneath the configured --root directory."""
        if config.policy.canonical_root is None:
            return serialize_bounded_json(
                {
                    "files": [],
                    "count": 0,
                    "hint": "Start tsfile-mcp with --root <dir> to index local files.",
                },
                config.policy.max_bytes,
            )
        return backend.discover(str(config.policy.canonical_root))

    @mcp.resource("tsfile://{path}", mime_type="application/json")
    def resource_preview(path: str) -> str:
        """Return structured JSON preview for a TsFile resource."""
        return backend.preview(path=path, limit=5)

    @mcp.prompt(name="explore_dataset")
    def prompt_explore_dataset(path: str) -> str:
        """Step-by-step exploration workflow for a TsFile file or partitioned directory."""
        return (
            f"Explore the Apache TsFile dataset at `{path}`:\n"
            "1. Call `tsfile_discover` to list files, models, tables/devices, and time bounds.\n"
            "2. Call `tsfile_schema` and `tsfile_preview` on representative files.\n"
            "3. Summarize time coverage, TAG dimensions, FIELD encodings, and sample values."
        )

    @mcp.prompt(name="diagnose_anomalies")
    def prompt_diagnose_anomalies(
        path: str, table: str | None = None
    ) -> str:
        """Investigate missing values, spikes, or anomalies in a TsFile dataset."""
        scope = f" (table `{table}`)" if table else ""
        return (
            f"Investigate anomalies and missing values in `{path}`{scope}:\n"
            "1. Call `tsfile_stats` to inspect null_count, min, max, first, and last per FIELD.\n"
            "2. Use `tsfile_sql` on `data` to compute percentiles, null rates, and time-bucketed aggregates.\n"
            "3. Use `tsfile_query` with `--field-filter` pushdown to inspect concrete outlier rows."
        )

    @mcp.prompt(name="analyze_storage_efficiency")
    def prompt_analyze_storage_efficiency(path: str) -> str:
        """Diagnose TsFile byte layout, compression ratios, and encoding effectiveness."""
        return (
            f"Analyze storage efficiency of `{path}`:\n"
            "1. Call `tsfile_analyze` without grouping for the overall byte layout.\n"
            "2. Call `tsfile_analyze` with `by='column'`, `by='encoding'`, and `by='compression'`.\n"
            "3. Cross-reference with `tsfile_schema` and recommend encoding/compression improvements."
        )

    return mcp

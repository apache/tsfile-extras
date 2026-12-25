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

"""Sandboxed in-memory DuckDB read-only SQL engine over Arrow tables."""

from __future__ import annotations

import datetime
import decimal
import math
import re
from typing import Any

import pyarrow as pa

from .security import SecurityError

FORBIDDEN_SQL_KEYWORDS = frozenset(
    {
        "ALTER",
        "ATTACH",
        "CALL",
        "CHECKPOINT",
        "COPY",
        "CREATE",
        "DELETE",
        "DETACH",
        "DROP",
        "EXECUTE",
        "EXPORT",
        "IMPORT",
        "INSERT",
        "INSTALL",
        "LOAD",
        "MERGE",
        "PRAGMA",
        "PREPARE",
        "REPLACE",
        "SET",
        "TRUNCATE",
        "UPDATE",
        "VACUUM",
    }
)


def _strip_sql_strings_and_comments(sql: str) -> str:
    """Replace string literals and comments with spaces for token inspection."""
    out: list[str] = []
    i = 0
    n = len(sql)
    while i < n:
        ch = sql[i]
        # Line comment --
        if ch == "-" and i + 1 < n and sql[i + 1] == "-":
            i += 2
            while i < n and sql[i] != "\n":
                i += 1
            out.append(" ")
            continue
        # Block comment /* ... */
        if ch == "/" and i + 1 < n and sql[i + 1] == "*":
            i += 2
            while i + 1 < n and not (sql[i] == "*" and sql[i + 1] == "/"):
                i += 1
            i += 2
            out.append(" ")
            continue
        # Single-quoted string literal
        if ch == "'":
            i += 1
            while i < n:
                if sql[i] == "'":
                    if i + 1 < n and sql[i + 1] == "'":
                        i += 2
                        continue
                    i += 1
                    break
                i += 1
            out.append(" ")
            continue
        # Double-quoted identifier
        if ch == '"':
            i += 1
            while i < n:
                if sql[i] == '"':
                    if i + 1 < n and sql[i + 1] == '"':
                        i += 2
                        continue
                    i += 1
                    break
                i += 1
            out.append(" ")
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def validate_readonly_sql(sql: str) -> str:
    """Ensure sql is a single read-only SELECT or WITH statement."""
    cleaned = sql.strip()
    if not cleaned:
        raise SecurityError("SQL query must not be empty")
    if cleaned.endswith(";"):
        cleaned = cleaned[:-1].rstrip()
    if not cleaned:
        raise SecurityError("SQL query must not be empty")

    stripped = _strip_sql_strings_and_comments(cleaned)
    if ";" in stripped:
        raise SecurityError("Multiple SQL statements are not allowed")

    tokens = re.findall(r"[A-Za-z_][A-Za-z0-9_]*", stripped)
    if not tokens:
        raise SecurityError("SQL query must start with SELECT or WITH")

    first = tokens[0].upper()
    if first not in ("SELECT", "WITH"):
        raise SecurityError(
            f"Only read-only SELECT/WITH queries are allowed (got '{first}')"
        )

    for tok in tokens:
        upper = tok.upper()
        if upper in FORBIDDEN_SQL_KEYWORDS:
            raise SecurityError(
                f"Forbidden SQL keyword '{upper}' in read-only query"
            )

    return cleaned


def _json_safe_value(val: Any) -> Any:
    if val is None:
        return None
    if isinstance(val, bool):
        return val
    if isinstance(val, int):
        return val
    if isinstance(val, float):
        if math.isnan(val) or math.isinf(val):
            return None
        return val
    if isinstance(val, decimal.Decimal):
        if val.is_nan() or val.is_infinite():
            return None
        return format(val, "f")
    if isinstance(val, (datetime.datetime, datetime.date, datetime.time)):
        return val.isoformat()
    if isinstance(val, bytes):
        return val.decode("utf-8", errors="replace")
    if isinstance(val, list):
        return [_json_safe_value(x) for x in val]
    if isinstance(val, dict):
        return {str(k): _json_safe_value(v) for k, v in val.items()}
    return str(val)


def execute_readonly_sql(
    table: pa.Table,
    sql: str,
    max_rows: int,
    alias_name: str | None = None,
) -> tuple[list[str], list[dict[str, Any]], bool]:
    """Run a validated read-only SQL query on an Arrow table in sandboxed DuckDB."""
    try:
        import duckdb  # type: ignore[import-not-found]
    except ImportError as exc:
        raise RuntimeError(
            "tsfile_sql requires the optional DuckDB dependency. "
            "Install with: pip install 'tsfile-mcp[sql]'"
        ) from exc

    stmt = validate_readonly_sql(sql)
    conn = duckdb.connect(":memory:")
    try:
        conn.register("data", table)
        if (
            alias_name
            and alias_name != "data"
            and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", alias_name)
        ):
            conn.register(alias_name, table)
        conn.execute("SET enable_external_access = false")
        conn.execute("SET lock_configuration = true")

        wrapped = (
            f"SELECT * FROM ({stmt}) AS _tsfile_mcp_q LIMIT {int(max_rows) + 1}"
        )
        rel = conn.execute(wrapped)
        columns = [desc[0] for desc in (rel.description or [])]
        raw_rows = rel.fetchall()
    finally:
        conn.close()

    truncated = len(raw_rows) > max_rows
    if truncated:
        raw_rows = raw_rows[:max_rows]

    records = [
        {col: _json_safe_value(val) for col, val in zip(columns, row)}
        for row in raw_rows
    ]
    return columns, records, truncated

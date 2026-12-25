<!--

Licensed to the Apache Software Foundation (ASF) under one
or more contributor license agreements.  See the NOTICE file
distributed with this work for additional information
regarding copyright ownership.  The ASF licenses this file
to you under the Apache License, Version 2.0 (the
"License"); you may not use this file except in compliance
with the License.  You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing,
software distributed under the License is distributed on an
"AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
KIND, either express or implied.  See the License for the
specific language governing permissions and limitations
under the License.

-->

# Apache TsFile MCP Server (`tsfile-mcp`)

[中文](README-zh.md)

`tsfile-mcp` is a read-only Model Context Protocol (MCP) server for exploring
and querying [Apache TsFile](https://github.com/apache/tsfile) datasets from
AI agents and MCP-compatible clients (Claude Desktop, Cursor, Antigravity,
etc.).

All TsFile parsing, remote range reads (`s3://`, `oss://`, `http(s)://`),
multi-file footer pruning, TAG/FIELD filter pushdown, storage layout analysis,
and Apache Arrow IPC streaming are executed by an installed `tsfile-cli`
binary—`tsfile-mcp` does not duplicate TsFile storage or codec logic.

## Features

- **10 read-only MCP tools** annotated with `readOnlyHint=true`,
  `destructiveHint=false`, `idempotentHint=true`:
  - `tsfile_discover`: footer-only discovery across files, directories, globs,
    and remote URIs (size, model, tables/devices, time range)
  - `tsfile_meta`, `tsfile_ls`, `tsfile_schema`, `tsfile_stats`, `tsfile_count`,
    `tsfile_analyze`, `tsfile_preview`
  - `tsfile_query`: bounded row queries with time-range, TAG, and FIELD filter
    pushdown
  - `tsfile_sql` *(optional `[sql]` extra)*: streams Arrow IPC from `tsfile-cli`
    into a sandboxed in-memory DuckDB connection (`enable_external_access=false`)
    for local aggregation and downsampling
- **Resources & Prompts**: exposes `tsfile://index`, `tsfile://{path}`, and
  built-in prompts (`explore_dataset`, `diagnose_anomalies`,
  `analyze_storage_efficiency`).
- **Security & Output Guardrails**:
  - Canonical `--root` sandboxing with symlink-escape protection on both direct
    paths and glob expansions
  - Remote URIs disabled by default (`--allow-remote` required to opt in)
  - Subprocesses invoked with `shell=False`
  - Configurable `--max-rows` (default 200) and `--max-bytes` (default 256 KiB)
    response caps
- **In-process LRU Caches**: caches metadata responses and byte-budgeted
  PyArrow tables across repeated tool calls, keyed by local file stat
  fingerprint `(st_dev, st_ino, st_size, st_mtime_ns, st_ctime_ns)`. Pass
  `--no-cache` to disable both caches completely.
- **Transports**: `stdio` (default) and `streamable-http`.

## Prerequisites

- Python `>= 3.10`
- An installed `tsfile-cli` binary (from `tsfile-tools` or a locally installed
  Apache TsFile C++ build) on `PATH`, or pointed to via `--tsfile-cli` /
  `TSFILE_CLI_BIN`.
  - Features such as multi-file `meta -r`, `--field-filter`, `preview`,
    `analyze`, and `-f arrow-stream` require a `tsfile-cli` build that includes
    those commands and formats.

## Installation

```bash
# Base installation (metadata, preview, and bounded row queries)
pip install ./mcp

# With optional sandboxed DuckDB SQL support (tsfile_sql)
pip install "./mcp[sql]"
```

Or run directly with `uv`:

```bash
uv run --directory mcp --extra sql tsfile-mcp --root /path/to/tsfiles
```

## Quick Start

### MCP Client Configuration (`stdio`)

```json
{
  "mcpServers": {
    "tsfile": {
      "command": "tsfile-mcp",
      "args": [
        "--root", "/path/to/tsfile-data",
        "--max-rows", "200",
        "--max-bytes", "262144"
      ],
      "env": {
        "TSFILE_CLI_BIN": "/path/to/tsfile-cli"
      }
    }
  }
}
```

### Remote Object Storage (`s3://`, `oss://`, `http(s)://`)

Remote URIs are disabled by default. Opt in explicitly with `--allow-remote`:

```bash
tsfile-mcp --root /path/to/local-data --allow-remote \
  --s3-endpoint https://s3.amazonaws.com --s3-region us-east-1
```

### Streamable HTTP Transport

```bash
tsfile-mcp --root /path/to/tsfile-data \
  --transport streamable-http --host 127.0.0.1 --port 8000
```

## Testing

Unit tests run without `tsfile-cli`; end-to-end tests automatically execute
against `TSFILE_CLI_BIN` (or `tsfile-cli` on `PATH`):

```bash
cd mcp
TSFILE_CLI_BIN=/path/to/tsfile-cli uv run --extra dev pytest -v
```

## Limitations

- Read-only access only; writing or repairing TsFiles is intentionally excluded.
- `tsfile_sql` loads the filtered Arrow projection into an in-memory DuckDB
  table; narrow `start`/`end`, `measurements`, and pushdown filters before
  running SQL over large datasets.
- **Exact numeric serialization (`tsfile_sql`)**: DuckDB `DECIMAL` results are
  serialized as exact decimal strings (e.g. `"9007199254740993"`) so precision
  beyond IEEE-754 double precision is preserved; non-finite `DECIMAL` / float
  values (`NaN`, `Infinity`) serialize as JSON `null`.
- **Local cache invalidation**: caches key local files by
  `(st_dev, st_ino, st_size, st_mtime_ns, st_ctime_ns)`, which detects atomic
  replacements and POSIX `cp -p` / `shutil.copy2` overwrites that preserve
  `mtime`. On filesystems or platforms where `ctime` does not advance on
  in-place overwrite, pass `--no-cache` to bypass both caches.
- Remote range-read support depends on a `tsfile-cli` binary compiled with S3 /
  libcurl support.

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

"""Command-line entrypoint for tsfile-mcp."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from . import __version__
from .runner import TsFileCliError, TsFileCliRunner, resolve_cli_binary
from .security import SecurityPolicy
from .server import ServerConfig, create_server


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="tsfile-mcp",
        description=(
            "Read-only Model Context Protocol (MCP) server for Apache TsFile "
            "backed by tsfile-cli."
        ),
    )
    parser.add_argument(
        "--version",
        action="version",
        version=f"%(prog)s {__version__}",
    )
    parser.add_argument(
        "--root",
        type=Path,
        default=None,
        help="Sandbox root directory for local TsFile access.",
    )
    parser.add_argument(
        "--tsfile-cli",
        dest="tsfile_cli",
        default=None,
        help="Path to the tsfile-cli binary (defaults to TSFILE_CLI_BIN or PATH).",
    )

    remote_group = parser.add_mutually_exclusive_group()
    remote_group.add_argument(
        "--allow-remote",
        action="store_true",
        default=False,
        help="Allow remote URIs (s3://, oss://, http(s)://). Disabled by default.",
    )
    remote_group.add_argument(
        "--no-remote",
        action="store_false",
        dest="allow_remote",
        help="Disallow remote URIs (default).",
    )

    parser.add_argument(
        "--s3-endpoint",
        default=None,
        help="Explicit S3/OSS endpoint URL passed to tsfile-cli for remote URIs.",
    )
    parser.add_argument(
        "--s3-region",
        default=None,
        help="Explicit S3/OSS region passed to tsfile-cli for remote URIs.",
    )
    style_group = parser.add_mutually_exclusive_group()
    style_group.add_argument(
        "--s3-path-style",
        action="store_const",
        const="path",
        dest="s3_path_style",
        default=None,
        help="Force path-style S3 URLs.",
    )
    style_group.add_argument(
        "--s3-virtual-hosted",
        action="store_const",
        const="virtual-hosted",
        dest="s3_path_style",
        help="Force virtual-hosted S3 URLs.",
    )

    parser.add_argument(
        "--max-rows",
        type=int,
        default=200,
        help="Maximum rows returned per tool response (default: 200).",
    )
    parser.add_argument(
        "--max-bytes",
        type=int,
        default=262_144,
        help="Maximum UTF-8 bytes returned per tool response (default: 262144).",
    )
    parser.add_argument(
        "--cache-mb",
        type=int,
        default=256,
        help="In-process Arrow table LRU cache budget in MiB (default: 256).",
    )
    parser.add_argument(
        "--no-cache",
        action="store_true",
        default=False,
        help="Disable both in-process metadata and Arrow table caches.",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=60.0,
        help="Subprocess timeout in seconds per tsfile-cli call (default: 60).",
    )
    parser.add_argument(
        "--transport",
        choices=("stdio", "streamable-http"),
        default="stdio",
        help="MCP transport mode (default: stdio).",
    )
    parser.add_argument(
        "--host",
        default="127.0.0.1",
        help="Bind host for streamable-http transport (default: 127.0.0.1).",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=8000,
        help="Bind port for streamable-http transport (default: 8000).",
    )
    parser.add_argument(
        "--skip-cli-check",
        action="store_true",
        default=False,
        help="Skip startup tsfile-cli --version health check.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.max_rows <= 0:
        parser.error("--max-rows must be > 0")
    if args.max_bytes <= 0:
        parser.error("--max-bytes must be > 0")
    if args.cache_mb <= 0:
        parser.error("--cache-mb must be > 0")

    try:
        cli_bin = resolve_cli_binary(args.tsfile_cli)
    except TsFileCliError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    policy = SecurityPolicy(
        root_dir=args.root,
        allow_remote=args.allow_remote,
        max_rows=args.max_rows,
        max_bytes=args.max_bytes,
        s3_endpoint=args.s3_endpoint,
        s3_region=args.s3_region,
        s3_path_style=args.s3_path_style,
    )

    if not args.skip_cli_check:
        try:
            TsFileCliRunner(cli_bin=cli_bin, policy=policy).check_health()
        except TsFileCliError as exc:
            print(f"Error: tsfile-cli health check failed: {exc}", file=sys.stderr)
            return 1

    config = ServerConfig(
        cli_bin=cli_bin,
        policy=policy,
        timeout_seconds=args.timeout,
        cache_enabled=not args.no_cache,
        arrow_cache_bytes=args.cache_mb * 1024 * 1024,
    )
    server = create_server(config)
    if args.transport == "streamable-http":
        if hasattr(server, "settings"):
            server.settings.host = args.host
            server.settings.port = args.port
            server.run(transport="streamable-http")
        else:
            server.run(
                transport="streamable-http",
                host=args.host,
                port=args.port,
            )
    else:
        server.run(transport="stdio")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

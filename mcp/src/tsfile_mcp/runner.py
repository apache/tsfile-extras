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

"""Subprocess wrapper around the native tsfile-cli binary (shell=False)."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from typing import Any

import pyarrow as pa
import pyarrow.ipc as pa_ipc

from .security import SecurityPolicy, is_remote_uri

TAG_FILTER_OPS = frozenset({"eq", "neq", "regexp", "is-null", "not-null"})
FIELD_FILTER_OPS = frozenset(
    {"eq", "neq", "lt", "le", "gt", "ge", "regexp", "is-null", "not-null"}
)
NULLARY_OPS = frozenset({"is-null", "not-null"})
MATCH_MODES = frozenset({"all", "any"})
ANALYZE_BY_VALUES = frozenset({"column", "type", "encoding", "compression"})


class TsFileCliError(RuntimeError):
    """Raised when tsfile-cli fails or is unavailable."""

    def __init__(
        self, message: str, exit_code: int = -1, stderr: str = ""
    ) -> None:
        super().__init__(message)
        self.exit_code = exit_code
        self.stderr = stderr


def resolve_cli_binary(explicit: str | None = None) -> str:
    candidate = explicit or os.environ.get("TSFILE_CLI_BIN")
    if candidate:
        if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            return candidate
        found = shutil.which(candidate)
        if found:
            return found
        raise TsFileCliError(
            f"Configured tsfile-cli binary is not executable: '{candidate}'"
        )
    found = shutil.which("tsfile-cli")
    if found:
        return found
    raise TsFileCliError(
        "Could not locate 'tsfile-cli' on PATH. Install tsfile-tools or set "
        "--tsfile-cli / TSFILE_CLI_BIN."
    )


def build_filter_args(
    tag_filters: list[dict[str, Any]] | None,
    tag_match: str,
    field_filters: list[dict[str, Any]] | None,
    field_match: str,
) -> list[str]:
    """Validate and translate structured filter specs into tsfile-cli flags."""
    args: list[str] = []

    if tag_filters:
        if tag_match not in MATCH_MODES:
            raise ValueError("tag_match must be 'all' or 'any'")
        for spec in tag_filters:
            col = str(spec.get("column", "")).strip()
            op = str(spec.get("op", "")).strip()
            if not col:
                raise ValueError("tag_filter requires non-empty 'column'")
            if op not in TAG_FILTER_OPS:
                raise ValueError(f"Unsupported tag_filter op: '{op}'")
            args.extend(["--tag-filter", col, op])
            if op not in NULLARY_OPS:
                if "value" not in spec or spec["value"] is None:
                    raise ValueError(
                        f"tag_filter op '{op}' requires 'value'"
                    )
                args.append(str(spec["value"]))
        if len(tag_filters) >= 2:
            args.extend(["--tag-match", tag_match])

    if field_filters:
        if field_match not in MATCH_MODES:
            raise ValueError("field_match must be 'all' or 'any'")
        for spec in field_filters:
            col = str(spec.get("column", "")).strip()
            op = str(spec.get("op", "")).strip()
            if not col:
                raise ValueError("field_filter requires non-empty 'column'")
            if op not in FIELD_FILTER_OPS:
                raise ValueError(f"Unsupported field_filter op: '{op}'")
            args.extend(["--field-filter", col, op])
            if op not in NULLARY_OPS:
                if "value" not in spec or spec["value"] is None:
                    raise ValueError(
                        f"field_filter op '{op}' requires 'value'"
                    )
                val = spec["value"]
                if isinstance(val, bool):
                    args.append("true" if val else "false")
                else:
                    args.append(str(val))
        if len(field_filters) >= 2:
            args.extend(["--field-match", field_match])

    return args


class TsFileCliRunner:
    """Executes tsfile-cli commands directly without invoking a shell."""

    def __init__(
        self,
        cli_bin: str,
        policy: SecurityPolicy,
        timeout_seconds: float = 60.0,
    ) -> None:
        self.cli_bin = cli_bin
        self.policy = policy
        self.timeout_seconds = timeout_seconds

    def check_health(self) -> str:
        proc = self._exec(["--version"], timeout=10.0)
        return proc.stdout.decode("utf-8", errors="replace").strip()

    def s3_args_for_target(self, target: str) -> list[str]:
        if not is_remote_uri(target):
            return []
        args: list[str] = []
        if self.policy.s3_endpoint:
            args.extend(["--s3-endpoint", self.policy.s3_endpoint])
        if self.policy.s3_region:
            args.extend(["--s3-region", self.policy.s3_region])
        if self.policy.s3_path_style == "path":
            args.append("--s3-path-style")
        elif self.policy.s3_path_style == "virtual-hosted":
            args.append("--s3-virtual-hosted")
        return args

    def _exec(
        self, args: list[str], timeout: float | None = None
    ) -> subprocess.CompletedProcess[bytes]:
        cmd = [self.cli_bin, *args]
        try:
            proc = subprocess.run(
                cmd,
                shell=False,
                capture_output=True,
                timeout=timeout if timeout is not None else self.timeout_seconds,
                check=False,
            )
        except subprocess.TimeoutExpired as exc:
            raise TsFileCliError(
                f"tsfile-cli timed out after {exc.timeout}s", exit_code=-1
            ) from exc
        except OSError as exc:
            raise TsFileCliError(
                f"Failed to launch tsfile-cli '{self.cli_bin}': {exc}",
                exit_code=-1,
            ) from exc

        if proc.returncode != 0:
            err_text = proc.stderr.decode("utf-8", errors="replace").strip()
            raise TsFileCliError(
                err_text or f"tsfile-cli exited with code {proc.returncode}",
                exit_code=proc.returncode,
                stderr=err_text,
            )
        return proc

    def run_ndjson(
        self, args: list[str], timeout: float | None = None
    ) -> list[dict[str, Any]]:
        proc = self._exec(args, timeout=timeout)
        text = proc.stdout.decode("utf-8", errors="replace")
        rows: list[dict[str, Any]] = []
        for raw_line in text.splitlines():
            line = raw_line.strip()
            if not line:
                continue
            rows.append(json.loads(line))
        return rows

    def run_arrow_stream(
        self, args: list[str], timeout: float | None = None
    ) -> pa.Table:
        proc = self._exec(args, timeout=timeout)
        if not proc.stdout:
            return pa.table({})
        reader = pa_ipc.open_stream(pa.BufferReader(proc.stdout))
        return reader.read_all()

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

"""Path sandboxing, remote URI policy, and output volume guardrails."""

from __future__ import annotations

import glob
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

REMOTE_SCHEMES = ("s3://", "oss://", "http://", "https://")


class SecurityError(PermissionError):
    """Raised when a path, URI, or query violates server security policy."""


def is_remote_uri(path: str) -> bool:
    lower = path.strip().lower()
    return any(lower.startswith(scheme) for scheme in REMOTE_SCHEMES)


def is_glob_pattern(path: str) -> bool:
    if is_remote_uri(path):
        return False
    return any(ch in path for ch in ("*", "?", "["))


def _glob_base_prefix(pattern: str) -> str:
    first_wild = len(pattern)
    for ch in ("*", "?", "["):
        idx = pattern.find(ch)
        if idx != -1 and idx < first_wild:
            first_wild = idx
    if first_wild == len(pattern):
        return pattern
    slash = max(pattern.rfind("/", 0, first_wild), pattern.rfind("\\", 0, first_wild))
    if slash == -1:
        return "."
    if slash == 0:
        return "/"
    return pattern[:slash]


@dataclass(frozen=True)
class SecurityPolicy:
    root_dir: Path | None = None
    allow_remote: bool = False
    max_rows: int = 200
    max_bytes: int = 262_144
    s3_endpoint: str | None = None
    s3_region: str | None = None
    s3_path_style: str | None = None  # "path" | "virtual-hosted" | None

    @property
    def canonical_root(self) -> Path | None:
        if self.root_dir is None:
            return None
        return self.root_dir.resolve(strict=False)

    def _assert_within_root(self, candidate: Path) -> Path:
        resolved = candidate.resolve(strict=False)
        root = self.canonical_root
        if root is not None and not resolved.is_relative_to(root):
            raise SecurityError(
                f"Access denied: path '{candidate}' resolves outside configured --root"
            )
        return resolved

    def validate_target(self, raw_path: str) -> str:
        """Validate a local path, directory, glob pattern, or remote URI."""
        if not raw_path or not raw_path.strip():
            raise SecurityError("Path argument must not be empty")
        if "\x00" in raw_path or "\n" in raw_path or "\r" in raw_path:
            raise SecurityError("Path contains forbidden control characters")

        target = raw_path.strip()
        if is_remote_uri(target):
            if not self.allow_remote:
                raise SecurityError(
                    "Remote URIs are disabled by server policy (restart with --allow-remote)"
                )
            return target

        root = self.canonical_root
        if is_glob_pattern(target):
            candidate_pattern = target
            if root is not None and not Path(target).is_absolute():
                candidate_pattern = str(root / target)
            base_prefix = Path(_glob_base_prefix(candidate_pattern))
            self._assert_within_root(base_prefix)
            # Validate every concrete match against symlink escapes.
            for match in glob.glob(candidate_pattern, recursive=True):
                self._assert_within_root(Path(match))
            return candidate_pattern

        p = Path(target)
        if root is not None and not p.is_absolute():
            p = root / p
        resolved = self._assert_within_root(p)
        return str(resolved)

    def validate_concrete_file(self, path_str: str) -> str:
        """Secondary check for any concrete local path returned by discovery."""
        if is_remote_uri(path_str):
            if not self.allow_remote:
                raise SecurityError("Remote URIs are disabled by server policy")
            return path_str
        resolved = self._assert_within_root(Path(path_str))
        return str(resolved)

    def clamp_limit(self, requested: int | None) -> int:
        if requested is None or requested <= 0:
            return self.max_rows
        return min(requested, self.max_rows)


def clamp_rows(rows: list[Any], max_rows: int) -> tuple[list[Any], bool]:
    if len(rows) > max_rows:
        return rows[:max_rows], True
    return rows, False


def serialize_bounded_json(payload: dict[str, Any], max_bytes: int) -> str:
    """Serialize payload as JSON and enforce max_bytes with truncation metadata."""
    text = json.dumps(payload, ensure_ascii=False)
    encoded = text.encode("utf-8")
    if len(encoded) <= max_bytes:
        return text

    # If payload carries a list under "rows" or "files" or "items", shrink it cleanly.
    for key in ("rows", "files", "items"):
        if isinstance(payload.get(key), list) and payload[key]:
            items = list(payload[key])
            lo, hi = 0, len(items)
            best_text: str | None = None
            while lo <= hi:
                mid = (lo + hi) // 2
                trial = dict(payload)
                trial[key] = items[:mid]
                trial["truncated"] = True
                trial["hint"] = (
                    f"Output exceeded {max_bytes} bytes and was truncated; "
                    "narrow your time range, column projection, or filters."
                )
                if "row_count" in trial and key == "rows":
                    trial["row_count"] = mid
                if "count" in trial and key == "files":
                    trial["count"] = mid
                candidate = json.dumps(trial, ensure_ascii=False)
                if len(candidate.encode("utf-8")) <= max_bytes:
                    best_text = candidate
                    lo = mid + 1
                else:
                    hi = mid - 1
            if best_text is not None:
                return best_text

    # Fallback: UTF-8 safe preview clipping wrapped in a valid JSON envelope.
    budget = max(256, max_bytes - 256)
    clipped = encoded[:budget].decode("utf-8", errors="ignore")
    fallback = {
        "truncated": True,
        "max_bytes": max_bytes,
        "hint": (
            f"Output exceeded {max_bytes} bytes and was truncated; "
            "narrow your time range, column projection, or filters."
        ),
        "preview": clipped,
    }
    return json.dumps(fallback, ensure_ascii=False)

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

"""In-process LRU caches for metadata responses and Arrow tables."""

from __future__ import annotations

import os
from collections import OrderedDict
from dataclasses import dataclass
from typing import Any

import pyarrow as pa

from .security import is_glob_pattern, is_remote_uri


def file_fingerprint(path: str) -> tuple[int, int, int, int, int] | None:
    """Return (dev, ino, size, mtime_ns, ctime_ns) for a local file, or None.

    Including device/inode and ctime_ns detects both atomic replacements (mv)
    and in-place overwrites that preserve size and mtime (e.g. cp -p /
    shutil.copy2) on POSIX filesystems without hashing file contents.
    """
    if is_remote_uri(path) or is_glob_pattern(path):
        return None
    try:
        st = os.stat(path)
    except OSError:
        return None
    if not os.path.isfile(path):
        return None
    return (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)


@dataclass
class CacheStats:
    hits: int = 0
    misses: int = 0


class MetadataLRUCache:
    """Entry-count bounded LRU cache for parsed tsfile-cli metadata results."""

    def __init__(self, max_entries: int = 256) -> None:
        self._max_entries = max(1, max_entries)
        self._data: OrderedDict[tuple[Any, ...], Any] = OrderedDict()
        self.stats = CacheStats()

    def get(self, key: tuple[Any, ...]) -> tuple[bool, Any]:
        if key in self._data:
            self._data.move_to_end(key)
            self.stats.hits += 1
            return True, self._data[key]
        self.stats.misses += 1
        return False, None

    def put(self, key: tuple[Any, ...], value: Any) -> None:
        if key in self._data:
            self._data.move_to_end(key)
        self._data[key] = value
        while len(self._data) > self._max_entries:
            self._data.popitem(last=False)

    def clear(self) -> None:
        self._data.clear()


class ArrowTableLRUCache:
    """Byte-budgeted LRU cache storing PyArrow tables for repeated SQL queries."""

    def __init__(self, max_bytes: int = 256 * 1024 * 1024) -> None:
        self._max_bytes = max(1024 * 1024, max_bytes)
        self._current_bytes = 0
        self._data: OrderedDict[tuple[Any, ...], tuple[pa.Table, int]] = OrderedDict()
        self.stats = CacheStats()

    @property
    def current_bytes(self) -> int:
        return self._current_bytes

    def get(self, key: tuple[Any, ...]) -> pa.Table | None:
        entry = self._data.get(key)
        if entry is not None:
            self._data.move_to_end(key)
            self.stats.hits += 1
            return entry[0]
        self.stats.misses += 1
        return None

    def put(self, key: tuple[Any, ...], table: pa.Table) -> None:
        size = max(1, int(table.nbytes))
        if size > self._max_bytes:
            return
        if key in self._data:
            _, old_size = self._data.pop(key)
            self._current_bytes -= old_size
        while self._data and self._current_bytes + size > self._max_bytes:
            _, (_, evicted_size) = self._data.popitem(last=False)
            self._current_bytes -= evicted_size
        self._data[key] = (table, size)
        self._current_bytes += size

    def clear(self) -> None:
        self._data.clear()
        self._current_bytes = 0

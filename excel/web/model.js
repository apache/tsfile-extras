/*
 * Licensed to the Apache Software Foundation (ASF) under one
 * or more contributor license agreements.  See the NOTICE file
 * distributed with this work for additional information
 * regarding copyright ownership.  The ASF licenses this file
 * to you under the Apache License, Version 2.0 (the
 * License); you may not use this file except in compliance
 * with the License.  You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied.  See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

export const MAX_COLUMNS = 16384;

// Keep the original column identity separate from the labels shown in Excel.
// Measurements with the same name belong to one column even if types differ.
function plan(name, sources, tree) {
  const headers = tree ? ['Time', 'DeviceId'] : ['Time'];
  const labels = new Set(headers);
  const positions = new Map();
  for (const source of sources) {
    for (const column of source.columns) {
      if (positions.has(column)) continue;
      positions.set(column, headers.length);
      let label = column;
      for (let n = 2; labels.has(label); ++n) label = column + ' (' + n + ')';
      labels.add(label);
      headers.push(label);
    }
  }
  return { name, headers, sources, tree, positions };
}

export function plans({ model, objects }) {
  const sources = [...objects].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (model === 'table') return sources.map((s) => plan(s.name, [s], false));
  const devices = sources.filter((s) => s.columns.length);
  return devices.length ? [plan('Tree', devices, true)] : [];
}

// Query each device independently. TsFile aligns the device's own series by
// time. Project its results into the union, preserving gaps and device order.
export function* scan(reader, { sources, headers, positions, tree }, limit = Infinity) {
  if (headers.length > MAX_COLUMNS) throw Error('tooWide');
  const capacity = Math.max(1, Math.min(4096, Math.floor(16384 / headers.length)));
  let batch = [];
  let chars = 0;
  for (const { name, columns } of sources) {
    if (!columns.length) throw Error('noColumns');
    const actual = reader.query(name, columns);
    const indexes = actual.map((column) => positions.get(column));
    const returned = new Set(actual);
    if (actual.length !== columns.length || returned.size !== columns.length ||
        !columns.every((column) => returned.has(column))) {
      throw Error('schema');
    }
    while (limit > 0) {
      const rows = reader.read(Math.min(limit, capacity - batch.length));
      if (!rows.length) break;
      for (const values of rows) {
        const row = Array(headers.length).fill(null);
        row[0] = values[0];
        if (tree) row[1] = name;
        for (let i = 0; i < indexes.length; ++i) row[indexes[i]] = values[i + 1];
        for (const value of row) {
          if (typeof value === 'string') chars += value.length;
        }
        batch.push(row);
        --limit;
        if (batch.length >= capacity || chars >= 256 * 1024) {
          yield batch;
          batch = [];
          chars = 0;
        }
      }
    }
    if (!limit) break;
  }
  if (batch.length) yield batch;
}

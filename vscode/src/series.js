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

'use strict';

const { setImmediate: tick } = require('node:timers/promises');
const { readerText: t } = require('./i18n');

// Largest triangle three buckets. Subtract an exact time origin before
// converting to doubles, including when timestamps are in nanoseconds.
function lttb(points, limit) {
  if (points.length <= limit) return points;
  const result = [points[0]];
  const stride = (points.length - 2) / (limit - 2);
  const origin = BigInt(points[0].t);
  const x = (p) => Number(BigInt(p.t) - origin),
    y = (p) => Number(p.v);
  const edge = (i) => Math.min(points.length, Math.floor(i * stride) + 1);
  for (let i = 0; i < limit - 2; i++) {
    const a = result.at(-1),
      ax = x(a),
      ay = y(a);
    const begin = edge(i + 1),
      end = edge(i + 2);
    let mx = 0,
      my = 0;
    for (let j = begin; j < end; j++) {
      mx += x(points[j]);
      my += y(points[j]);
    }
    mx /= end - begin;
    my /= end - begin;
    let best = -1,
      chosen = points[edge(i)];
    for (let j = edge(i); j < begin; j++) {
      const p = points[j];
      const area = Math.abs((ax - mx) * (y(p) - ay) - (ax - x(p)) * (my - ay));
      if (area > best) {
        chosen = p;
        best = area;
      }
    }
    result.push(chosen);
  }
  result.push(points.at(-1));
  return result;
}

function reduce(points, max) {
  if (points.length <= max) return points;
  // Never draw a line across a gap, even when the gap itself was sampled out.
  const picked = lttb(points, max);
  const out = [];
  let i = 0,
    gap;
  for (const p of picked) {
    while (points[i] !== p) {
      if (points[i].v == null) gap = points[i];
      i++;
    }
    if (gap && out.at(-1)?.v != null && p.v != null) out.push(gap);
    out.push(p);
    i++;
    gap = null;
  }
  return out;
}

function bucket(t, window) {
  const n = BigInt(t);
  return (n >= 0n ? n / window : (n - window + 1n) / window) * window;
}

async function makeSeries(rows, spec, q, signal) {
  const { columns, table, tags, truncated } = spec;
  const op = q.op || 'raw';
  if (!['raw', 'min', 'max', 'avg', 'count'].includes(op)) throw Error(t('aggregation'));
  const value = op === 'raw' ? '1' : String(q.window ?? '').trim();
  const window = /^\d+$/.test(value) ? BigInt(value) : 0n;
  if (window < 1n) throw Error(t('window'));
  const max = Math.min(10000, Math.max(20, Math.floor(Number(q.points) || 1000)));
  const series = [],
    selected = [];
  const sourceByName = new Map(spec.sources.map((s) => [s.name, s]));
  for (const [i, c] of columns.entries()) {
    if (c.kind !== 'FIELD' || (q.chartFields?.length && !q.chartFields.includes(c.name))) continue;
    if (op !== 'count' && !['INT32', 'INT64', 'DOUBLE', 'FLOAT', 'BOOLEAN', 'TIMESTAMP'].includes(c.type))
      continue;
    selected.push(i);
  }
  let prev,
    active = [],
    n = 0,
    omitted = 0;
  const append = (s, p) => {
    s.data.push(p);
    s.count++;
    if (s.data.length > max * 6) s.data = reduce(s.data, max * 2);
  };
  const flush = (s) => {
    const w = s.current;
    if (!w) return;
    const v = op === 'count' ? w.n : !w.n ? null : op === 'avg' ? w.avg : w.extreme;
    append(s, { t: String(w.start), v, id: w.id, n: w.n, end: String(w.start + window - 1n) });
    s.current = null;
  };
  const finish = () => {
    for (const s of active) {
      flush(s);
      if (!s.seen) continue;
      s.data = reduce(s.data, max);
      series.push(s);
    }
  };
  const cap = Math.min(64, Math.max(1, Math.floor(100000 / max)));
  for (const r of rows) {
    if (++n % 8192 === 0) {
      await tick();
      signal?.throwIfAborted();
    }
    if (r.entity !== prev) {
      finish();
      prev = r.entity;
      const names = table
        ? JSON.parse(prev)
            .map((v, i) => tags[i].name + '=' + (v === null ? 'NULL' : JSON.stringify(v)))
            .join(', ')
        : prev;
      const source = table ? spec.sources[0] : sourceByName.get(prev);
      const indices = selected.filter((i) => source.types.get(columns[i].name) === columns[i].type);
      const allowed = indices.slice(0, Math.max(0, cap - series.length));
      omitted += indices.length - allowed.length;
      active = allowed.map((i) => ({
        index: i,
        name: [names, columns[i].key].filter(Boolean).join(' · '),
        count: 0,
        data: [],
        seen: false,
      }));
    }
    const t = r.values[0];
    for (const s of active) {
      const raw = r.values[s.index];
      // Non-finite values remain visible in the grid and in exports. Treat
      // them as graph gaps, but include them in the non-null count.
      const v = op !== 'count' && raw != null && !Number.isFinite(Number(raw)) ? null : raw;
      if (v != null || op === 'count') s.seen = true;
      if (op === 'raw') {
        append(s, { t, v, id: r.id });
        continue;
      }
      const start = bucket(t, window);
      if (start !== s.current?.start) {
        flush(s);
        s.current = { start, id: r.id, n: 0, avg: 0, extreme: null };
      }
      if (v == null) continue;
      const w = s.current;
      w.n++;
      w.avg += (Number(v) - w.avg) / w.n;
      const num = (a) => (typeof a === 'string' ? BigInt(a) : Number(a));
      if (
        w.extreme === null ||
        (op === 'min' && num(v) < num(w.extreme)) ||
        (op === 'max' && num(v) > num(w.extreme))
      ) {
        w.extreme = v;
        w.id = r.id;
      }
    }
  }
  finish();
  return { series, omitted, truncated, op, sampled: series.some((s) => s.count > max) };
}
module.exports = { makeSeries, lttb, bucket };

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

const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setImmediate: tick } = require('node:timers/promises');
const { readerText: t } = require('./i18n');
const { collect, sketch } = require('./cli');
const { NativeReader, executable } = require('./native');
const { makeSeries } = require('./series');

const numeric = new Set(['INT32', 'INT64', 'FLOAT', 'DOUBLE', 'TIMESTAMP']);
const integer = new Set(['INT64', 'TIMESTAMP']);
const present = (v) => v !== undefined && v !== null && v !== '';
const bounded = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const limit = 5000;

function int64(value) {
  if (!/^-?\d{1,19}$/.test(String(value))) throw Error(t('integer'));
  const n = BigInt(value);
  if (BigInt.asIntN(64, n) !== n) throw Error(t('int64'));
  return n;
}
function toDB(v, col) {
  if (v == null) return null;
  // SQLite canonicalizes NaN to NULL. A text sentinel in a REAL column keeps them distinct.
  if (Number.isNaN(v)) return 'NaN';
  if (integer.has(col.type)) return typeof v === 'bigint' ? v : int64(v);
  if (col.type === 'BOOLEAN') return Number(v);
  return v;
}
function fromDB(v, col) {
  if (v == null) return null;
  if (col.type === 'BOOLEAN') return !!v;
  if (typeof v === 'number' && !Number.isFinite(v)) return String(v);
  if (typeof v === 'bigint') return integer.has(col.type) ? String(v) : Number(v);
  return v;
}

function csv(v) {
  if (v == null) return '\\N';
  let s = String(v);
  if (s.startsWith('\\')) s = '\\' + s;
  return /[",\r\n]/.test(s) || !s ? '"' + s.replaceAll('"', '""') + '"' : s;
}

function normalize(catalog, q) {
  const table = catalog.model === 'table';
  const names = new Set(q.objects);
  const selected = catalog.objects.filter((o) => names.has(o.name));
  if (!selected.length || selected.length !== names.size || (table && selected.length !== 1))
    throw Error(t('selection'));
  const wanted = new Set(q.fields);
  const tags = selected[0].columns.filter((c) => c.kind === 'TAG');
  const fields = new Map();
  const sources = [];
  const start = String(present(q.start) ? int64(q.start) : -(1n << 63n));
  const end = String(present(q.end) ? int64(q.end) : (1n << 63n) - 1n);
  if (BigInt(start) > BigInt(end)) throw Error(t('timeRange'));
  for (const rule of q.tags || []) {
    if (!tags.some((c) => c.name === rule.name) || !['eq', 'neq', 'is-null', 'not-null'].includes(rule.op))
      throw Error(t('tag'));
  }
  // A single indexed device is an AND of its TAGs. Pushing this filter
  // down lets the native reader skip other devices before populating SQLite.
  let filters = q.tags || [];
  let any = q.match === 'any';
  if (
    q.full === true &&
    !filters.length &&
    q.entities?.length === 1 &&
    selected[0].devices?.includes(q.entities[0]) &&
    tags.length <= 512 // TSFILE_MAX_EXPRESSION_DEPTH
  ) {
    const values = JSON.parse(q.entities[0]);
    filters = tags.map(({ name }, i) => ({
      name,
      op: values[i] === null ? 'is-null' : 'eq',
      value: values[i],
    }));
    any = false;
  }
  for (const item of selected) {
    const all = item.columns.filter((c) => c.kind === 'FIELD');
    const cols = all.filter((c) => !wanted.size || wanted.has(c.name));
    if (!cols.length) continue;
    for (const c of cols) {
      const key = JSON.stringify([c.name, c.type]);
      fields.set(key, c);
    }
    sources.push({
      name: item.name,
      table,
      names: [...tags, ...cols].map((c) => c.name),
      start,
      end,
      tags: filters,
      any,
      types: new Map(cols.map((c) => [c.name, c.type])),
    });
  }
  if (!sources.length) throw Error(t('noMeasurements'));
  const columns = [{ name: 'time', kind: 'TIME', type: 'TIMESTAMP' }];
  if (!table) columns.push({ name: 'device', kind: 'DEVICE', type: 'STRING' });
  columns.push(...[...tags, ...fields.values()].map((c) => ({ ...c })));
  if (columns.length > 1998) throw Error(t('tooManyColumns'));
  const used = new Set();
  for (const c of columns) {
    let key = c.name;
    if (used.has(key)) key += ' [' + c.type + ']';
    while (used.has(key)) key += '_';
    c.key = key;
    used.add(key);
  }
  const full = q.full === true;
  return { table, tags, columns, sources, full, key: JSON.stringify([sources, full]) };
}

function plan(columns, q) {
  const predicates = [],
    params = [];
  if (q.entities?.length) {
    predicates.push('d IN (SELECT value FROM json_each(?))');
    params.push(JSON.stringify(q.entities));
  }
  if (present(q.min) || present(q.max)) {
    if (present(q.min) && present(q.max) && Number(q.min) > Number(q.max)) throw Error(t('bounds'));
    const terms = [];
    for (const [i, c] of columns.entries()) {
      if (c.kind !== 'FIELD' || !numeric.has(c.type) || (q.valueField && c.name !== q.valueField)) continue;
      const bounds = [];
      if (c.type === 'DOUBLE' || c.type === 'FLOAT') bounds.push('c' + i + " <> 'NaN'");
      for (const key of ['min', 'max']) {
        if (!present(q[key])) continue;
        const v = String(q[key]).trim();
        if (!v || !Number.isFinite(Number(v))) throw Error(t('numericRange'));
        const val = /^-?\d+$/.test(v) && integer.has(c.type) ? int64(v) : Number(v);
        params.push(val);
        bounds.push('c' + i + (key === 'min' ? '>=' : '<=') + '?');
      }
      terms.push('(' + bounds.join(' AND ') + ')');
    }
    if (!terms.length) throw Error(t('numericColumn'));
    predicates.push('(' + terms.join(' OR ') + ')');
  }
  const index = bounded(q.sort?.index, 0, columns.length - 1) ? q.sort.index : 0;
  const order = ' ORDER BY c' + index + (q.sort?.desc ? ' DESC' : ' ASC') + ' NULLS LAST, id';
  return { where: predicates.length ? ' WHERE ' + predicates.join(' AND ') : '', order, params };
}

class Reader {
  constructor(file, bin = executable('tsfile-viewer'), cli = executable('tsfile-cli')) {
    this.file = file;
    this.bin = cli;
    this.native = new NativeReader(file, bin);
  }
  async dispose() {
    this.db?.close();
    this.db = null;
    this.cache = null;
    await this.native.close();
  }
  async open(signal) {
    await this.dispose();
    this.layout = null;
    this.statsCache = null;
    const catalog = await this.native.open(signal);
    const handle = await fs.promises.open(this.file, 'r');
    try {
      const { size } = await handle.stat();
      const header = Buffer.alloc(7);
      const { bytesRead } = await handle.read(header, 0, 7, 0);
      if (bytesRead !== 7) throw Error(t('header'));
      this.catalog = {
        ...catalog,
        size_bytes: String(size),
        format_version: String(header[6]),
        name: path.basename(this.file),
      };
      return this.catalog;
    } finally {
      await handle.close();
    }
  }
  // The table C schema contains types and roles but no codec descriptions.
  async codecs(signal) {
    const rows = await collect({ file: this.file, bin: this.bin, signal }, ['schema']);
    const byTable = new Map(
      this.catalog.objects.map((o) => [o.name, new Map(o.columns.map((c) => [c.name, c]))])
    );
    for (const row of rows) {
      const col = byTable.get(row.object)?.get(row.column);
      if (col) Object.assign(col, { encoding: row.encoding, compression: row.compression });
    }
    return this.catalog;
  }
  async structure(signal) {
    return (this.layout ??= await sketch({ file: this.file, bin: this.bin, signal }));
  }
  async statistics(signal) {
    return (this.statsCache ??= await collect({ file: this.file, bin: this.bin, signal }, ['stats']));
  }

  // The anonymous SQLite database is private to this worker and disappears on close.
  // All column identifiers are generated ordinals. No file identifiers become SQL.
  async load(q, signal, progress) {
    const spec = normalize(this.catalog, q);
    if (this.cache?.key === spec.key) return;
    const { columns, sources, tags, table, full } = spec;
    const db = new DatabaseSync('');
    let truncated = false,
      n = 0;
    try {
      db.exec('PRAGMA cache_size=-16384; PRAGMA temp_store=FILE; PRAGMA journal_mode=OFF');
      const definitions = columns.map(
        (c, i) =>
          'c' +
          i +
          ' ' +
          (integer.has(c.type) || ['BOOLEAN', 'INT32'].includes(c.type)
            ? 'INTEGER'
            : numeric.has(c.type)
              ? 'REAL'
              : 'TEXT')
      );
      db.exec('CREATE TABLE data (id INTEGER PRIMARY KEY,d TEXT,' + definitions.join(',') + ');BEGIN');
      const insert = db.prepare('INSERT INTO data VALUES(NULL,?,' + columns.map(() => '?').join(',') + ')');
      for (const src of sources) {
        let local = 0;
        for await (const row of this.native.query(src, full ? -1 : limit + 1, signal)) {
          if (!full && ++local > limit) {
            truncated = true;
            continue;
          }
          const entity = table ? JSON.stringify(tags.map((c) => row[c.name])) : src.name;
          const cells = columns.map((c) => {
            if (c.kind === 'DEVICE') return src.name;
            if (c.kind === 'FIELD' && src.types.get(c.name) !== c.type) return null;
            return toDB(row[c.name], c);
          });
          insert.run(entity, ...cells);
          if (++n % 8192 === 0) {
            progress?.(n);
            await tick();
            signal?.throwIfAborted();
          }
        }
      }
      db.exec('COMMIT');
      const entities =
        table && tags.length
          ? db
              .prepare('SELECT DISTINCT d FROM data ORDER BY d')
              .all()
              .map((r) => r.d)
          : [];
      this.db?.close();
      this.db = db;
      this.cache = { ...spec, truncated, entities };
    } catch (e) {
      db.close();
      throw e;
    }
  }

  *iterate(sql, params) {
    const stmt = this.db.prepare(sql);
    stmt.setReadBigInts(true);
    for (const row of stmt.iterate(...params)) {
      yield {
        id: Number(row.id),
        entity: row.d,
        values: this.cache.columns.map((c, i) => fromDB(row['c' + i], c)),
      };
    }
  }

  async query(q, signal, progress) {
    await this.load(q, signal, progress);
    const { columns, truncated, entities } = this.cache;
    const { where, order, params } = plan(columns, q);
    const total = this.db.prepare('SELECT COUNT(*) AS n FROM data' + where).get(...params).n;
    const size = bounded(q.size, 1, 1000) ? q.size : 100;
    let offset = bounded(q.offset, 0, Number.MAX_SAFE_INTEGER) ? q.offset : 0;
    if (bounded(q.locate, 1, Number.MAX_SAFE_INTEGER)) {
      const p = this.db
        .prepare(
          'SELECT pos FROM (SELECT id,row_number() OVER (' +
            order +
            ')-1 AS pos FROM data' +
            where +
            ') WHERE id=?'
        )
        .get(...params, q.locate);
      if (p) offset = Math.floor(p.pos / size) * size;
    }
    if (offset >= total) offset = 0;
    const rows = [
      ...this.iterate('SELECT * FROM data' + where + order + ' LIMIT ? OFFSET ?', [...params, size, offset]),
    ];
    return { columns, total, size, offset, rows, entities, truncated };
  }
  async chart(q, signal, progress) {
    await this.load(q, signal, progress);
    const { where, params } = plan(this.cache.columns, q);
    const rows = this.iterate('SELECT * FROM data' + where + ' ORDER BY d,c0,id', params);
    return makeSeries(rows, this.cache, q, signal);
  }
  async export(q, file, signal, progress) {
    await this.load({ ...q, full: true }, signal, progress);
    const { where, order, params } = plan(this.cache.columns, q);
    const keys = this.cache.columns.map((c) => c.key);
    const temp = path.join(path.dirname(file), '.tsfile-' + randomUUID() + '.tmp');
    const json = file.toLowerCase().endsWith('.json');
    const handle = await fs.promises.open(temp, 'wx', 0o600);
    let count = 0,
      buffer = json ? '[\n' : keys.map(csv).join(',') + '\r\n';
    try {
      for (const { values } of this.iterate('SELECT * FROM data' + where + order, params)) {
        signal?.throwIfAborted();
        if (json)
          buffer +=
            (count ? ',\n' : '') + JSON.stringify(Object.fromEntries(keys.map((k, i) => [k, values[i]])));
        else buffer += values.map(csv).join(',') + '\r\n';
        count++;
        if (buffer.length >= 131072) {
          await handle.writeFile(buffer);
          buffer = '';
        }
      }
      await handle.writeFile(buffer + (json ? '\n]\n' : ''));
      await handle.close();
      signal?.throwIfAborted();
      await fs.promises.rename(temp, file);
      return count;
    } finally {
      await handle.close();
      await fs.promises.rm(temp, { force: true });
    }
  }
}

module.exports = { Reader, int64, plan, csv };

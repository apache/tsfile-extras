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

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Reader, int64, csv } = require('../src/reader');
const { lttb, bucket } = require('../src/series');
const bin = path.resolve(
  __dirname,
  '../runtime/bin/tsfile-cli' + (process.platform === 'win32' ? '.exe' : '')
);
const sample = (model) => path.resolve(__dirname, './fixtures/complex_' + model + '.tsfile');

function reader(t, file) {
  const r = new Reader(file);
  t.after(() => r.dispose());
  return r;
}
function temporaryReader(t, name) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tsfile editor '));
  // Node runs after hooks in registration order. Windows keeps the
  // input locked until the native reader process has exited.
  const r = reader(t, path.join(d, name));
  t.after(() => fs.rmSync(d, { force: true, recursive: true, maxRetries: 5 }));
  return r;
}
function generate(file, lines) {
  execFileSync(
    bin,
    [
      'write',
      '--table',
      'pumps',
      '--tag',
      'site',
      'STRING',
      '--tag',
      'unit',
      'STRING',
      '--field',
      'temp',
      'DOUBLE',
      '--field',
      'ticks',
      'INT64',
      '--field',
      'label',
      'STRING',
      '--stdin',
      '-o',
      file,
    ],
    { input: 'time,site,unit,temp,ticks,label\n' + lines.join('\n') + '\n' }
  );
}

test('multi-device tree: align only fields that exist, project, sort, locate and page', async (t) => {
  const r = reader(t, sample('tree'));
  const catalog = await r.open();
  assert.equal(catalog.model, 'tree');
  assert.equal(catalog.objects.length, 3);
  const q = { objects: catalog.objects.map((o) => o.name), size: 4 };
  let data = await r.query(q);
  assert.equal(data.total, 60);
  assert.equal(data.columns.length, 13);
  assert.deepEqual(data.rows[0].values.slice(0, 6), ['0', 'root.t3', true, 10.5, 'xx_0', null]);
  assert.equal(data.rows[1].values[7], 'value_0');
  assert.equal((await r.chart(q)).series.length, 8);
  data = await r.query({
    ...q,
    fields: ['m1', 'm3'],
    start: '3',
    end: '10',
    min: '4',
    max: '8',
    sort: { index: 2, desc: true },
  });
  assert.equal(data.total, 5);
  assert.deepEqual(data.rows[0].values, ['8', 'root.test.d1', 8, 'value_8']);
  const selected = data.rows[0].id;
  data = await r.query({ ...q, fields: ['m1', 'm3'], start: '3', end: '10', locate: selected });
  assert.equal(data.offset, 4);
  assert.equal(data.rows[1].values[0], '8');
  await assert.rejects(r.query({ ...q, start: '9', end: '1' }), /Start time/);
  await assert.rejects(r.query({ ...q, objects: ['missing'] }), /valid table or device/);
});

test('table: exact TAGs, SQL NULL, empty string and literal null are different', async (t) => {
  const r = reader(t, sample('table'));
  const catalog = await r.open();
  assert.equal(catalog.model, 'table');
  assert.equal(catalog.objects.length, 2);
  assert.deepEqual(
    catalog.objects.map((o) => o.deviceCount),
    [1, 20]
  );
  const q = { objects: ['table2'] };
  let d = await r.query(q);
  assert.equal(d.entities.length, 20);
  assert.deepEqual(new Set(catalog.objects[1].devices), new Set(d.entities));
  assert.deepEqual(
    d.rows.slice(0, 3).map((row) => row.values[1]),
    [null, '', 'null']
  );
  for (const row of d.rows.slice(0, 3)) {
    const single = await r.query({ ...q, full: true, entities: [row.entity], match: 'any' });
    assert.deepEqual(single.entities, [row.entity]);
    assert.deepEqual(single.rows[0].values, row.values);
  }
  for (const [op, value, time] of [
    ['is-null', '', '0'],
    ['eq', '', '1'],
    ['eq', 'null', '2'],
  ]) {
    const tags = [{ name: 'site', op, value }];
    d = await r.query({ ...q, tags });
    assert.equal(d.total, 1);
    assert.equal(d.rows[0].values[0], time);
  }
  const tags = [
    { name: 'rack', op: 'eq', value: 'rack1' },
    { name: 'rack', op: 'eq', value: 'rack3' },
  ];
  assert.equal((await r.query({ ...q, tags, match: 'any' })).total, 2);
  assert.equal((await r.query({ ...q, tags, match: 'all' })).total, 0);
  assert.equal((await r.query({ ...q, min: 1, max: 3 })).total, 2);
  assert.equal((await r.chart(q)).series.length, 15);
  const t1 = await r.query({ objects: ['table1'] });
  assert.equal(typeof t1.rows[0].values[1], 'string');
});

test('schema, stats, group, chunk and page details for both models', async (t) => {
  for (const [model, groups, chunks] of [
    ['tree', 3, 11],
    ['table', 21, 42],
  ]) {
    const r = reader(t, sample(model));
    await r.open();
    const layout = await r.structure();
    assert.deepEqual(
      [layout.groups.length, layout.chunks.length, layout.pages.length, layout.lo, layout.hi],
      [groups, chunks, chunks, '0', '19']
    );
    assert.ok(layout.chunks.every((c) => c.ratio > 0 && c.size > 0 && c.pages === 1));
    const stats = await r.statistics();
    assert.equal(stats.find((c) => c.field === (model === 'tree' ? 'm1' : 'value')).non_null_count, '20');
  }
});

test('full identity separates curves, preserves null gaps and computes windows', async (t) => {
  const r = temporaryReader(t, 'pumps test.tsfile');
  const file = r.file;
  generate(file, ['0,A,01,2,1,a', '1,A,01,4,2,b', '2,A,01,\\N,3,c', '0,B,01,10,10,x', '1,B,01,20,20,y']);
  await r.open();
  const q = { objects: ['pumps'], fields: ['temp'], window: '2' };
  const d = await r.query(q);
  assert.equal(d.total, 5);
  assert.equal((await r.query({ ...q, entities: [d.entities[1]] })).total, 2);
  const raw = await r.chart(q);
  assert.deepEqual(
    raw.series.map((s) => s.data.map((p) => p.v)),
    [
      [2, 4, null],
      [10, 20],
    ]
  );
  for (const [op, expected] of [
    ['min', 2],
    ['max', 4],
    ['avg', 3],
    ['count', 2],
  ]) {
    const s = (await r.chart({ ...q, op })).series[0];
    assert.equal(s.data[0].v, expected);
    assert.equal(s.data[1].v, op === 'count' ? 0 : null);
    assert.equal(s.data[0].end, '1');
  }
  assert.equal(bucket('-1', 10n), -10n);
  assert.equal(bucket('-10', 10n), -10n);
});

test('exact 64-bit data, nanosecond times, filtered CSV and JSON beyond first page', async (t) => {
  const r = temporaryReader(t, 'ns.tsfile');
  const file = r.file,
    dir = path.dirname(file),
    base = 1700000000000000000n;
  generate(
    file,
    Array.from({ length: 8 }, (_, i) =>
      [base + BigInt(i), 'A', '01', i, base + BigInt(i), '"a,""b"'].join(',')
    )
  );
  await r.open();
  const q = {
    objects: ['pumps'],
    size: 1,
    valueField: 'ticks',
    min: String(base + 3n),
    max: String(base + 5n),
  };
  const d = await r.query(q);
  assert.equal(d.total, 3);
  assert.equal(d.rows.length, 1);
  assert.equal(d.rows[0].values[0], String(base + 3n));
  assert.equal(d.rows[0].values[4], String(base + 3n));
  assert.equal((await r.chart({ ...q, op: 'max', window: '100' })).series[1].data[0].v, String(base + 5n));
  for (const ext of ['csv', 'json']) {
    const dest = path.join(dir, 'result.' + ext);
    assert.equal(await r.export(q, dest), 3);
    const text = fs.readFileSync(dest, 'utf8');
    if (ext === 'json')
      assert.deepEqual(
        JSON.parse(text).map((row) => row.ticks),
        [3n, 4n, 5n].map((n) => String(base + n))
      );
    else {
      assert.ok(text.includes('"a,""b"'));
      assert.equal(text.trim().split('\r\n').length, 4);
    }
  }
  assert.deepEqual([csv(null), csv(''), csv('null'), csv('\\N')], ['\\N', '""', 'null', '\\\\N']);
  assert.throws(() => int64('9223372036854775808'));
});

test('large preview, complete scan, LTTB, statistics and cancellation', async (t) => {
  const r = temporaryReader(t, 'many.tsfile');
  const file = r.file;
  generate(
    file,
    Array.from({ length: 24000 }, (_, i) => [i, 'A', '01', i === 12345 ? 100 : i % 7, i, 'v'].join(','))
  );
  await r.open();
  const q = { objects: ['pumps'], fields: ['temp'], points: 100 };
  const initial = await r.query(q);
  assert.equal(initial.total, 5000);
  assert.ok(initial.truncated);
  const ctl = new AbortController();
  await assert.rejects(
    r.query({ ...q, full: true }, ctl.signal, () => ctl.abort()),
    { name: 'AbortError' }
  );
  assert.equal((await r.query(q)).total, 5000);
  const full = await r.query({ ...q, full: true });
  assert.equal(full.total, 24000);
  assert.equal(full.truncated, false);
  const result = await r.chart({ ...q, full: true });
  assert.ok(result.sampled);
  assert.equal(result.series[0].data.length, 100);
  assert.ok(result.series[0].data.some((p) => p.v === 100));
  assert.equal(result.series[0].data.at(-1).t, '23999');
  assert.ok((await r.structure()).pages.length >= 4);
  const series = Array.from({ length: 60 }, (_, i) => ({
    t: String(1800000000000000000n + BigInt(i)),
    v: i === 40 ? 10 : 1,
  }));
  assert.ok(lttb(series, 8).includes(series[40]));
});

test('malformed file and a missing executable give errors', async (t) => {
  const r = temporaryReader(t, 'bad.tsfile');
  const file = r.file,
    dir = path.dirname(file);
  fs.writeFileSync(file, 'This is not a TsFile');
  await assert.rejects(r.open(), /error|corrupt|failed/i);
  await assert.rejects(new Reader(file, path.join(dir, 'absent')).open(), /ENOENT/);
});

test('worker validation follows the editor language and preserves native error details', async (t) => {
  const { Worker } = require('node:worker_threads');
  const { once } = require('node:events');
  const { translator } = require('../src/i18n');
  const file = path.join(__dirname, 'fixtures', 'complex_tree.tsfile');
  for (const language of ['en', 'zh-CN']) {
    const worker = new Worker(path.resolve(__dirname, '../src/worker.js'), {
      workerData: { file, language },
    });
    t.after(async () => {
      const exit = once(worker, 'exit');
      worker.postMessage({ type: 'close' });
      await exit;
    });
    const request = async (type, q) => {
      const reply = once(worker, 'message');
      worker.postMessage({ id: 1, type, q });
      return (await reply)[0];
    };
    const { result } = await request('open');
    const objects = [result.objects[0].name];
    const range = await request('query', { objects, start: '2', end: '1' });
    const window = await request('query', { objects, draw: true, op: 'avg', window: '1.5' });
    const chinese = language === 'zh-CN';
    assert.match(range.error, chinese ? /开始时间/ : /Start time/);
    assert.match(window.error, chinese ? /聚合窗口/ : /aggregation window/);
    const detail = 'TsFile error (42) · {0} $&';
    assert.ok(translator(language)('backend', detail).endsWith(detail));
  }
});

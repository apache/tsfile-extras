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

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plans, scan } from '../web/model.js';
import { cell, importSheets, sheetNames, tiles } from '../web/workbook.js';
import { mockOffice } from './host.js';

function fakeReader(sources) {
  let pending;
  return {
    query(name) {
      const [columns, ...rows] = sources[name];
      pending = rows;
      return columns;
    },
    read(limit) { return pending.splice(0, limit); },
  };
}

test('tree merges sparse measurements by exact name, reorders metadata and preserves equal times', () => {
  const [tree] = plans({ model: 'tree', objects: [
    { name: 'root.b', columns: ['x', 'rpm', 'DeviceId'] },
    { name: 'root.a', columns: ['Time', 'x'] },
  ] });
  assert.deepEqual(tree.headers, ['Time', 'DeviceId', 'Time (2)', 'x', 'rpm', 'DeviceId (2)']);
  const data = {
    'root.a': [['x', 'Time'], ['1', 42, null], ['2', null, 60]],
    'root.b': [['DeviceId', 'x', 'rpm'], ['1', 'd', 'off', 3]],
  };
  const expected = [
    ['1', 'root.a', null, 42, null, null],
    ['2', 'root.a', 60, null, null, null],
    ['1', 'root.b', null, 'off', 3, 'd'],
  ];
  assert.deepEqual([...scan(fakeReader(data), tree, 2)].flat(), expected.slice(0, 2));
  assert.deepEqual([...scan(fakeReader(data), tree)].flat(), expected);
});

test('table plans are independent and mismatched query columns fail before a row is written', () => {
  const sheets = plans({ model: 'table', objects: [
    { name: 'z', columns: ['other'] }, { name: 'a', columns: ['__proto__', 't'] },
  ] });
  assert.deepEqual(sheets.map((p) => p.headers), [['Time', '__proto__', 't'], ['Time', 'other']]);
  const reader = fakeReader({ a: [['t', '__proto__'], ['0', true, 'A']] });
  assert.deepEqual([...scan(reader, sheets[0])], [[['0', 'A', true]]]);
  assert.throws(() => [...scan(fakeReader({ z: [['wrong']] }), sheets[1])], /schema/);
  assert.throws(() => [...scan(reader, { ...sheets[0], headers: Array(16385) })], /tooWide/);
});

test('new sheet names respect reserved names, Unicode, length, apostrophes and case', () => {
  const next = sheetNames(['A', 'A (2)']);
  assert.equal(next('a'), 'a (3)');
  assert.equal(next("'floor:/\\?*[]'"), 'floor_______');
  assert.equal(next('History'), 'History (2)');
  assert.equal(next("''"), 'TsFile');
  const long = '泵'.repeat(30) + '🔧';
  assert.equal(next(long), '泵'.repeat(30));
  assert.equal(next(long), '泵'.repeat(27) + ' (2)');
});

test('literal formulas, large integers, nulls, empty text and non-finite numbers have explicit cell types', () => {
  for (const s of ['=SUM(A1)', '+1', '-1', '@cmd', '0001', '9223372036854775807', '']) {
    assert.deepEqual(cell(s), { type: 'String', basicValue: s });
  }
  assert.deepEqual(cell(null), { type: 'Empty' });
  assert.deepEqual(cell(false), { type: 'Boolean', basicValue: false });
  assert.deepEqual(cell(-12), { type: 'Double', basicValue: -12 });
  assert.deepEqual(cell(Infinity), { type: 'String', basicValue: 'Infinity' });
  assert.throws(() => cell('a'.repeat(32768)), /cellLimit/);
  assert.throws(() => cell('a\0b'), /cellLimit/);
});

test('large UTF-8 payloads split horizontally and vertically without loss', () => {
  const row = Array(25).fill(cell('测'.repeat(32000)));
  const pieces = [...tiles([row, row], 20)];
  assert.deepEqual(pieces.map((p) => [p.row, p.col]), [[20, 0], [20, 12], [21, 0], [21, 12]]);
  for (const p of pieces) assert.ok(Buffer.byteLength(JSON.stringify(p.matrix)) < 2 * 1024 * 1024);
});

const selection = [{ index: 1, name: 'table1', headers: ['Time', 'value'] }];
const noop = () => {};

test('long strings use individual typed assignments without disturbing adjacent cells', async () => {
  const excel = mockOffice();
  const sheets = excel.context.workbook.worksheets;
  const create = sheets.add;
  const singles = [];
  sheets.add = (name) => {
    const sheet = create(name);
    const range = sheet.getRangeByIndexes;
    sheet.getRangeByIndexes = (row, col, height, width) => {
      const target = range(row, col, height, width);
      return {
        format: target.format,
        set valuesAsJson(matrix) {
          if (height * width === 1) singles.push([row, col, matrix[0][0].type]);
          else assert.ok(matrix.flat().every((v) => (v.basicValue?.length ?? 0) <= 16384));
          target.valuesAsJson = matrix;
        },
      };
    };
    return sheet;
  };
  const rows = [['1', 'short'], ['2', '=' + 'x'.repeat(32766)], ['3', '泵'.repeat(20000)], ['4', null]];
  const reader = { async *rows() { yield rows; } };
  await importSheets(excel, reader, selection, new AbortController().signal, noop);
  assert.deepEqual(singles, [[2, 1, 'String'], [3, 1, 'String']]);
  assert.deepEqual(sheets.items[1].data, [selection[0].headers, ...rows]);
});

test('failure and cancellation remove only worksheets created by the active import', async () => {
  for (const mode of ['cancelled', 'read error', 'cellLimit']) {
    const excel = mockOffice();
    const items = excel.context.workbook.worksheets.items;
    const controller = new AbortController();
    const reader = {
      async *rows(index) {
        assert.equal(index, 1);
        yield [['0', 5]];
        items.push({ id: 'someone-else', name: 'Notes' });
        if (mode === 'read error') throw Error(mode);
        if (mode === 'cancelled') controller.abort(Error(mode));
        yield [['1', 'a'.repeat(32768)]];
      },
    };
    await assert.rejects(importSheets(excel, reader, selection, controller.signal, noop), new RegExp(mode));
    assert.deepEqual(items.map((s) => s.name), ['Table1', 'Notes']);
  }
});

test('cancelling during the final sync rolls back all newly visible sheets', async () => {
  const excel = mockOffice();
  const items = excel.context.workbook.worksheets.items;
  const controller = new AbortController();
  const reader = { async *rows() { yield [['7', 11]]; } };
  const tables = [...selection, { ...selection[0], index: 2, name: 'table2' }];
  excel.context.sync = async () => {
    if (items.some((sheet) => sheet.active)) controller.abort(Error('cancelled'));
  };
  await assert.rejects(importSheets(excel, reader, tables, controller.signal, noop), /cancelled/);
  assert.deepEqual(items.map((sheet) => sheet.name), ['Table1']);
});

test('a schema-only table produces a visible header, preserving existing sheets', async () => {
  const excel = mockOffice();
  const reader = { async *rows() {} };
  const result = await importSheets(excel, reader, selection, new AbortController().signal, noop);
  assert.deepEqual(result, { total: 0, names: ['table1 (2)'] });
  const sheet = excel.context.workbook.worksheets.items[1];
  assert.deepEqual(sheet.data, [['Time', 'value']]);
  assert.equal(sheet.visibility, 'Visible');
  assert.equal(sheet.frozen, 1);
  assert.equal(sheet.active, true);
});

test('the row after a full page starts a new sheet with the same header', async () => {
  const excel = mockOffice();
  const sheets = excel.context.workbook.worksheets;
  const create = sheets.add;
  // Retain only page boundaries so this test does not store a million cells.
  sheets.add = (name) => {
    const sheet = create(name);
    const range = sheet.getRangeByIndexes;
    sheet.getRangeByIndexes = (row, col, height, width) => {
      const target = range(row, col, height, width);
      if (!row) return target;
      return {
        set valuesAsJson(matrix) {
          assert.equal(row, (sheet.last ?? 0) + 1);
          sheet.last = row + matrix.length - 1;
          sheet.tail = matrix.at(-1)[1].basicValue;
        },
      };
    };
    return sheet;
  };
  const reader = {
    async *rows() {
      const batch = Array(4096).fill(['0', 0]);
      for (let i = 0; i < 255; ++i) yield batch;
      yield [...batch.slice(0, -1), ['1', 42]];
    },
  };
  const result = await importSheets(excel, reader, selection, new AbortController().signal, noop);
  assert.deepEqual(result, { total: 1048576, names: ['table1 (2)', 'table1 (3)'] });
  const [, first, second] = sheets.items;
  assert.equal(first.last, 1048575);
  assert.equal(second.last, 1);
  assert.equal(second.tail, 42);
  assert.deepEqual(second.data[0], first.data[0]);
});

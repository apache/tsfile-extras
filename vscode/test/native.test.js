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
const { Readable } = require('node:stream');
const { Reader } = require('../src/reader');
const { frames, executable } = require('../src/native');

test('split pipe frames, including split lengths and empty terminators', async () => {
  const bytes = Buffer.from([3, 0, 0, 0, 32, 0, 10, 0, 0, 0, 0]);
  for (let i = 1; i < bytes.length; i++) {
    const input = frames(Readable.from([bytes.subarray(0, i), bytes.subarray(i)]));
    assert.deepEqual((await input.next()).value.data, bytes.subarray(4, 7));
    assert.deepEqual(await input.next(), { done: false, value: null });
    assert.ok((await input.next()).done);
  }
});

test('queries reuse one process and preserve special values without CLI or Python', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tsfile values '));
  const file = path.join(dir, 'floating point.tsfile');
  const r = new Reader(file, executable('tsfile-viewer'), path.join(dir, 'absent-cli'));
  t.after(async () => {
    await r.dispose();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const cases = ['NaN', 'Inf', '-Inf', '\\N', '1.5'];
  execFileSync(
    executable('tsfile-cli'),
    [
      'write',
      '--table',
      'test',
      '--field',
      'x',
      'DOUBLE',
      '--field',
      'y',
      'INT32',
      '--encoding',
      'DOUBLE',
      'PLAIN',
      '--stdin',
      '-o',
      file,
    ],
    {
      input: 'time,x,y\n' + cases.map((x, i) => [i, x, i].join(',')).join('\n') + '\n',
    }
  );
  await r.open();
  const pid = r.native.child.pid;
  const q = { objects: ['test'] };
  const expected = ['NaN', 'Infinity', '-Infinity', null, 1.5];
  assert.deepEqual(
    (await r.query(q)).rows.map((row) => row.values[1]),
    expected
  );
  assert.equal((await r.query({ ...q, min: '0', valueField: 'x' })).total, 2);
  assert.equal((await r.query({ ...q, start: '1', end: '3' })).total, 3);
  const dest = path.join(dir, 'results.json');
  await r.export(q, dest);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(dest, 'utf8')).map((row) => row.x),
    expected
  );
  await r.export(q, path.join(dir, 'results.csv'));
  assert.match(
    fs.readFileSync(path.join(dir, 'results.csv'), 'utf8'),
    /0,NaN,0\r\n1,Infinity,1\r\n2,-Infinity,2\r\n3,\\N,3/
  );
  assert.equal(r.native.child.pid, pid);
});

test('table codec details are fetched only on demand', async (t) => {
  const r = new Reader(path.join(__dirname, 'fixtures', 'complex_table.tsfile'));
  t.after(() => r.dispose());
  await r.open();
  const catalog = await r.codecs();
  assert.equal(catalog.objects[1].columns[0].encoding, 'PLAIN');
});

test('dispose releases the native file handle before fixture cleanup', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tsfile close '));
  const file = path.join(dir, 'input.tsfile');
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'complex_tree.tsfile'), file);
  const r = new Reader(file);
  t.after(async () => {
    await r.dispose();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  await r.open();
  const process = r.native.child;
  await r.dispose();
  assert.equal(process.exitCode, 0);
  fs.unlinkSync(file);
});

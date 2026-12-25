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

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { JSDOM } = require('jsdom');
const { executable } = require('../src/native');
const { Reader } = require('../src/reader');
const { languageFor } = require('../src/i18n');
const web = (name) => readFileSync(resolve(__dirname, '../web', name), 'utf8');

async function until(predicate) {
  for (let i = 0; i < 600; i++) {
    if (predicate()) return;
    await delay(15);
  }
  assert.ok(predicate(), 'UI did not finish updating: ' + String(predicate));
}
async function setup(t, model, language) {
  let file = resolve(__dirname, './fixtures/complex_' + model + '.tsfile');
  let dir;
  if (model === 'pumps' || model === 'signals') {
    dir = mkdtempSync(resolve(tmpdir(), 'tsfile-viewer-'));
    file = resolve(dir, model + '.tsfile');
    if (model === 'pumps') {
      execFileSync(process.execPath, ['scripts/example.js', file], { cwd: resolve(__dirname, '..') });
    } else {
      const rows = Array.from({ length: 5001 }, (_, i) => i + ',A,1');
      execFileSync(
        executable('tsfile-cli'),
        [
          'write',
          '--table',
          'signals',
          '--tag',
          'timeseries_id',
          'STRING',
          '--field',
          'value',
          'FLOAT',
          '--stdin',
          '-o',
          file,
        ],
        { input: ['time,timeseries_id,value', ...rows, '0,B,999', ''].join('\n') }
      );
    }
  }
  const reader = new Reader(file);
  const dom = new JSDOM(web('index.html').replace('{{language}}', languageFor(language)), {
    runScripts: 'outside-only',
  });
  const w = dom.window,
    doc = w.document,
    $ = (id) => doc.getElementById(id);
  const change = (id, v, event = 'change') => {
    $(id).value = v;
    $(id).dispatchEvent(new w.Event(event, { bubbles: true }));
  };
  const tab = (name) => doc.querySelector('[data-tab="' + name + '"]').click();
  const charts = [],
    events = [];
  w.ResizeObserver = class {
    observe() {}
  };
  w.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  w.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  w.echarts = {
    init: () => ({
      setOption(params) {
        charts.push(params);
      },
      clear() {},
      resize() {},
      on(type, fn) {
        events.push(fn);
      },
    }),
  };
  const failures = [];
  w.addEventListener('error', (event) => failures.push(event.message));
  const api = {
    postMessage: async (msg) => {
      const { type, q, id } = msg;
      try {
        if (type === 'cancel' || type === 'rendered') return;
        if (type === 'saveView') {
          const saved = [{ name: 'filtered', q: JSON.parse(JSON.stringify(q)), unit: msg.unit }];
          w.dispatchEvent(new w.MessageEvent('message', { data: { type: 'views', saved } }));
          return;
        }
        if (type === 'renderError') throw Error(msg.error);
        let result;
        if (type === 'open') result = await reader.open();
        if (type === 'query') {
          result = await reader.query(q);
          if (q.draw) result.chart = await reader.chart(q);
        }
        if (type === 'codecs') result = await reader.codecs();
        if (type === 'stats') result = await reader.statistics();
        if (type === 'structure') result = await reader.structure();
        w.dispatchEvent(new w.MessageEvent('message', { data: { id, type, result } }));
      } catch (e) {
        failures.push(e.message);
      }
    },
  };
  w.acquireVsCodeApi = () => api;
  t.after(async () => {
    w.close();
    await reader.dispose();
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    assert.deepEqual(failures, []);
  });
  // Load the same scripts and message boundary as the packaged Webview.
  const vm = require('node:vm');
  for (const name of ['i18n.js', 'chart.js', 'grid.js', 'viewer.js'])
    vm.runInContext(web(name), dom.getInternalVMContext(), { filename: name });
  await until(() => charts.length);
  return { $, doc, tab, charts, events, change, w, api };
}

test('progress shares the footer with the range, skips fast reads and stops on cancellation', async (t) => {
  const { $, doc, w, api } = await setup(t, 'tree', 'zh-cn');
  const status = doc.querySelector('footer #status');
  for (const id of ['range', 'limited', 'busy', 'cancel', 'message']) assert.ok(status.contains($(id)));
  const range = $('range').textContent;
  const sent = [];
  api.postMessage = (msg) => sent.push(msg);
  const reply = (data) => w.dispatchEvent(new w.MessageEvent('message', { data }));

  $('apply').click();
  assert.ok($('busy').hidden);
  reply({ id: sent.at(-1).id, cancelled: true });
  await delay(250);
  assert.ok($('busy').hidden);

  $('apply').click();
  const { id } = sent.at(-1);
  reply({ id, progress: 8192 });
  reply({ id, progress: 16384 });
  assert.ok($('busy').hidden);
  await until(() => !$('busy').hidden);
  assert.equal($('busy').firstElementChild.textContent, '已读取 ' + (16384).toLocaleString('zh-CN') + ' 行…');
  $('cancel').click();
  assert.equal(sent.at(-1).type, 'cancel');
  assert.ok($('busy').hidden);
  assert.match($('message').textContent, /已取消/);
  $('dismiss').click();
  reply({ id, progress: 32768 });
  await delay(250);
  assert.ok($('busy').hidden && $('message').hidden);
  assert.equal($('range').textContent, range);
  assert.equal($('workspace').getAttribute('aria-busy'), 'false');
});

test('large SVG plots retain line data, isolated markers and the omitted series count', async (t) => {
  const { $, charts, w } = await setup(t, 'tree', 'zh-CN');
  const points = Array.from({ length: 1000 }, (_, i) => ({ t: String(i), v: i }));
  const series = Array.from({ length: 12 }, (_, i) => ({ name: 'device' + i, data: points }));
  series[1].data = points.map((p, i) => (i === 1 || i === 3 ? { ...p, v: null } : p));
  series[2].data = points.slice(0, 2);
  w.createPlot(() => {}).show({ series, omitted: 3, sampled: true }, { unit: 'raw', source: 'ms' });
  const lines = charts.at(-1).series;
  assert.equal(lines[0].showSymbol, false);
  assert.equal(lines[0].data.length, points.length);
  assert.ok(lines[1].showSymbol && lines[2].showSymbol);
  assert.match($('chartNote').textContent, /曲线 12\/15/);
  assert.match($('chartNote').title, /3 条未显示/);
});

test('pumps: checking pressure then temperature plots both stations for each field', async (t) => {
  const { $, charts } = await setup(t, 'pumps');
  const field = (name) =>
    $('fields')
      .querySelector('input[value="' + name + '"]')
      .click();
  field('pressure');
  await until(() => charts.at(-1).series[0].name.endsWith('pressure'));
  field('temperature');
  await until(() => $('rows').textContent.includes('temperature'));
  const lines = charts.at(-1).series;
  assert.equal(lines.length, 4);
  for (const station of ['S1', 'S2']) {
    for (const name of ['temperature', 'pressure'])
      assert.ok(
        lines.some((s) => s.name.includes(station) && s.name.endsWith(name) && s.data.length === 360)
      );
  }
  $('chartPick').click();
  $('chartChoices').querySelector('input[value="pressure"]').click();
  await until(() => charts.at(-1).series.length === 2);
  assert.ok(charts.at(-1).series.every((s) => s.name.endsWith('temperature')));
  assert.match($('rows').textContent, /pressure/);
  field('temperature');
  await until(() => charts.at(-1).series[0].name.endsWith('pressure'));
});

test('pumps: seconds display preserves millisecond timestamps and filters', async (t) => {
  const { $, charts, change, events } = await setup(t, 'pumps', 'zh-cn');
  const time = () => $('rows').querySelector('tbody td');
  const raw = String(Date.UTC(2026, 11, 17, 9));
  assert.equal(time().textContent, raw);
  change('unit', 's');
  assert.equal(time().textContent, '2026-12-17 09:00:00');
  assert.equal(time().title, raw);
  const plot = charts.at(-1);
  assert.equal(plot.xAxis.axisLabel.formatter(0), '09:00:00');
  assert.equal(plot.xAxis.axisLabel.formatter(3590000), '09:59:50');
  assert.match(plot.tooltip.formatter([{ data: plot.series[0].data[0] }]), /^2026-12-17 09:00:00\n/);
  assert.equal($('start').placeholder, '开始 (ms)');
  assert.equal($('start').ariaLabel, '开始时间 (ms)');
  assert.equal($('windowUnit').textContent, 'ms');
  events[0]({ data: plot.series[0].data[0], seriesName: plot.series[0].name });
  assert.match($('drill').textContent, /2026-12-17 09:00:00/);
  assert.ok($('pairs').textContent.includes(raw));
  $('closeDialog').click();
  $('filters').click();
  change('from', '2026-12-17T09:59:50');
  assert.equal($('start').value, String(Number(raw) + 3590000));
  await until(() => $('range').textContent === '1–2 / 2 行');
  change('unit', 'ms');
  assert.equal(time().textContent, '2026-12-17 09:59:50.000');
  assert.equal($('from').valueAsNumber, Number(raw) + 3590000);
  assert.equal($('start').value, String(Number(raw) + 3590000));
  change('unit', 'raw');
  assert.equal(time().textContent, String(Number(raw) + 3590000));
});

test('UTC labels keep the date across midnight and use exact signed timestamps', async (t) => {
  const { w, charts } = await setup(t, 'tree');
  const time = { source: 'ns', unit: 'ns' };
  assert.equal(w.timeText('-1', time), '1969-12-31 23:59:59.999999999');
  assert.equal(w.timeText('1797498000123456789', time), '2026-12-17 09:00:00.123456789');
  assert.equal(w.timeText('-1', { source: 'us', unit: 'ms' }), '1969-12-31 23:59:59.999');
  assert.equal(w.timeText('15', { source: 's', unit: 'us' }), '1970-01-01 00:00:15.000000');
  for (const [unit, digits] of [
    ['s', 0],
    ['ms', 3],
    ['us', 6],
    ['ns', 9],
  ]) {
    const t = '1797498000' + '0'.repeat(digits);
    assert.equal(w.inferTimeUnit([{ values: ['0'] }, { values: [t] }]), unit);
  }
  assert.equal(w.inferTimeUnit([{ values: ['10'] }]), undefined);
  const series = [
    {
      name: 'midnight',
      data: [
        { t: '-1000', v: 1 },
        { t: '1000', v: 2 },
      ],
    },
  ];
  w.createPlot(() => {}).show({ series }, { source: 'ms', unit: 's' });
  const axis = charts.at(-1).xAxis;
  assert.equal(axis.axisLabel.formatter(0), '1969-12-31\n23:59:59');
  assert.equal(axis.axisLabel.formatter(2000), '1970-01-01\n00:00:01');
  assert.equal(axis.minInterval, 1000);
});

test('tree Webview plots the selected measurements together and resets on clear', async (t) => {
  const { $, charts } = await setup(t, 'tree');
  $('objects').querySelector('input[value="root.test.d1"]').click();
  await until(() => $('rows').textContent.includes('m1'));
  $('fields').querySelector('input[value="m1"]').click();
  $('fields').querySelector('input[value="m2"]').click();
  await until(() => charts.at(-1).series.length === 2);
  assert.deepEqual(
    Array.from(charts.at(-1).series, (s) => s.name),
    ['root.test.d1 · m1', 'root.test.d1 · m2']
  );
  $('allFields').click();
  await until(() => charts.at(-1).series.length === 1);
  assert.match($('rows').textContent, /m3/);
  $('allFields').click();
  // Both root.t3 and root.test.d1 remain selected, with six chartable fields in total.
  await until(() => charts.at(-1).series.length === 6);
  assert.ok(charts.at(-1).series.some((s) => s.name === 'root.t3 · xx_double'));
});

test('metadata searches the whole file without changing the preview sidebar or projection', async (t) => {
  const { $, doc, tab, change, w } = await setup(t, 'tree', 'zh-cn');
  const visible = (el) => !el.closest('[hidden]');
  const find = () => w.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'f', metaKey: true }));
  const field = $('fields').querySelector('input[value="xx_double"]');
  field.click();
  await until(() => $('rows').querySelectorAll('th[data-kind="FIELD"]').length === 1);
  for (const name of ['schema', 'stats', 'physical']) {
    tab(name);
    assert.ok(visible($('tabs')) && visible($('search')));
    for (const id of ['side', 'objects', 'fields', 'views', 'export', 'pagination'])
      assert.ok(!visible($(id)), id);
    assert.equal($('level').hidden, name !== 'physical');
    assert.equal($('search').value, '');
    find();
    assert.equal(doc.activeElement, $('search'));
    await until(() => $('hits').textContent !== '');
    change('search', 'ROOT.TEST.D1', 'input');
    assert.equal($('hits').textContent, name === 'physical' ? '匹配 1 / 3 条' : '匹配 5 / 11 条');
    assert.match($('metadata').textContent, /root\.test\.d1/);
  }
  tab('data');
  await until(() => $('workspace').getAttribute('aria-busy') === 'false');
  assert.ok(visible(field) && field.checked);
  assert.equal($('objects').querySelector('input:checked').value, 'root.t3');
  assert.equal($('rows').querySelectorAll('th[data-kind="FIELD"]').length, 1);
  $('side').click();
  tab('schema');
  find();
  tab('data');
  assert.ok(!visible(field));
  find();
  assert.ok(visible(field));
  assert.equal(doc.activeElement, $('fieldSearch'));
  await until(() => $('workspace').getAttribute('aria-busy') === 'false');
});

test('tree Webview: multi-selection, page drill-down, time and physical views', async (t) => {
  const { $, doc, tab, charts, events, change } = await setup(t, 'tree', 'zh');
  assert.match($('info').textContent, /树模型/);
  $('allObjects').click();
  await until(() => $('range').textContent.includes('60 行'));
  change('size', '5');
  await until(() => $('page').textContent === '1 / 12');
  const s = charts.at(-1).series[0];
  events[0]({ data: s.data.at(-1), seriesName: s.name });
  await until(() => $('dialog').open);
  assert.match($('pairs').textContent, /root\.t3/);
  assert.equal($('page').textContent, '12 / 12');
  $('closeDialog').click();
  change('start', '15', 'input');
  await until(() => $('range').textContent.includes('15 行'));
  tab('physical');
  await until(() => $('hits').textContent === '3 条');
  change('level', 'pages', 'input');
  assert.equal($('hits').textContent, '11 条');
  change('search', 'xx_double', 'input');
  assert.equal($('hits').textContent, '匹配 1 / 11 条');
  tab('schema');
  assert.equal($('hits').textContent, '11 条');
  tab('data');
  await until(() => $('workspace').getAttribute('aria-busy') === 'false');
  doc.querySelectorAll('#objects input')[2].click();
  await until(() => $('range').textContent.includes('10 行'));
  assert.doesNotMatch($('rows').textContent, /xxx_int/);
});

test('table Webview counts and selects devices outside the first 5,000 rows', async (t) => {
  const { $, tab, change } = await setup(t, 'signals', 'zh-cn');
  assert.equal($('objectTitle').textContent, '表 · 1');
  assert.equal($('fieldTitle').textContent, '字段 · 1');
  assert.equal($('entityTitle').textContent, '设备 · 2');
  assert.equal($('entityBox').hidden, false);
  assert.equal($('readEntities').hidden, true);
  assert.match($('limited').textContent, /预览 · 设备 1\/2/);
  assert.match($('limited').title, /前 5,000 行/);
  const devices = $('entities').querySelectorAll('input');
  assert.equal(devices.length, 2);
  change('entitySearch', 'b', 'input');
  assert.ok(devices[0].parentElement.hidden);
  assert.ok(!devices[1].parentElement.hidden);
  devices[1].click();
  await until(() => $('range').textContent === '1–1 / 1 行');
  assert.match($('rows').textContent, /999/);
  assert.equal($('limited').hidden, true);
  assert.equal($('entityTitle').textContent, '设备 · 2');
  $('reset').click();
  await until(() => $('range').textContent.includes('5000 行'));
  assert.equal($('entities').querySelector('input:checked'), null);
  tab('schema');
  assert.match($('summary').textContent, /设备2/);
  tab('stats');
  await until(() => $('summary').textContent.includes('时间序列2'));
});

test('table Webview: named tags, no cross-device line, filters and schema switch', async (t) => {
  const { $, tab, charts, change } = await setup(t, 'table', 'zh-cn');
  $('objects').querySelectorAll('input')[1].click();
  await until(() => $('rows').textContent.includes('rack1'));
  assert.equal(charts.at(-1).series.length, 15);
  assert.ok(charts.at(-1).series.every((s) => s.data.length === 1));
  $('filters').click();
  $('tagAdd').click();
  const input = $('tagRows').querySelector('input');
  input.value = 'null';
  input.oninput();
  await until(() => $('range').textContent === '1–1 / 1 行');
  assert.match($('rows').textContent, /rack2/);
  tab('schema');
  assert.ok($('entities').closest('[hidden]'));
  assert.equal($('hits').textContent, '5 条');
  change('search', 'table1', 'input');
  assert.equal($('hits').textContent, '匹配 1 / 5 条');
  change('schemaMode', 'devices');
  await until(() => $('hits').textContent === '21 条');
  assert.match($('metadata').textContent, /site=NULL/);
  assert.match($('metadata').textContent, /site="null"/);
  tab('stats');
  assert.equal($('hits').textContent, '21 条');
  change('search', 'rack2', 'input');
  assert.match($('metadata').textContent, /rack2/);
  tab('data');
  await until(() => $('workspace').getAttribute('aria-busy') === 'false');
  assert.equal($('range').textContent, '1–1 / 1 行');
  assert.equal($('tagRows').querySelector('input').value, 'null');
  assert.ok(!$('entities').closest('[hidden]'));
  $('reset').click();
  await until(() => $('range').textContent.includes('20 行'));
  change('unit', 'ns');
  assert.match($('rows').textContent, /1970-01-01 00:00:00.000000001/);
});

test('saved table view restores the selected table, TAG rules and timestamp unit', async (t) => {
  const { $, change } = await setup(t, 'table', 'zh-cn');
  $('objects').querySelectorAll('input')[1].click();
  await until(() => $('rows').textContent.includes('rack1'));
  $('filters').click();
  $('tagAdd').click();
  const input = $('tagRows').querySelector('input');
  input.value = 'null';
  input.oninput();
  await until(() => $('range').textContent === '1–1 / 1 行');
  change('sourceUnit', 's');
  change('unit', 'ms');
  const rendered = $('rows').querySelector('tbody td').textContent;
  const option = $('views').ownerDocument.createElement('option');
  option.value = 'save';
  $('views').append(option);
  change('views', 'save');
  $('objects').querySelectorAll('input')[0].click();
  await until(() => $('rows').textContent.includes('value'));
  change('unit', 'raw');
  change('sourceUnit', 'auto');
  change('views', '0');
  await until(() => $('range').textContent === '1–1 / 1 行');
  assert.equal($('tagRows').querySelector('input').value, 'null');
  assert.match($('rows').textContent, /rack2/);
  assert.equal($('unit').value, 'ms');
  assert.equal($('sourceUnit').value, 's');
  assert.equal($('rows').querySelector('tbody td').textContent, rendered);
});

test('the viewer defaults to English and follows Chinese display languages', async (t) => {
  for (const locale of [undefined, '', 'en', 'en-US', 'ja', 'fr-CA']) assert.equal(languageFor(locale), 'en');
  for (const locale of ['zh', 'zh-cn', 'zh-TW', 'ZH-Hans']) assert.equal(languageFor(locale), 'zh-CN');

  const { $, doc, tab, change, w } = await setup(t, 'table', 'fr');
  assert.equal(doc.documentElement.lang, 'en');
  assert.equal(doc.title, 'TsFile Viewer');
  assert.equal($('side').getAttribute('aria-label'), 'Toggle filter sidebar');
  assert.equal($('refresh').title, 'Reload file');
  assert.equal($('apply').textContent, 'Query all');
  assert.equal($('objectSearch').placeholder, 'Search tables');
  assert.equal($('fieldSearch').placeholder, 'Search fields');
  assert.match($('info').textContent, /Table model/);
  assert.equal($('range').textContent, 'Rows 1–20 / 20');
  $('toggleChart').click();
  assert.equal($('toggleChart').textContent, '▸ Trend');
  $('filters').click();
  $('tagAdd').click();
  assert.equal($('tagRows').querySelector('button').textContent, 'Remove');
  assert.doesNotMatch(doc.body.outerHTML, /\p{Script=Han}/u);

  tab('schema');
  await until(() => $('workspace').getAttribute('aria-busy') === 'false');
  assert.match($('metadata').textContent, /Column name/);
  change('schemaMode', 'devices');
  await until(() => $('hits').textContent === 'Total 21');
  assert.match($('summary').textContent, /Time series/);
  change('search', 'missing', 'input');
  assert.equal($('hits').textContent, 'Matches 0 / 21');
  assert.equal($('metadata').textContent, 'No matching data');
  tab('stats');
  assert.match($('metadata').textContent, /Non-null/);
  tab('physical');
  await until(() => $('summary').textContent.includes('File time range'));
  assert.match($('metadata').textContent, /Chunks/);
  assert.doesNotMatch(doc.body.outerHTML, /\p{Script=Han}/u);

  // A translated UI must never change user data, even when it looks like a message key.
  const saved = [{ name: '温度 {0} <pump>' }, { name: 'queryAll' }];
  w.dispatchEvent(new w.MessageEvent('message', { data: { type: 'views', saved } }));
  assert.equal($('views').options[1].textContent, saved[0].name);
  assert.equal($('views').options[2].textContent, saved[1].name);
  assert.equal($('views').querySelector('pump'), null);
  assert.equal($('views').options[3].textContent, 'Save current view…');
});

test('Chinese controls keep their accessible labels, validation and protocol values', async (t) => {
  const { $, doc, change } = await setup(t, 'tree', 'zh-tw');
  assert.equal(doc.documentElement.lang, 'zh-CN');
  assert.equal(doc.title, 'TsFile 查看器');
  assert.equal($('side').getAttribute('aria-label'), '切换筛选侧栏');
  assert.equal($('refresh').title, '重新读取文件');
  assert.equal($('apply').textContent, '查询全部');
  assert.equal($('objectSearch').placeholder, '搜索设备');
  assert.equal($('fieldSearch').placeholder, '搜索测点');
  assert.equal($('aggregation').value, 'raw');
  assert.equal($('aggregation').selectedOptions[0].textContent, '原始点');
  change('size', '0');
  assert.match($('message').textContent, /每页需要/);
});

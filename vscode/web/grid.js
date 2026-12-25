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

function node(tag, text, cls) {
  const item = document.createElement(tag);
  if (text != null) item.textContent = text;
  if (cls) item.className = cls;
  return item;
}
function cellText(value, type) {
  if (value == null) return 'NULL';
  return type === 'STRING' || type === 'TEXT' ? JSON.stringify(value) : String(value);
}

function renderGrid(
  host,
  columns,
  rows,
  { sort, onSort, selected, onSelect, onDetail, time, empty = '没有匹配的数据' }
) {
  const scrollLeft = host.scrollLeft;
  host.onscroll = host.onkeydown = null;
  host.replaceChildren();
  if (!rows.length) {
    host.append(node('div', empty, 'empty'));
    return;
  }
  const table = node('table'),
    head = table.createTHead().insertRow(),
    body = table.createTBody();
  const isNumeric = (c) => ['DOUBLE', 'FLOAT', 'INT32', 'INT64', 'TIMESTAMP', 'NUMBER'].includes(c.type);
  for (const [i, c] of columns.entries()) {
    const th = node('th', null, isNumeric(c) ? 'num' : '');
    const active = i === sort?.index;
    const btn = node('button', c.key + (active ? (sort.desc ? ' ↓' : ' ↑') : ''));
    if (active) {
      th.classList.add('sorted');
      th.setAttribute('aria-sort', sort.desc ? 'descending' : 'ascending');
    }
    if (c.kind) {
      th.dataset.kind = c.kind;
      btn.append(node('small', c.kind === 'FIELD' ? c.type : c.kind + ' · ' + c.type));
    }
    btn.title = c.key;
    btn.onclick = () => onSort({ index: i, desc: active && !sort.desc });
    th.append(btn);
    head.append(th);
  }
  host.append(table);
  const lineHeight = 30;
  let lastStart = -1,
    lastEnd = -1;
  function pad(n) {
    if (n < 1) return;
    const tr = body.insertRow(),
      td = tr.insertCell();
    td.colSpan = columns.length;
    td.style.cssText = 'border:0;padding:0;height:' + n * lineHeight + 'px';
    tr.setAttribute('aria-hidden', 'true');
  }
  function paint() {
    const start = Math.max(0, Math.floor(host.scrollTop / lineHeight) - 8);
    const end = Math.min(rows.length, start + Math.max(30, Math.ceil(host.clientHeight / lineHeight) + 18));
    if (start === lastStart && end === lastEnd) return;
    lastStart = start;
    lastEnd = end;
    body.replaceChildren();
    pad(start);
    for (let i = start; i < end; i++) {
      const row = rows[i],
        tr = body.insertRow();
      if (onSelect) {
        tr.dataset.i = i;
        tr.setAttribute('aria-selected', String(row.id === selected));
        tr.onclick = () => {
          select(i);
          host.focus({ preventScroll: true });
        };
        tr.ondblclick = () => onDetail(row);
      }
      for (const [j, c] of columns.entries()) {
        const value = row.values[j],
          td = tr.insertCell();
        const text = c.kind === 'TIME' && value != null ? timeText(value, time) : cellText(value, c.type);
        td.textContent = text;
        td.title = c.kind === 'TIME' ? String(value) : text;
        if (value == null) td.className = 'null';
        else if (isNumeric(c)) td.className = 'num';
        else if (['STRING', 'TEXT'].includes(c.type)) td.className = 'string';
        else if (value === 'TAG' || value === 'FIELD') td.className = value.toLowerCase();
      }
    }
    pad(rows.length - end);
  }
  function select(i) {
    if (!rows[i]) return;
    selected = rows[i].id;
    for (const tr of body.querySelectorAll('[data-i]'))
      tr.setAttribute('aria-selected', String(+tr.dataset.i === i));
    onSelect(rows[i]);
  }
  host.scrollTop = 0;
  // Establish the full virtual scroll extent before positioning a drill-down.
  paint();
  if (onSelect) {
    host.tabIndex = 0;
    const i = rows.findIndex((row) => row.id === selected);
    if (i >= 0) host.scrollTop = Math.max(0, (i - 2) * lineHeight);
    host.onkeydown = (e) => {
      if (e.target !== host) return;
      const at = rows.findIndex((r) => r.id === selected);
      if (e.key === 'Enter' && at >= 0) onDetail(rows[at]);
      if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
        e.preventDefault();
        const i = Math.max(0, Math.min(rows.length - 1, at + (e.key === 'ArrowUp' ? -1 : 1)));
        if (i * lineHeight < host.scrollTop) host.scrollTop = i * lineHeight;
        if ((i + 1) * lineHeight > host.scrollTop + host.clientHeight - 44)
          host.scrollTop = (i + 1) * lineHeight - host.clientHeight + 44;
        paint();
        select(i);
      }
    };
  }
  host.onscroll = paint;
  paint();
  host.scrollLeft = scrollLeft;
}

const headers = {
  name: '列名',
  kind: '类别',
  type: '类型',
  encoding: '编码',
  compression: '压缩',
  field: '测点',
  data_type: '类型',
  non_null_count: '非空',
  null_count: '空值',
  min_time: '起始时间',
  max_time: '结束时间',
  min: '最小值',
  max: '最大值',
  sum: '总和',
  first: '首值',
  last: '末值',
  stats_source: '来源',
  index: '序号',
  device: '设备',
  start: '起始时间',
  end: '结束时间',
  chunks: 'Chunk 数',
  group: '组号',
  offset: '偏移 B',
  size: '大小 B',
  raw: '未压缩 B',
  compressed: '已压缩 B',
  ratio: '压缩比',
  pages: '页数',
  count: '点数',
  chunk: 'Chunk 偏移',
  header: '页头 B',
};

function compare(a, b) {
  if (a === b) return 0;
  if (a == null || b == null) return a == null ? 1 : -1;
  if (/^-?\d+$/.test(a) && /^-?\d+$/.test(b)) {
    const x = BigInt(a),
      y = BigInt(b);
    return x === y ? 0 : x < y ? -1 : 1;
  }
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}

function metadataView({ catalog, tab, stats, layout }) {
  const get = (id) => document.getElementById(id);
  const table = catalog.model === 'table';
  const objectLabel = table ? '表名' : '设备';
  let items, fields, summary, placeholder;
  if (tab === 'physical') {
    const level = get('level').value;
    placeholder = level === 'groups' ? '搜索设备、组号…' : '搜索设备、测点、偏移…';
    items = layout[level];
    summary = [
      ['设备', layout.deviceCount],
      ['ChunkGroup', layout.groups.length],
      ['Chunk', layout.chunks.length],
      ['Page', layout.pages.length],
      ['文件时间范围', (layout.lo ?? '—') + ' … ' + (layout.hi ?? '—')],
    ];
    fields = {
      groups: ['index', 'device', 'start', 'end', 'chunks'],
      chunks: [
        'group',
        'device',
        'name',
        'offset',
        'size',
        'ratio',
        'pages',
        'start',
        'end',
        'count',
        'type',
        'encoding',
        'compression',
      ],
      pages: ['group', 'device', 'name', 'chunk', 'offset', 'header', 'raw', 'compressed'],
    }[level];
  } else {
    const { objects } = catalog;
    const schema = objects.flatMap((o) => o.columns.map((c) => ({ object: o.name, ...c })));
    summary = [
      [table ? '表' : '设备', objects.length],
      [table ? 'FIELD' : '测点', schema.filter((c) => c.kind === 'FIELD').length],
    ];
    if (table) {
      summary.push(['TAG', schema.filter((c) => c.kind === 'TAG').length]);
      summary.push(['设备', objects.reduce((n, o) => n + o.deviceCount, 0)]);
    }
    if (tab === 'schema' && table && get('schemaMode').value === 'devices') {
      placeholder = '搜索表名、设备、测点…';
      const lookup = new Map(objects.map((o) => [o.name, o.columns]));
      items = [];
      for (const r of stats) {
        const cols = lookup.get(r.object);
        if (!cols) continue;
        const device =
          cols
            .filter((c) => c.kind === 'TAG')
            .map((c) => c.name + '=' + cellText(r['tag.' + c.name], 'STRING'))
            .join(' · ') || r.object;
        const c = cols.find((c) => c.kind === 'FIELD' && c.name === r.field);
        items.push({
          object: r.object,
          device,
          name: r.field,
          type: r.data_type,
          encoding: c?.encoding,
          compression: c?.compression,
          min_time: r.min_time,
          max_time: r.max_time,
        });
      }
      fields = ['object', 'device', 'name', 'type', 'encoding', 'compression', 'min_time', 'max_time'];
      summary.push(['时间序列', items.length]);
    } else if (tab === 'schema') {
      placeholder = table ? '搜索表名、列名、类型…' : '搜索设备、测点、类型…';
      fields = ['object', 'name', 'kind', 'type', 'encoding', 'compression'];
      items = schema;
    } else {
      placeholder = table ? '搜索表名、TAG 值、测点…' : '搜索设备、测点、类型…';
      items = stats;
      if (table) summary.push(['时间序列', items.length]);
      fields = Object.keys(stats[0] || {}).filter((k) => k !== 'model');
      let lo, hi;
      for (const r of items) {
        if (r.min_time != null && (lo == null || BigInt(r.min_time) < BigInt(lo))) lo = r.min_time;
        if (r.max_time != null && (hi == null || BigInt(r.max_time) > BigInt(hi))) hi = r.max_time;
      }
      summary.push(['时间范围', (lo ?? '—') + ' … ' + (hi ?? '—')]);
    }
  }
  get('summary').replaceChildren(
    ...summary.map(([label, value]) => {
      const span = node('span', label);
      span.append(node('b', value));
      return span;
    })
  );
  get('search').placeholder = placeholder;
  const term = get('search').value.trim().toLowerCase();
  const rows = items
    .filter((item) => !term || fields.some((k) => String(item[k]).toLowerCase().includes(term)))
    .map((item) => ({ values: fields.map((k) => item[k]) }));
  get('hits').textContent = term ? '匹配 ' + rows.length + ' / ' + items.length + ' 条' : rows.length + ' 条';
  const columns = fields.map((k) => ({
    key: k === 'object' ? objectLabel : headers[k] || k,
    type: k.startsWith('tag.') ? 'STRING' : null,
  }));
  function draw(sort) {
    if (sort) rows.sort((a, b) => compare(a.values[sort.index], b.values[sort.index]) * (sort.desc ? -1 : 1));
    renderGrid(get('metadata'), columns, rows, { sort, onSort: draw });
  }
  draw();
}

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

import { ReaderClient } from './client.js';
import { MAX_COLUMNS } from './model.js';
import { strings } from './strings.js';
import { importSheets } from './workbook.js';

const byId = (id) => document.getElementById(id);
const text = (tag, value) => {
  const el = document.createElement(tag);
  el.textContent = value;
  return el;
};

let t, reader, controller, catalog;
let hostIssue = 'noExcel';
let busy = false;

function localize(language) {
  t = strings(language);
  document.documentElement.lang = language;
  for (const el of document.querySelectorAll('[data-text]')) el.textContent = t[el.dataset.text];
  byId('gridbox').setAttribute('aria-label', t.preview);
}

function show(id) {
  for (const name of ['landing', 'inspect', 'result']) byId(name).hidden = id !== name;
}

function status(message = '', error = false) {
  byId('feedback').textContent = message;
  byId('feedback').classList.toggle('error', error);
}

function selection() {
  if (catalog.model === 'tree') return [{ ...catalog.sheets[0], index: 0, tree: true }];
  return [...byId('list').querySelectorAll('input:checked')].map(({ value }) => ({
    ...catalog.sheets[Number(value)], index: Number(value), tree: false,
  }));
}

function update() {
  for (const el of document.querySelectorAll('button, #inspect input')) {
    el.disabled = busy || !!el.closest('.unavailable');
  }
  byId('cancel').hidden = !busy;
  byId('cancel').disabled = false;
  if (!catalog) return;
  const count = selection().length;
  byId('all').checked = count === byId('list').querySelectorAll('.choice:not(.unavailable)').length;
  byId('all').indeterminate = count > 0 && !byId('all').checked;
  byId('import').disabled = busy || !count || !!hostIssue;
  byId('import').textContent = t.import(catalog.model === 'tree', count);
  byId('host').hidden = !hostIssue;
  byId('host').textContent = t[hostIssue] || '';
}

function reset() {
  reader?.close();
  catalog = reader = controller = null;
  busy = false;
  byId('list').replaceChildren();
  byId('preview').replaceChildren();
  byId('filename').textContent = '';
  byId('sheets').replaceChildren();
  show('landing');
  status();
  update();
}

function report(error, fallback) {
  const message = error.message;
  const cancelled = message === 'cancelled';
  reset();
  const known = Object.hasOwn(t, message) && typeof t[message] === 'string';
  const detail = known ? '' : ' ' + (error.code || message || '');
  status(known ? t[message] : t[fallback] + detail, !cancelled);
}

function tableList() {
  byId('list').replaceChildren();
  catalog.sheets.forEach(({ name, headers }, index) => {
    const choice = document.createElement('div');
    choice.className = 'choice';
    const issue = headers.length > MAX_COLUMNS ? 'tooWide' : headers.length === 1 ? 'noColumns' : '';
    if (issue) {
      choice.classList.add('unavailable');
      choice.title = t[issue];
    }
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = !issue;
    checkbox.value = index;
    checkbox.setAttribute('aria-label', name);
    checkbox.onchange = update;
    const button = document.createElement('button');
    button.title = issue ? t[issue] : name;
    button.append(text('span', name), text('small', t.columns(headers.length)));
    button.onclick = () => preview(index);
    choice.append(checkbox, button);
    byId('list').append(choice);
  });
}

async function preview(index) {
  busy = true;
  update();
  status(t.loading);
  const { headers, name } = catalog.sheets[index];
  for (const [i, el] of [...byId('list').children].entries()) {
    el.classList.toggle('active', i === index);
    el.querySelector('button').setAttribute('aria-pressed', String(i === index));
  }
  try {
    const rows = await reader.request('preview', { index });
    const grid = byId('preview');
    grid.replaceChildren();
    grid.setAttribute('aria-label', name);
    const head = grid.createTHead().insertRow();
    for (const column of headers) head.append(text('th', column));
    const body = grid.createTBody();
    for (const values of rows) {
      const row = body.insertRow();
      for (const value of values) {
        const cell = row.insertCell();
        cell.textContent = value === null ? '—' : String(value);
        if (value === null) cell.className = 'missing';
        if (typeof value === 'number') cell.className = 'number';
      }
    }
    byId('gridbox').scrollLeft = 0;
    byId('dimensions').textContent = t.dimensions(rows.length, headers.length);
    byId('empty').hidden = rows.length > 0;
    show('inspect');
    status();
    busy = false;
    update();
  } catch (error) {
    report(error, 'decode');
  }
}

async function openFile(file, sample) {
  if (busy) return;
  reset();
  busy = true;
  controller = new AbortController();
  status(t.loading);
  update();
  try {
    if (sample) {
      const response = await fetch(sample + '.tsfile', { signal: controller.signal });
      if (!response.ok) throw Error('sample');
      file = new File([await response.blob()], sample + '.tsfile');
    }
    if (!/\.tsfile$/i.test(file.name)) throw Error('invalid');
    if (!window.WebAssembly || !window.Worker) throw Error('version');
    reader = new ReaderClient();
    catalog = await reader.request('open', { file });
    const tree = catalog.model === 'tree';
    byId('filename').textContent = file.name;
    byId('summary').textContent = t[catalog.model] + (tree ? ' · ' + t.count(catalog.sheets[0].devices) : '');
    byId('tables').hidden = tree;
    byId('layout').textContent = tree ? t.treeHint : t.tableHint;
    if (tree) {
      await preview(0);
    } else {
      tableList();
      const available = selection();
      if (!available.length) throw Error(catalog.sheets[0].headers.length > MAX_COLUMNS ? 'tooWide' : 'noColumns');
      if (available.length < catalog.sheets.length) byId('layout').textContent += ' ' + t.skip;
      await preview(available[0].index);
    }
  } catch (error) {
    report(error, sample ? 'sample' : 'decode');
  }
}

byId('import').onclick = async () => {
  const selected = selection();
  busy = true;
  update();
  status(t.writing);
  try {
    const { total, names } = await importSheets(window.Excel, reader, selected, controller.signal,
      (name, n) => status(t.progress(name, n.toLocaleString())));
    reset();
    byId('totals').textContent = t.totals(total.toLocaleString(), names.length);
    byId('sheets').replaceChildren(...names.map((name) => text('li', name)));
    show('result');
    byId('again').focus();
  } catch (error) {
    report(error, 'writeError');
  }
};

byId('all').onchange = () => {
  for (const input of byId('list').querySelectorAll('input:enabled')) input.checked = byId('all').checked;
  update();
};
byId('cancel').onclick = () => {
  byId('cancel').disabled = true;
  controller.abort(Error('cancelled'));
  reader?.close();
};
byId('again').onclick = byId('change').onclick = reset;
byId('choose').onclick = () => byId('file').click();
byId('file').onchange = (event) => {
  const file = event.target.files[0];
  event.target.value = '';
  if (file) openFile(file);
};
for (const el of document.querySelectorAll('[data-sample]')) {
  el.onclick = () => openFile(null, el.dataset.sample);
}
const drop = byId('drop');
drop.ondragover = (event) => {
  event.preventDefault();
  if (!busy) drop.classList.add('dragging');
};
drop.ondragleave = () => drop.classList.remove('dragging');
drop.ondrop = (event) => {
  event.preventDefault();
  drop.classList.remove('dragging');
  if (busy) return;
  const files = event.dataTransfer.files;
  if (files.length === 1) openFile(files[0]);
  else status(t.one, true);
};

localize(navigator.language);
if (window.Office) {
  Office.onReady(({ host }) => {
    if (host !== Office.HostType.Excel) return;
    localize(Office.context.displayLanguage);
    hostIssue = Office.context.requirements.isSetSupported('ExcelApi', '1.16') ? '' : 'version';
    update();
  });
}

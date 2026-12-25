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

(() => {
  const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);
  const state = {
    objects: [],
    fields: [],
    chartFields: null,
    entities: [],
    tab: 'data',
    full: false,
    sort: { index: 0, desc: false },
  };
  const plot = createPlot(inspect);
  let saved = [],
    seq = 0,
    timer,
    busyTimer,
    progressText,
    data,
    time,
    inferredUnit,
    selected,
    drill,
    request,
    available = [],
    tagNames = [],
    allEntities = [],
    chartKey;
  const isTable = () => state.catalog?.model === 'table';
  const checked = (id) => Array.from($(id).querySelectorAll('input:checked'), (c) => c.value);
  const selectedObjects = () => state.catalog.objects.filter((o) => state.objects.includes(o.name));
  const catalogFields = () => selectedObjects().flatMap((o) => o.columns);
  const option = (id, labels, value) => {
    $(id).replaceChildren(...labels.map(([v, label]) => new Option(label, v)));
    if (labels.some(([v]) => v === value)) $(id).value = value;
  };
  function note(text, error = false) {
    $('message').hidden = !text;
    $('message').className = error ? 'err' : '';
    $('message').firstElementChild.title = text;
    $('message').firstElementChild.textContent = text;
  }
  function finishBusy() {
    clearInterval(busyTimer);
    $('busy').hidden = true;
    $('workspace').setAttribute('aria-busy', 'false');
  }
  function send(type, extra = {}) {
    clearTimeout(timer);
    const id = ++seq;
    request = { type, ...extra };
    progressText = {
      open: t('readingCatalog'),
      query: t('readingRows'),
      structure: t('readingLayout'),
      stats: t('readingStats'),
      codecs: t('readingCodecs'),
      export: t('exporting'),
      image: t('savingChart'),
    }[type];
    // Keep the row count for quick requests and coalesce frequent progress events.
    $('workspace').setAttribute('aria-busy', 'true');
    clearInterval(busyTimer);
    busyTimer = setInterval(() => {
      const label = $('busy').firstElementChild;
      if (label.textContent !== progressText) label.textContent = progressText;
      $('busy').hidden = false;
    }, 200);
    $('export').disabled = true;
    $('views').disabled = true;
    note('');
    vscode.postMessage({ id, type, ...extra });
  }
  function cancel() {
    clearTimeout(timer);
    vscode.postMessage({ id: ++seq, type: 'cancel' });
    finishBusy();
    $('views').disabled = !state.catalog;
    $('export').disabled = !data;
  }
  function list(id, entries, selected, radio = false) {
    const chosen = new Set(selected);
    $(id).replaceChildren(
      ...entries.map(([value, label, detail]) => {
        const item = node('label'),
          input = node('input');
        input.type = radio ? 'radio' : 'checkbox';
        input.value = value;
        input.checked = chosen.has(value);
        input.name = id;
        item.title = label;
        item.append(input, node('span', label));
        if (detail) item.append(node('small', detail));
        return item;
      })
    );
  }
  function filterList(id, search) {
    const term = $(search).value.trim().toLowerCase();
    for (const item of $(id).children) item.hidden = !item.title.toLowerCase().includes(term);
  }
  function updateFields() {
    const cols = catalogFields();
    const fields = cols.filter((c) => c.kind === 'FIELD');
    available = [...new Map(fields.map((c) => [c.name, c])).values()];
    tagNames = cols.filter((c) => c.kind === 'TAG').map((c) => c.name);
    const names = available.map((c) => c.name);
    state.fields = state.fields.filter((c) => names.includes(c));
    $('fieldTitle').textContent = t(isTable() ? 'fields' : 'measurements') + ' · ' + names.length;
    $('fieldSearch').placeholder = t(isTable() ? 'searchFields' : 'searchMeasurements');
    $('fieldSearch').ariaLabel = $('fieldSearch').placeholder;
    list(
      'fields',
      available.map((c) => [c.name, c.name, c.type]),
      state.fields
    );
    filterList('fields', 'fieldSearch');
    $('tableFilters').hidden = !tagNames.length;
    $('entityBox').hidden = !tagNames.length;
    allEntities = null;
    if (tagNames.length) updateEntities([]);
    updateProjection();
  }
  function updateProjection() {
    const cols = available.filter((c) => !state.fields.length || state.fields.includes(c.name));
    const numeric = cols.filter((c) => ['INT32', 'INT64', 'FLOAT', 'DOUBLE', 'TIMESTAMP'].includes(c.type));
    option(
      'valueField',
      [['', t('anyNumeric')], ...numeric.map((c) => [c.name, c.name])],
      $('valueField').value
    );
    $('allFields').textContent = state.fields.length ? t('clear') : t('selectAll');
    $('fieldHint').textContent = state.fields.length
      ? t(isTable() ? 'selectedFields' : 'selectedMeasurements', state.fields.length)
      : t(isTable() ? 'allFields' : 'allMeasurements');
    // A sidebar change follows the projected fields. An explicit empty curve selection means all.
    if (state.chartFields === null)
      state.chartFields = state.fields.length ? [...state.fields] : numeric.slice(0, 1).map((c) => c.name);
    else state.chartFields = state.chartFields.filter((name) => cols.some((c) => c.name === name));
    list(
      'chartChoices',
      cols.map((c) => [c.name, c.name]),
      state.chartFields
    );
    $('chartChoices').prepend(node('span', t('allSeries')));
  }
  function updateObjects() {
    $('objectTitle').textContent = t(isTable() ? 'tables' : 'devices') + ' · ' + state.catalog.objects.length;
    $('objectSearch').placeholder = t(isTable() ? 'searchTables' : 'searchTreeDevices');
    $('objectSearch').ariaLabel = $('objectSearch').placeholder;
    $('allObjects').hidden = isTable();
    $('allObjects').textContent =
      state.objects.length === state.catalog.objects.length ? t('firstOnly') : t('selectAll');
    list(
      'objects',
      state.catalog.objects.map((o) => [o.name, o.name]),
      state.objects,
      isTable()
    );
    filterList('objects', 'objectSearch');
    updateFields();
  }
  function entityHint() {
    $('allEntities').hidden = !state.entities.length;
    $('entityHint').textContent = state.entities.length
      ? t('selectedDevices', state.entities.length)
      : t('allDevices');
  }
  function updateEntities(loaded) {
    const table = selectedObjects()[0];
    let entities = table.devices;
    if (!entities && state.stats) {
      entities = [
        ...new Set(
          state.stats
            .filter((r) => r.object === state.objects[0])
            .map((r) => JSON.stringify(tagNames.map((k) => r['tag.' + k])))
        ),
      ];
    }
    entities ??= loaded;
    $('entityTitle').textContent = t('devices') + ' · ' + table.deviceCount;
    $('entitySearch').placeholder = t('searchTags', tagNames.join(' / '));
    $('readEntities').hidden = entities.length >= table.deviceCount;
    entityHint();
    if (entities === allEntities) return;
    allEntities = entities;
    const entries = Array.from(new Set([...entities, ...state.entities]), (key) => {
      const values = JSON.parse(key);
      const label = values.map(
        (v, i) => (tagNames.length === 1 ? '' : tagNames[i] + '=') + cellText(v, 'STRING')
      );
      return [key, label.join(' · ')];
    });
    list('entities', entries, state.entities);
    filterList('entities', 'entitySearch');
  }
  function changeObjects(objects) {
    if (!objects.length) {
      updateObjects();
      return;
    }
    state.objects = objects;
    state.entities = [];
    $('entitySearch').value = '';
    state.fields = [];
    state.chartFields = null;
    $('tagRows').replaceChildren();
    $('valueField').value = '';
    $('min').value = $('max').value = '';
    updateObjects();
    state.sort = { index: 0, desc: false };
    state.full = false;
    query();
  }

  function addTag() {
    const row = node('div', null, 'line'),
      name = node('select'),
      op = node('select'),
      value = node('input'),
      del = node('button', t('remove'), 'link');
    name.ariaLabel = t('tagColumn');
    op.ariaLabel = t('comparison');
    value.ariaLabel = t('tagValue');
    for (const key of tagNames) name.add(new Option(key, key));
    for (const [k, v] of [
      ['eq', t('equal')],
      ['neq', t('notEqual')],
      ['is-null', t('isNull')],
      ['not-null', t('notNull')],
    ])
      op.add(new Option(v, k));
    value.placeholder = t('valueHint');
    del.onclick = () => {
      row.remove();
      filtered();
    };
    op.onchange = () => {
      value.hidden = op.value.endsWith('null');
      filtered();
    };
    name.onchange = value.oninput = filtered;
    row.append(name, op, value, del);
    $('tagRows').append(row);
  }
  function options() {
    const size = Number($('size').value),
      offset = Number($('offset').value);
    if (!Number.isInteger(size) || size < 1 || size > 1000) throw Error(t('invalidPageSize'));
    if (!Number.isSafeInteger(offset) || offset < 0) throw Error(t('invalidOffset'));
    const bounds = {};
    for (const key of ['start', 'end', 'min', 'max']) bounds[key] = $(key).value.trim();
    const tags = Array.from($('tagRows').children, (row) => {
      const [name, op, value] = row.children;
      return { name: name.value, op: op.value, value: value.value };
    });
    return {
      objects: state.objects,
      fields: state.fields,
      chartFields: state.chartFields,
      entities: state.entities,
      tags,
      match: $('match').value,
      ...bounds,
      valueField: $('valueField').value,
      sort: state.sort,
      full: state.full,
      size,
      offset,
      op: $('aggregation').value,
      window: $('window').value,
      points: Number($('points').value),
    };
  }
  function query({ page = false, locate } = {}) {
    if (state.tab !== 'data') return;
    if (!page) $('offset').value = 0;
    if (!locate) {
      selected = null;
      drill = null;
      $('drill').hidden = true;
    }
    try {
      const q = options();
      const key = JSON.stringify({ ...q, size: null, offset: null, sort: null });
      const draw = !data?.chart || key !== chartKey;
      send('query', { q: { ...q, draw, locate }, key });
    } catch (e) {
      note(e.message, true);
    }
  }
  function filtered() {
    clearTimeout(timer);
    timer = setTimeout(() => query(), 320);
  }
  function showTab(tab) {
    state.tab = tab;
    const preview = tab === 'data';
    $('preview').hidden = $('previewActions').hidden = !preview;
    $('result').hidden = $('pagination').hidden = !preview;
    $('meta').hidden = $('hits').hidden = preview;
    $('schemaMode').hidden = tab !== 'schema' || !isTable();
    $('level').hidden = tab !== 'physical';
    for (const button of $('tabs').children)
      button.setAttribute('aria-pressed', String(button.dataset.tab === tab));
    $('search').value = '';
    $('search').placeholder = t('searchMeta') + '…';
  }
  function openTab(tab) {
    clearTimeout(timer);
    showTab(tab);
    if (tab === 'data') {
      query({ page: true });
      return;
    }
    cancel();
    note('');
    $('export').disabled = true;
    $('metadata').replaceChildren();
    $('summary').replaceChildren();
    $('hits').textContent = '';
    if (
      (tab === 'stats' || (tab === 'schema' && isTable() && $('schemaMode').value === 'devices')) &&
      !state.stats
    )
      send('stats');
    else if (tab === 'physical' && !state.layout) send('structure');
    else {
      metadataView(state);
      if (tab === 'schema' && isTable() && !state.codecs) send('codecs');
    }
  }
  function showSelection() {
    if (!drill) {
      const row = data.rows.find((r) => r.id === selected);
      if (!row) return;
      $('drill').firstElementChild.textContent =
        timeText(row.values[0], time) + '   ·   ' + (row.entity === '[]' ? state.objects[0] : row.entity);
      $('detail').textContent = t('originalRow');
      return;
    }
    const { point, name } = drill;
    const when = timeText(point.t, time) + (point.end ? ' … ' + timeText(point.end, time) : '');
    $('drill').firstElementChild.textContent =
      name +
      '   ·   ' +
      when +
      '   ·   ' +
      (point.v ?? 'NULL') +
      (point.end ? '   ·   ' + t('nonNullValues', point.n) : '');
    $('detail').textContent = point.end ? t('representativeRow') : t('originalRow');
  }
  function inspect(point, name) {
    drill = { point, name };
    selected = point.id;
    $('drill').hidden = false;
    showSelection();
    if (data.rows.some((r) => r.id === selected)) {
      paintRows();
      details(data.rows.find((r) => r.id === selected));
    } else query({ page: true, locate: selected });
  }
  function selectRow(row) {
    selected = row.id;
    drill = null;
    $('drill').hidden = false;
    showSelection();
  }
  function details(row) {
    if (!row) return;
    $('pairs').replaceChildren();
    for (const [i, c] of data.columns.entries())
      $('pairs').append(node('dt', c.key), node('dd', cellText(row.values[i], c.type)));
    if (drill && drill.point.end) {
      const point = drill.point;
      $('pairs').prepend(
        node('dt', t('aggregationWindow')),
        node('dd', point.t + ' … ' + point.end),
        node('dt', t('aggregationResult')),
        node('dd', String(point.v ?? 'NULL')),
        node('dt', t('sourceRow')),
        node('dd', t('representativeHint'))
      );
    }
    $('dialog').showModal();
  }
  function paintRows() {
    const { total, offset, size, rows, columns, truncated } = data;
    $('limited').hidden = !truncated;
    if (truncated) {
      $('limited').querySelector('span').textContent = tagNames.length
        ? t('coverage', data.entities.length, selectedObjects()[0].deviceCount)
        : t('preview');
      $('limited').title = t('previewHint');
    }
    $('offset').value = offset;
    $('range').textContent = t('range', total ? offset + 1 : 0, offset + rows.length, total);
    $('page').textContent = (total ? Math.floor(offset / size) + 1 : 0) + ' / ' + Math.ceil(total / size);
    $('prev').disabled = offset === 0;
    $('next').disabled = offset + size >= total;
    renderGrid($('rows'), columns, rows, {
      sort: state.sort,
      selected,
      time,
      onSelect: selectRow,
      onDetail: details,
      onSort: (sort) => {
        state.sort = sort;
        $('offset').value = 0;
        query({ page: true });
      },
    });
  }

  function updateTimeControls() {
    const unit = $('unit').value;
    const input = $('sourceUnit');
    const source = input.value === 'auto' ? inferredUnit || unit : input.value;
    input.options[0].textContent = inferredUnit ? t('auto') + ' · ' + inferredUnit : t('autoDisplay');
    if (time?.source !== source) {
      for (const id of ['from', 'to']) $(id).value = '';
    }
    time = { unit, source };
    $('dates').hidden = unit === 'raw';
    $('windowUnit').textContent = source === 'raw' ? t('rawUnit') : source;
    const suffix = source === 'raw' ? '' : ' (' + source + ')';
    for (const id of ['start', 'end']) {
      const input = $(id);
      input.placeholder = t(suffix ? id + 'Short' : id) + suffix;
      input.ariaLabel = input.title = t(id) + suffix;
    }
  }
  function setUnit() {
    updateTimeControls();
    if (data) {
      paintRows();
      if (!$('drill').hidden) showSelection();
      if (data.chart && !$('graph').hidden) plot.show(data.chart, time);
    }
  }
  function fromDate(input, output) {
    const ms = $(input).valueAsNumber;
    const scale = timeScales[time.source];
    $(output).value = Number.isFinite(ms) ? String((BigInt(ms) * scale) / 1000n) : '';
    filtered();
  }
  function reset() {
    for (const id of [
      'start',
      'end',
      'min',
      'max',
      'from',
      'to',
      'objectSearch',
      'fieldSearch',
      'entitySearch',
    ])
      $(id).value = '';
    $('aggregation').value = 'raw';
    $('windowLabel').hidden = true;
    $('tagRows').replaceChildren();
    $('offset').value = 0;
    $('size').value = 100;
    $('match').value = 'all';
    $('points').value = '1000';
    $('valueField').value = '';
    state.fields = [];
    state.entities = [];
    state.chartFields = null;
    state.sort = { index: 0, desc: false };
    state.full = false;
    updateObjects();
    query();
  }
  function updateViews(views) {
    saved = views;
    option(
      'views',
      [
        ['', t('viewsMenu')],
        ...saved.map((v, i) => [String(i), v.name]),
        ['save', t('saveView')],
        ...(saved.length ? [['remove', t('deleteView')]] : []),
      ],
      ''
    );
  }
  function restoreView({ q, unit }) {
    const names = new Set(state.catalog.objects.map((o) => o.name));
    if (!q.objects.every((n) => names.has(n))) return note(t('missingObjects'), true);
    const current = state.catalog.objects.filter((o) => q.objects.includes(o.name)).flatMap((o) => o.columns);
    if (
      !q.fields.every((n) => current.some((c) => c.name === n)) ||
      !q.tags.every((t) => current.some((c) => c.name === t.name && c.kind === 'TAG'))
    )
      return note(t('schemaChanged'), true);
    for (const key of ['objects', 'fields', 'chartFields', 'entities', 'sort', 'full']) state[key] = q[key];
    for (const id of ['start', 'end', 'min', 'max', 'size', 'window', 'points', 'match']) $(id).value = q[id];
    $('unit').value = unit;
    $('sourceUnit').value = q.sourceUnit || 'auto';
    $('from').value = $('to').value = '';
    $('aggregation').value = q.op;
    $('windowLabel').hidden = q.op === 'raw';
    $('offset').value = 0;
    $('objectSearch').value = $('fieldSearch').value = $('entitySearch').value = '';
    updateObjects();
    $('valueField').value = q.valueField;
    $('tagRows').replaceChildren();
    for (const tag of q.tags) {
      addTag();
      const [key, op, value] = $('tagRows').lastElementChild.children;
      key.value = tag.name;
      op.value = tag.op;
      value.value = tag.value;
      value.hidden = tag.op.endsWith('null');
    }
    $('advanced').hidden = !(q.tags.length || q.entities.length || q.min || q.max);
    $('filters').setAttribute('aria-expanded', String(!$('advanced').hidden));
    data = null;
    setUnit();
    openTab('data');
  }
  $('views').onchange = () => {
    const value = $('views').value;
    $('views').value = '';
    if (!value) return;
    try {
      if (value === 'save')
        vscode.postMessage({
          id: seq,
          type: 'saveView',
          q: { ...options(), sourceUnit: $('sourceUnit').value },
          unit: $('unit').value,
        });
      else if (value === 'remove') vscode.postMessage({ id: seq, type: 'removeView' });
      else restoreView(saved[Number(value)]);
    } catch (e) {
      note(e.message, true);
    }
  };
  window.addEventListener('message', ({ data: msg }) => {
    if (msg?.type === 'views') {
      updateViews(msg.saved);
      return;
    }
    if (!msg || msg.id !== seq) return;
    if (msg.progress != null) {
      progressText = t('progress', msg.progress.toLocaleString(language));
      return;
    }
    finishBusy();
    $('views').disabled = false;
    $('export').disabled = state.tab !== 'data' || !data;
    if (msg.cancelled) return;
    if (msg.error) {
      if (msg.type === 'open') {
        data = null;
        $('workspace').hidden = true;
        $('pagination').hidden = $('result').hidden = $('hits').hidden = true;
        $('export').disabled = true;
        $('views').disabled = true;
      }
      if (msg.type === 'query') {
        data = null;
        $('rows').replaceChildren();
        $('graph').hidden = true;
        $('export').disabled = true;
        $('range').textContent = t('queryFailed');
        $('page').textContent = '';
        $('next').disabled = $('prev').disabled = true;
      }
      note(msg.error, true);
      return;
    }
    try {
      const r = msg.result;
      if (msg.type === 'open') {
        state.catalog = r;
        inferredUnit = undefined;
        $('schemaMode').value = 'tables';
        state.objects = [r.objects[0].name];
        state.stats = state.layout = null;
        state.codecs = false;
        $('file').textContent = r.name;
        $('file').title = r.name;
        $('info').textContent =
          t(isTable() ? 'tableModel' : 'treeModel') +
          '  ·  v' +
          r.format_version +
          '  ·  ' +
          Number(r.size_bytes).toLocaleString(language) +
          ' B';
        $('workspace').hidden = false;
        showTab('data');
        data = null;
        setUnit();
        reset();
      } else if (msg.type === 'query') {
        chartKey = request.key;
        const chart = r.chart || data?.chart;
        data = { ...r, chart };
        const detected = !inferredUnit && inferTimeUnit(r.rows);
        if (detected) {
          inferredUnit = detected;
          updateTimeControls();
        }
        $('export').disabled = false;
        paintRows();
        if (tagNames.length) updateEntities(r.entities);
        $('graph').hidden = $('toggleChart').getAttribute('aria-expanded') === 'false';
        if ((r.chart || detected) && chart && !$('graph').hidden) plot.show(chart, time);
        vscode.postMessage({ type: 'rendered', id: msg.id, count: r.rows.length });
        if (request.q.locate && drill) details(r.rows.find((row) => row.id === selected));
      } else if (msg.type === 'codecs') {
        state.catalog = r;
        state.codecs = true;
        metadataView(state);
      } else if (msg.type === 'stats' || msg.type === 'structure') {
        state[msg.type === 'stats' ? 'stats' : 'layout'] = r;
        if (state.tab === 'data') updateEntities(allEntities);
        else metadataView(state);
      } else if (msg.type === 'export') note(t('exported', r.toLocaleString(language)));
      else if (msg.type === 'image') note(t('chartSaved'));
    } catch (e) {
      note(e.message, true);
      vscode.postMessage({ type: 'renderError', id: seq, error: e.message });
    }
  });

  function showSidebar(open) {
    $('sidebar').hidden = !open;
    $('side').setAttribute('aria-expanded', String(open));
  }
  $('side').onclick = () => showSidebar($('sidebar').hidden);
  showSidebar(window.innerWidth > 760);
  $('refresh').onclick = () => send('open');
  $('cancel').onclick = () => {
    cancel();
    note(t('cancelled'));
  };
  $('dismiss').onclick = () => note('');
  $('objects').onchange = () => changeObjects(checked('objects'));
  $('allObjects').onclick = () =>
    changeObjects(
      state.objects.length === state.catalog.objects.length
        ? [state.catalog.objects[0].name]
        : state.catalog.objects.map((o) => o.name)
    );
  $('fields').onchange = () => {
    state.fields = checked('fields');
    state.chartFields = null;
    state.sort = { index: 0, desc: false };
    updateProjection();
    filtered();
  };
  $('allFields').onclick = () => {
    for (const input of $('fields').querySelectorAll('input')) input.checked = !state.fields.length;
    $('fields').onchange();
  };
  $('pickDevices').onclick = () => {
    showSidebar(true);
    $('entitySearch').focus();
  };
  $('readEntities').onclick = () => send('stats');
  $('schemaMode').onchange = () => openTab('schema');
  $('entities').onchange = () => {
    state.entities = checked('entities');
    entityHint();
    if (state.entities.length) state.full = true;
    filtered();
  };
  $('allEntities').onclick = () => {
    state.entities = [];
    for (const input of $('entities').querySelectorAll('input')) input.checked = false;
    entityHint();
    filtered();
  };
  $('chartChoices').onchange = () => {
    state.chartFields = checked('chartChoices');
    filtered();
  };
  for (const [id, search] of [
    ['objects', 'objectSearch'],
    ['fields', 'fieldSearch'],
    ['entities', 'entitySearch'],
  ])
    $(search).oninput = () => filterList(id, search);
  for (const button of $('tabs').children) button.onclick = () => openTab(button.dataset.tab);
  for (const id of ['search', 'level'])
    $(id).oninput = () => {
      if (
        (state.tab === 'schema' &&
          ($('schemaMode').hidden || $('schemaMode').value === 'tables' || state.stats)) ||
        (state.tab === 'physical' && state.layout) ||
        (state.tab === 'stats' && state.stats)
      )
        metadataView(state);
    };
  for (const [id, panel] of [
    ['filters', 'advanced'],
    ['chartPick', 'chartChoices'],
    ['toggleChart', 'graph'],
  ]) {
    $(id).onclick = () => {
      const open = $(panel).hidden;
      $(panel).hidden = !open;
      $(id).setAttribute('aria-expanded', String(open));
      if (id === 'toggleChart') {
        $(id).textContent = t(open ? 'trendOpen' : 'trendClosed');
        if (open && data?.chart) plot.show(data.chart, time);
      }
    };
  }
  $('aggregation').onchange = () => {
    $('windowLabel').hidden = $('aggregation').value === 'raw';
    filtered();
  };
  for (const id of ['min', 'max', 'valueField', 'match', 'window', 'points', 'start', 'end'])
    $(id).oninput = () => {
      if (id === 'start' || id === 'end') $(id === 'start' ? 'from' : 'to').value = '';
      filtered();
    };
  $('tagAdd').onclick = addTag;
  $('apply').onclick = $('loadAll').onclick = () => {
    state.full = true;
    query();
  };
  $('reset').onclick = reset;
  $('unit').onchange = $('sourceUnit').onchange = setUnit;
  $('from').onchange = () => fromDate('from', 'start');
  $('to').onchange = () => fromDate('to', 'end');
  $('size').onchange = () => {
    $('offset').value = 0;
    query({ page: true });
  };
  $('offset').onchange = () => query({ page: true });
  $('prev').onclick = () => {
    $('offset').value = Math.max(0, data.offset - data.size);
    query({ page: true });
  };
  $('next').onclick = () => {
    $('offset').value = data.offset + data.size;
    query({ page: true });
  };
  $('detail').onclick = () => details(data?.rows.find((r) => r.id === selected));
  $('closeDrill').onclick = () => {
    $('drill').hidden = true;
    selected = null;
    drill = null;
    if (data) paintRows();
  };
  $('closeDialog').onclick = () => $('dialog').close();
  $('export').onchange = async (e) => {
    const ext = e.target.value;
    e.target.value = '';
    if (!ext) return;
    try {
      if (ext === 'csv' || ext === 'json') send('export', { ext, q: options() });
      else send('image', { ext, data: await plot.image(ext) });
    } catch (error) {
      note(error.message, true);
    }
  };
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      if (state.tab === 'data') showSidebar(true);
      $(state.tab === 'data' ? 'fieldSearch' : 'search').focus();
    }
  });
  send('open');
})();

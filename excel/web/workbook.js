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

import { MAX_COLUMNS } from './model.js';

const DATA_ROWS = 1048575; // Reserve the first row for the header.
const BULK_TEXT_LIMIT = 16384;
const encoder = new TextEncoder();

export function sheetNames(existing) {
  const used = new Set(['HISTORY', ...existing.map((s) => s.toUpperCase())]);
  return (raw) => {
    const stem = raw.replace(/[\x00-\x1f\\/:?*[\]]/g, '_').trim().replace(/^'+|'+$/g, '') || 'TsFile';
    for (let n = 1; ; ++n) {
      const suffix = n === 1 ? '' : ' (' + n + ')';
      const base = stem.slice(0, 31 - suffix.length).replace(/[\uD800-\uDBFF]$/, '').replace(/'+$/, '');
      const name = base + suffix;
      const key = name.toUpperCase();
      if (!used.has(key)) {
        used.add(key);
        return name;
      }
    }
  };
}

// Use typed cells even for headers and TAGs. Text such as "=1+1", "0001",
// or a nanosecond timestamp must never go through Excel's formula parser.
export function cell(value) {
  if (value === null) return { type: 'Empty' };
  if (typeof value === 'boolean') return { type: 'Boolean', basicValue: value };
  if (Number.isFinite(value)) return { type: 'Double', basicValue: value };
  const text = String(value);
  if (text.length > 32767 || text.includes('\0')) throw Error('cellLimit');
  return { type: 'String', basicValue: text };
}

// Excel on the web limits each request to 5 MB. Leave room for the Office.js
// envelope and split by column as well for individual very wide text rows.
export function* tiles(matrix, row, col = 0) {
  if (encoder.encode(JSON.stringify(matrix)).length <= 2 * 1024 * 1024) {
    yield { matrix, row, col };
  } else if (matrix.length > 1) {
    const mid = Math.floor(matrix.length / 2);
    yield* tiles(matrix.slice(0, mid), row, col);
    yield* tiles(matrix.slice(mid), row + mid, col);
  } else {
    const mid = Math.floor(matrix[0].length / 2);
    yield* tiles([matrix[0].slice(0, mid)], row, col);
    yield* tiles([matrix[0].slice(mid)], row, col + mid);
  }
}

async function write(context, sheet, offset, values, signal) {
  signal.throwIfAborted();
  for (const { matrix, row, col } of tiles(values.map((r) => r.map(cell)), offset)) {
    signal.throwIfAborted();
    // Excel for Mac 16.118 can reject a multi-cell valuesAsJson assignment
    // containing long strings. A 1x1 assignment preserves all 32,767 characters.
    // Keep these writes in the same sync and retain explicit String typing.
    const singles = [];
    const width = matrix[0].length;
    for (let i = 0; i < matrix.length; ++i) {
      for (let j = 0; j < width; ++j) {
        const value = matrix[i][j];
        if (value.type === 'String' && value.basicValue.length > BULK_TEXT_LIMIT) {
          singles.push({ r: row + i, c: col + j, value });
          matrix[i][j] = cell(null);
        }
      }
    }
    if (singles.length < matrix.length * width) {
      sheet.getRangeByIndexes(row, col, matrix.length, width).valuesAsJson = matrix;
    }
    for (const { r, c, value } of singles) {
      sheet.getRangeByIndexes(r, c, 1, 1).valuesAsJson = [[value]];
    }
    await context.sync();
  }
}

async function rollback(excel, ids) {
  // Sync errors may invalidate the old proxies. Match by immutable id, never
  // by a sheet name that someone else could have reused in the meantime.
  await excel.run(async (context) => {
    const sheets = context.workbook.worksheets;
    sheets.load('items/id');
    await context.sync();
    const created = sheets.items.filter((sheet) => ids.has(sheet.id));
    for (const sheet of created) sheet.delete();
    await context.sync();
  });
}

export async function importSheets(excel, reader, selection, signal, progress) {
  const ids = new Set();
  try {
    return await excel.run(async (context) => {
      const sheets = context.workbook.worksheets;
      sheets.load('items/name');
      await context.sync();
      const nextName = sheetNames(sheets.items.map((s) => s.name));
      const created = [];
      let total = 0;

      for (const { name, headers, index, tree } of selection) {
        if (headers.length > MAX_COLUMNS) throw Error('tooWide');
        let page;
        async function startPage() {
          signal.throwIfAborted();
          const target = nextName(name);
          const sheet = sheets.add(target);
          sheet.load('id');
          sheet.visibility = 'Hidden';
          await context.sync();
          ids.add(sheet.id);
          page = { sheet, name: target, count: 0, width: headers.length };
          created.push(page);

          const header = sheet.getRangeByIndexes(0, 0, 1, headers.length);
          header.format.fill.color = '#6237AD';
          header.format.font.color = '#FFFFFF';
          header.format.font.bold = true;
          header.format.rowHeight = 22;
          header.format.columnWidth = 100;
          sheet.getRange('A1').format.columnWidth = 155;
          if (tree) sheet.getRange('B1').format.columnWidth = 190;
          await write(context, sheet, 0, [headers], signal);
        }

        await startPage();
        for await (const batch of reader.rows(index)) {
          let offset = 0;
          while (offset < batch.length) {
            if (page.count === DATA_ROWS) await startPage();
            const rows = batch.slice(offset, offset + DATA_ROWS - page.count);
            await write(context, page.sheet, page.count + 1, rows, signal);
            page.count += rows.length;
            offset += rows.length;
            total += rows.length;
            progress(page.name, total);
          }
        }
      }

      signal.throwIfAborted();
      for (const { sheet, count, width } of created) {
        sheet.visibility = 'Visible';
        sheet.freezePanes.freezeRows(1);
        if (count) sheet.autoFilter.apply(sheet.getRangeByIndexes(0, 0, count + 1, width));
      }
      created[0].sheet.activate();
      await context.sync();
      signal.throwIfAborted();
      return { total, names: created.map((p) => p.name) };
    });
  } catch (error) {
    if (ids.size) {
      try {
        await rollback(excel, ids);
      } catch {
        throw Error('cleanup', { cause: error });
      }
    }
    throw error;
  }
}

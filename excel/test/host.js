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

// Minimal in-memory implementation of the Excel calls used by the task pane.
// The browser test replaces only the Office host. The reader is the real Wasm.
export function mockOffice() {
  const items = [{ id: 'initial', name: 'Table1' }];
  let id = 0;
  const workbook = {
    worksheets: {
      items,
      load() {},
      add(name) {
        const data = [];
        const sheet = {
          id: String(++id), name, data,
          load() {},
          delete() { items.splice(items.indexOf(sheet), 1); },
          activate() { sheet.active = true; },
          autoFilter: { apply(range) { sheet.filtered = range.height; } },
          freezePanes: { freezeRows(n) { sheet.frozen = n; } },
          getRange() { return { format: {} }; },
          getRangeByIndexes(row, col, height, width) {
            if (height + row > 1048576 || width + col > 16384) throw Error('Range overflow');
            return {
              format: { font: {}, fill: {} }, height,
              set valuesAsJson(matrix) {
                if (matrix.length !== height || matrix.some((r) => r.length !== width))
                  throw Error('Invalid matrix');
                for (const [i, values] of matrix.entries()) {
                  const line = data[row + i] ??= [];
                  for (const [j, value] of values.entries()) {
                    line[col + j] = value.type === 'Empty' ? null : value.basicValue;
                  }
                }
              },
            };
          },
        };
        items.push(sheet);
        return sheet;
      },
    },
  };
  const context = { workbook, async sync() {} };
  return { context, run: (f) => f(context) };
}

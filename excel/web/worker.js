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

import createReader from './reader.js';
import { plans, scan } from './model.js';

let reader, sheets, cursor;

async function open(file) {
  // Reject incomplete files before asking the SDK to read offsets.
  if (file.size < 17 || (await file.slice(0, 6).text()) !== 'TsFile' ||
      (await file.slice(-6).text()) !== 'TsFile') throw Error('invalid');
  const module = await createReader();
  module.FS.mkdir('/input');
  module.FS.mount(module.WORKERFS, { blobs: [{ name: 'data.tsfile', data: file }] }, '/input');
  reader = new module.Reader();
  let catalog;
  try {
    catalog = reader.open();
  } catch (error) {
    if (new Uint8Array(await file.slice(6, 7).arrayBuffer())[0] === 3) throw Error('legacy');
    throw error;
  }
  sheets = plans(catalog);
  if (!sheets.length) throw Error('empty');
  return {
    model: catalog.model,
    sheets: sheets.map(({ name, headers, sources }) => ({ name, headers, devices: sources.length })),
  };
}

// A single request is in flight. Pull the next batch only after Excel has
// acknowledged the previous one, even if the compressed file is very small.
self.onmessage = async ({ data: { action, file, index } }) => {
  try {
    let result;
    if (action === 'open') {
      result = await open(file);
    } else if (action === 'preview') {
      result = [...scan(reader, sheets[index], 5)].flat();
    } else {
      if (action === 'start') cursor = scan(reader, sheets[index]);
      result = cursor.next().value ?? null;
    }
    self.postMessage({ result });
  } catch (error) {
    self.postMessage({ error: error.message || 'decode' });
  }
};

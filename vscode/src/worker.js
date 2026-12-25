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

const { parentPort, workerData } = require('node:worker_threads');
const { readerText: t } = require('./i18n');
const { Reader } = require('./reader');
const reader = new Reader(workerData.file, workerData.bin);

async function run({ id, type, q, dest }, signal) {
  const progress = (n) => parentPort.postMessage({ id, progress: n });
  switch (type) {
    case 'open':
      return reader.open(signal);
    case 'structure':
      return reader.structure(signal);
    case 'codecs':
      return reader.codecs(signal);
    case 'stats':
      return reader.statistics(signal);
    case 'query': {
      const data = await reader.query(q, signal, progress);
      if (q.draw) data.chart = await reader.chart(q, signal, progress);
      return data;
    }
    case 'export':
      return reader.export(q, dest, signal, progress);
    default:
      throw Error(t('operation'));
  }
}

// Superseded requests are aborted, then drained before reusing the database.
let controller,
  queue = Promise.resolve();
parentPort.on('message', (request) => {
  controller?.abort();
  if (request.type === 'cancel') return;
  if (request.type === 'close') {
    queue.finally(async () => {
      await reader.dispose();
      parentPort.close();
    });
    return;
  }
  controller = new AbortController();
  const { signal } = controller;
  queue = queue.then(async () => {
    if (signal.aborted) return;
    const { id, type } = request;
    try {
      const result = await run(request, signal);
      if (!signal.aborted) parentPort.postMessage({ id, type, result });
    } catch (e) {
      if (!signal.aborted) parentPort.postMessage({ id, type, error: e.message });
    }
  });
});

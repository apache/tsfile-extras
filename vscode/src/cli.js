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

const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { readerText: t } = require('./i18n');

// Each process is tied to one editor document. Only the host supplies paths.
async function* lines({ bin, file, signal }, args) {
  signal?.throwIfAborted();
  const child = spawn(bin, [...args, file], {
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let diagnostic = '',
    failure;
  const exit = new Promise((resolve) => {
    child.on('error', (e) => {
      failure = e;
    });
    child.on('close', (code, reason) => resolve({ code, reason }));
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (s) => {
    diagnostic = (diagnostic + s).slice(-4096);
  });
  const kill = () => child.kill('SIGKILL');
  signal?.addEventListener('abort', kill, { once: true });
  const input = createInterface({ input: child.stdout, crlfDelay: Infinity });
  try {
    for await (const line of input) {
      signal?.throwIfAborted();
      if (line) yield line;
    }
    const { code, reason } = await exit;
    signal?.throwIfAborted();
    if (failure) throw failure;
    if (code !== 0) throw Error(t('cli', args[0], diagnostic.trim() || reason || code));
  } finally {
    signal?.removeEventListener('abort', kill);
    input.close();
    if (child.exitCode === null && !child.signalCode) kill();
    await exit;
  }
}

async function* records(ctx, args) {
  for await (const line of lines(ctx, [...args, '-f', 'ndjson'])) yield JSON.parse(line);
}

async function collect(ctx, args) {
  const result = [];
  for await (const item of records(ctx, args)) result.push(item);
  return result;
}

// Only parse the structural lines we display, never treat file contents as HTML.
async function sketch(ctx) {
  const groups = [],
    chunks = [],
    pages = [];
  let group, chunk, lo, hi;
  const less = (a, b) => b == null || BigInt(a) < BigInt(b);
  const more = (a, b) => b == null || BigInt(a) > BigInt(b);
  for await (const line of lines(ctx, ['sketch'])) {
    let m;
    if ((m = line.match(/^\|+ \[ChunkGroup\] of (.*), num of Chunks:(\d+)$/))) {
      group = { index: groups.length + 1, device: m[1], chunks: +m[2], start: null, end: null };
      groups.push(group);
      chunk = null;
    } else if (group && (m = line.match(/^\s*(\d+)\|\s*\[Chunk\] of .*/))) {
      const offset = m[1];
      const [, start = null, end = null, count = null] =
        line.match(/, startTime: (-?\d+) endTime: (-?\d+) count: (\d+)/) || [];
      chunk = {
        group: group.index,
        device: group.device,
        offset: +offset,
        start,
        end,
        count,
        size: 0,
        raw: 0,
        compressed: 0,
        pages: 0,
      };
      chunks.push(chunk);
      if (count !== null && count !== '0' && BigInt(start) <= BigInt(end)) {
        if (less(start, group.start)) group.start = start;
        if (more(end, group.end)) group.end = end;
        if (less(start, lo)) lo = start;
        if (more(end, hi)) hi = end;
      }
    } else if (
      chunk &&
      (m = line.match(
        /^\s*\d+\|\s*\[Chunk Header\].*measurementID=(.*), dataSize=(\d+), dataType=(\w+), compressionType=(\w+), encodingType=(\w+), size=(\d+)/
      ))
    ) {
      Object.assign(chunk, {
        name: m[1] || '(time)',
        size: +m[2] + +m[6],
        type: m[3],
        compression: m[4],
        encoding: m[5],
      });
    } else if (
      chunk &&
      (m = line.match(
        /^\s*(\d+)\|\s*\[Page(?: Header|Header-\d+)\].*HeaderSize:\s*(\d+), UncompressedSize:\s*(\d+), CompressedSize:\s*(\d+)/
      ))
    ) {
      pages.push({
        group: group.index,
        device: group.device,
        name: chunk.name,
        chunk: chunk.offset,
        offset: +m[1],
        header: +m[2],
        raw: +m[3],
        compressed: +m[4],
      });
      chunk.raw += +m[3];
      chunk.compressed += +m[4];
      chunk.pages++;
    }
  }
  for (const item of chunks) item.ratio = item.compressed ? +(item.raw / item.compressed).toFixed(3) : null;
  return { groups, chunks, pages, lo, hi, deviceCount: new Set(groups.map((g) => g.device)).size };
}

module.exports = { records, collect, sketch };

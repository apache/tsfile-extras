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
const path = require('node:path');

// The type and category codes are the public TsFile 2.5.1 C enums.
const types = [
  'BOOLEAN',
  'INT32',
  'INT64',
  'FLOAT',
  'DOUBLE',
  'TEXT',
  'VECTOR',
  null,
  'TIMESTAMP',
  'DATE',
  'BLOB',
  'STRING',
];
const categories = ['TAG', 'FIELD', 'ATTRIBUTE', 'TIME'];
const encodings = [
  'PLAIN',
  'DICTIONARY',
  'RLE',
  'DIFF',
  'TS_2DIFF',
  'BITMAP',
  'GORILLA_V1',
  'REGULAR',
  'GORILLA',
  'ZIGZAG',
  'FREQ',
  'CHIMP',
  'SPRINTZ',
  'RLBE',
  'CAMEL',
  'ALP',
];
const codecs = ['UNCOMPRESSED', 'SNAPPY', 'GZIP', 'LZO', 'SDT', 'PAA', 'PLA', 'LZ4', 'ZSTD', 'LZMA2'];
const maxFrame = 64 * 1024 * 1024;

function u32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
}

function text(s) {
  if (typeof s !== 'string' || s.includes('\0')) throw Error('Invalid TsFile name or filter');
  const b = Buffer.from(s);
  if (b.length > maxFrame) throw Error('Request too large');
  return Buffer.concat([u32(b.length), b]);
}

function request({ name, names, start, end, tags, any }, limit) {
  const range = Buffer.alloc(20);
  range.writeBigInt64LE(BigInt(start), 0);
  range.writeBigInt64LE(BigInt(end), 8);
  range.writeInt32LE(limit, 16);
  return Buffer.concat([
    text(name),
    range,
    u32(names.length),
    ...names.map(text),
    Buffer.from([Number(any)]),
    u32(tags.length),
    ...tags.flatMap((rule) => [text(rule.name), text(rule.op), text(String(rule.value ?? ''))]),
  ]);
}

class Frame {
  constructor(data) {
    this.data = data;
    this.pos = 0;
  }
  byte() {
    return this.data.readUInt8(this.pos++);
  }
  size() {
    const n = this.data.readUInt32LE(this.pos);
    this.pos += 4;
    return n;
  }
  bytes() {
    const length = this.size();
    const start = this.pos;
    this.pos += length;
    if (this.pos > this.data.length) throw Error('Truncated TsFile value');
    return this.data.subarray(start, this.pos);
  }
  text() {
    return this.bytes().toString('utf8');
  }
  cell() {
    const code = this.byte();
    if (code === 254) return null;
    const at = this.pos;
    switch (types[code]) {
      case 'BOOLEAN':
        return !!this.byte();
      case 'INT32':
        this.pos += 4;
        return this.data.readInt32LE(at);
      case 'INT64':
      case 'TIMESTAMP':
        this.pos += 8;
        return this.data.readBigInt64LE(at);
      case 'FLOAT':
        this.pos += 4;
        return this.data.readFloatLE(at);
      case 'DOUBLE':
        this.pos += 8;
        return this.data.readDoubleLE(at);
      case 'DATE': {
        this.pos += 4;
        const d = String(this.data.readInt32LE(at)).padStart(8, '0');
        return d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6);
      }
      case 'TEXT':
      case 'STRING':
        return this.text();
      case 'BLOB':
        return '0x' + this.bytes().toString('hex');
      default:
        throw Error('Unsupported TsFile data type ' + code);
    }
  }

  catalog() {
    const table = this.byte();
    const schemas = [];
    for (let i = this.size(); i > 0; --i) {
      const name = this.text(),
        columns = [];
      for (let j = this.size(); j > 0; --j) {
        const column = { name: this.text(), type: types[this.byte()], kind: categories[this.byte()] };
        if (!table) {
          column.encoding = encodings[this.byte()];
          column.compression = codecs[this.byte()];
        }
        if (!column.type || !column.kind) throw Error('Unsupported column ' + column.name);
        columns.push(column);
      }
      schemas.push({ name, columns });
    }
    if (table) {
      for (const object of schemas) {
        object.deviceCount = this.size();
        if (!this.byte()) continue;
        const tags = object.columns.filter((c) => c.kind === 'TAG');
        object.devices = [];
        for (let i = 0; i < object.deviceCount; i++)
          object.devices.push(JSON.stringify(tags.map(() => this.cell())));
      }
    }
    const objects = schemas.filter((o) => o.columns.length);
    objects.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    if (!objects.length) throw Error('文件中没有可读的表或设备');
    return { model: table ? 'table' : 'tree', objects };
  }
}

// Pipe reads do not preserve write boundaries. Accumulate only one frame.
async function* frames(stream) {
  const header = Buffer.alloc(4);
  let target = header,
    used = 0;
  for await (const chunk of stream) {
    let offset = 0;
    while (offset < chunk.length) {
      const n = chunk.copy(target, used, offset);
      used += n;
      offset += n;
      if (used !== target.length) continue;
      used = 0;
      if (target === header) {
        const length = header.readUInt32LE();
        if (length > maxFrame) throw Error('Invalid TsFile frame size');
        if (length) {
          target = Buffer.allocUnsafe(length);
          continue;
        }
        yield null;
      } else {
        yield new Frame(target);
        target = header;
      }
    }
  }
}

class NativeReader {
  constructor(file, bin) {
    this.file = file;
    this.bin = bin;
  }

  async close(force = false) {
    const child = this.child;
    if (!child) return;
    this.child = null;
    // EOF lets the idle backend release its reader normally. For an incomplete
    // response the pipe may be full, so stop the writer before waiting.
    if (force) {
      child.kill('SIGKILL');
      // The frame iterator can be suspended at yield with unread bytes.
      // Do not wait for close on a paused pipe.
      child.stdout.destroy();
    } else child.stdin.end();
    await this.closed;
  }

  async next(signal) {
    const { value, done } = await this.input.next();
    signal?.throwIfAborted();
    if (done) throw await this.failure;
    return value;
  }

  async open(signal) {
    signal?.throwIfAborted();
    await this.close();
    signal?.throwIfAborted();
    const child = (this.child = spawn(this.bin, [], { windowsHide: true, stdio: 'pipe' }));
    this.closed = new Promise((resolve) => child.once('close', resolve));
    this.input = frames(child.stdout);
    this.failure = new Promise((resolve) => {
      let detail = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (s) => {
        detail = (detail + s).slice(-4096);
      });
      child.once('error', resolve);
      child.stdin.on('error', (e) => {
        resolve(e);
        child.kill();
      });
      child.once('close', (code, reason) =>
        resolve(Error(detail.trim() || 'TsFile backend exited (' + (reason || code) + ')'))
      );
    });
    const abort = () => child.kill('SIGKILL');
    signal?.addEventListener('abort', abort, { once: true });
    try {
      child.stdin.write(text(this.file));
      return (await this.next(signal)).catalog();
    } catch (e) {
      await this.close(true);
      throw e;
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  }

  async *query(src, limit, signal) {
    signal?.throwIfAborted();
    // A cancelled scan discards the process and its partial binary stream.
    if (!this.child || this.child.exitCode !== null) await this.open(signal);
    const child = this.child;
    const abort = () => child.kill('SIGKILL');
    signal?.addEventListener('abort', abort, { once: true });
    let complete = false;
    try {
      child.stdin.write(request(src, limit));
      const header = await this.next(signal);
      const count = header.size();
      if (count !== src.names.length + 1) throw Error('Unexpected TsFile result column count');
      const names = [];
      for (let i = 0; i < count; i++) {
        const column = header.text();
        names.push(
          i === 0
            ? 'time'
            : !src.table && column.startsWith(src.name + '.')
              ? column.slice(src.name.length + 1)
              : column
        );
      }
      if (new Set(names).size !== count || !src.names.every((n) => names.includes(n)))
        throw Error('Unexpected TsFile result columns: ' + names.join(', '));
      for (;;) {
        const frame = await this.next(signal);
        if (!frame) break;
        while (frame.pos < frame.data.length) {
          const row = Object.create(null);
          for (const name of names) row[name] = frame.cell();
          yield row;
        }
      }
      complete = true;
    } finally {
      signal?.removeEventListener('abort', abort);
      if (!complete) await this.close(true);
    }
  }
}

const executable = (name) =>
  path.join(__dirname, '../runtime/bin/', name + (process.platform === 'win32' ? '.exe' : ''));
module.exports = { NativeReader, executable, frames };

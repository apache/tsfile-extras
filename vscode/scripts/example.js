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

// Generate a two-station demo. Unit IDs repeat across stations by design.
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const cli = path.resolve('runtime/bin/tsfile-cli' + (process.platform === 'win32' ? '.exe' : ''));
const dest = path.resolve(process.argv[2] || 'dist/pumps.tsfile');
fs.mkdirSync(path.dirname(dest), { recursive: true });
const lines = ['time,station,unit,temperature,pressure,running'];
for (let i = 0; i < 360; i++) {
  const time = Date.UTC(2026, 11, 17, 9) + i * 10000;
  for (let j = 0; j < 2; j++) {
    const spike = Math.exp(-(((i - 201) / 18) ** 2));
    const temp = 35 + 3 * j + 1.1 * Math.sin(i / 14 + j) + 0.42 * Math.sin(i / 3) + spike * (j ? 11 : 1.3);
    const pressure = 37 + Math.sin(i / 9 + j) * 1.7 + 0.3 * Math.sin(i * 0.95) + spike * (j ? 5 : 1);
    lines.push(
      [
        time,
        'S' + (j + 1),
        'P01',
        !j && i > 114 && i < 124 ? '\\N' : temp.toFixed(2),
        pressure.toFixed(2),
        i !== 225,
      ].join(',')
    );
  }
}
execFileSync(
  cli,
  [
    'write',
    '--table',
    'pumps',
    '--tag',
    'station',
    'STRING',
    '--tag',
    'unit',
    'STRING',
    '--field',
    'temperature',
    'DOUBLE',
    '--field',
    'pressure',
    'DOUBLE',
    '--field',
    'running',
    'BOOLEAN',
    '--stdin',
    '-o',
    dest,
  ],
  { input: lines.join('\n') + '\n' }
);
console.log(dest);

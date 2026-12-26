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

import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Resvg } from '@resvg/resvg-js';

const site = 'dist/site';
mkdirSync(site, { recursive: true });
cpSync('web', site, { recursive: true });
for (const file of ['reader.js', 'reader.wasm']) copyFileSync('build/' + file, site + '/' + file);
for (const file of ['LICENSE', 'NOTICE']) copyFileSync('../' + file, site + '/' + file + '.txt');

const logo = readFileSync('../vscode/resources/tsfile.svg');
for (const model of ['tree', 'table']) {
  copyFileSync('../vscode/test/fixtures/complex_' + model + '.tsfile', site + '/' + model + '.tsfile');
}
for (const width of [16, 32, 64, 80]) {
  const icon = new Resvg(logo, { fitTo: { mode: 'width', value: width }, font: { loadSystemFonts: false } });
  writeFileSync(site + '/icon-' + width + '.png', icon.render().asPng());
}

// Keep both test identities outside the served site. They can coexist with
// the HTTPS deployment without replacing its registration in Excel.
const template = readFileSync('manifest.xml', 'utf8');
function testManifest(id, title, titleZh, pane, base) {
  return template
    .replace(/<Id>[^<]+<\/Id>/, '<Id>' + id + '</Id>')
    .replace('TsFile Importer', title)
    .replace('TsFile 导入工具', titleZh)
    .replace('TsFile.Pane', pane)
    .replaceAll('https://localhost:3000/', base);
}

const loopback = testManifest(
  'c86d72e0-62db-4163-856c-8cb241bd8ead', 'TsFile Local Test', 'TsFile 本机测试',
  'TsFileLocal.Pane', 'http://localhost:3001/'
).replace('Open TsFile', 'Open TsFile Local').replace('打开 TsFile', '打开 TsFile 本机测试');
writeFileSync('dist/TsFile-Loopback-Test.xml', loopback);

const hosted = testManifest(
  '341e25a1-1836-482e-b021-4706a89d9f4d', 'TsFile Importer (Preview)', 'TsFile 导入工具（试用）',
  'TsFile.PreviewPane', '__HOSTED_BASE__/'
);
const helper = readFileSync('scripts/preview.html', 'utf8')
  .replace('__MANIFEST__', () => JSON.stringify(hosted).replaceAll('<', '\\u003c'));
writeFileSync('dist/preview.html', helper);

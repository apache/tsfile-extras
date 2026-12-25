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

// Exercise the archive after relocation, with no SDK paths in the test process.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { name, version, publisher, icon } = require('../package.json');
const target = process.platform + '-' + process.arch;
const file = name + '-' + target + '-' + version + '.vsix';
const archive = path.resolve(__dirname, '../dist', file);

async function verify() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tsfile packaged '));
  try {
    if (process.platform === 'win32') execFileSync('tar', ['-xf', archive, '-C', dir]);
    else execFileSync('unzip', ['-q', archive, '-d', dir]);
    const root = path.join(dir, 'extension');
    const xml = fs.readFileSync(path.join(dir, 'extension.vsixmanifest'), 'utf8');
    assert.ok(xml.includes('TargetPlatform="' + target + '"'));
    assert.ok(xml.includes('Publisher="' + publisher + '"'));
    assert.ok(xml.includes('Id="' + name + '"'));
    assert.ok(xml.includes('<Icon>extension/' + icon + '</Icon>'));
    const pkg = require(path.join(root, 'package.json'));
    assert.deepEqual([pkg.name, pkg.version, pkg.publisher, pkg.icon], [name, version, publisher, icon]);
    const defaults = require(path.join(root, 'package.nls.json'));
    const chinese = require(path.join(root, 'package.nls.zh.json'));
    assert.deepEqual(Object.keys(chinese).sort(), Object.keys(defaults).sort());
    assert.ok(xml.includes(defaults.description));
    for (const entry of [
      pkg.description,
      pkg.contributes.commands[0].title,
      pkg.contributes.customEditors[0].displayName,
    ]) {
      assert.match(entry, /^%\w+%$/);
      const key = entry.slice(1, -1);
      assert.ok(defaults[key] && chinese[key], key);
    }
    const readme = fs.readFileSync(path.join(root, 'readme.md'), 'utf8');
    assert.match(
      readme,
      /github\.com\/apache\/tsfile-extras\/blob\/(?:[a-f0-9]{40}|main)\/vscode\/README-zh\.md/
    );
    assert.doesNotMatch(readme, /\p{Script=Han}/u);
    const png = fs.readFileSync(path.join(root, icon));
    assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a');
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [128, 128]);
    for (const entry of [
      'LICENSE.txt',
      'NOTICE',
      'src/extension.js',
      'src/i18n.js',
      'src/worker.js',
      'web/index.html',
      'web/i18n.js',
      'web/vendor/echarts.min.js',
      'web/vendor/NOTICE',
      'web/vendor/LICENSE',
    ])
      fs.accessSync(path.join(root, entry));
    for (const entry of ['node_modules', 'build', 'dist', 'scripts', 'test', 'native'])
      assert.equal(fs.existsSync(path.join(root, entry)), false, entry);
    for (const key of ['DYLD_LIBRARY_PATH', 'LD_LIBRARY_PATH', 'TSFILE_HOME']) delete process.env[key];
    const { Reader } = require(path.join(root, 'src/reader.js'));
    const { executable } = require(path.join(root, 'src/native.js'));
    for (const app of ['tsfile-viewer', 'tsfile-cli']) fs.accessSync(executable(app), fs.constants.X_OK);
    const library = { darwin: 'lib/libtsfile.1.dylib', linux: 'lib/libtsfile.so.1', win32: 'bin/tsfile.dll' }[
      process.platform
    ];
    fs.accessSync(path.join(root, 'runtime', library));
    for (const model of ['tree', 'table']) {
      const input = path.resolve(__dirname, '../test/fixtures/complex_' + model + '.tsfile');
      const reader = new Reader(input);
      try {
        const catalog = await reader.open();
        assert.equal(catalog.model, model);
        if (model === 'table') {
          assert.deepEqual(
            catalog.objects.map((o) => o.deviceCount),
            [1, 20]
          );
          assert.equal(catalog.objects[1].devices.length, 20);
        }
        const data = await reader.query({ objects: [catalog.objects[0].name] });
        assert.equal(data.total, 20);
        assert.equal(data.rows[0].values[0], '0');
        assert.ok((await reader.statistics()).length);
        assert.ok((await reader.structure()).pages.length);
      } finally {
        await reader.dispose();
      }
    }
    const hash = createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
    fs.writeFileSync(archive + '.sha256', hash + '  ' + file + '\n');
    console.log('Verified', file, hash);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

verify().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

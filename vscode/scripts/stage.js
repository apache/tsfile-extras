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

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const prefix = process.argv[2] || process.env.TSFILE_HOME;
if (!prefix) throw Error('Specify the unpacked TsFile 2.5.1 SDK as an argument or TSFILE_HOME');
const sdk = fs.realpathSync(prefix);
const win = process.platform === 'win32';
const mac = process.platform === 'darwin';
const cli = win ? 'bin/tsfile-cli.exe' : 'bin/tsfile-cli';
const library = win ? 'bin/tsfile.dll' : mac ? 'lib/libtsfile.1.dylib' : 'lib/libtsfile.so.1';
const doc = fs.existsSync(path.join(sdk, 'share/doc/tsfile/LICENSE')) ? 'share/doc/tsfile' : '.';
const root = path.resolve(__dirname, '..');
const dest = path.join(root, 'runtime');
const cmake = (args) => execFileSync('cmake', args, { cwd: root, stdio: 'inherit' });
const build = path.join(root, 'build', process.platform + '-' + process.arch);
const info = JSON.parse(fs.readFileSync(path.join(sdk, 'share/tsfile/tsfile-build-config.json'), 'utf8'));
if (info.version !== '2.5.1' || info.runtime_library !== path.basename(library))
  throw Error('Expected a shared TsFile 2.5.1 SDK for this platform');
for (const f of [cli, library, path.join(doc, 'LICENSE'), path.join(doc, 'NOTICE')])
  fs.accessSync(path.join(sdk, f));
cmake([
  '-S',
  'native',
  '-B',
  build,
  '-DCMAKE_BUILD_TYPE=Release',
  '-DTsFile_DIR=' + path.join(sdk, 'lib/cmake/TsFile'),
  ...(mac
    ? [
        '-DCMAKE_OSX_DEPLOYMENT_TARGET=12.0',
        '-DCMAKE_OSX_ARCHITECTURES=' + (process.arch === 'arm64' ? 'arm64' : 'x86_64'),
      ]
    : []),
  ...(win ? ['-A', process.arch === 'arm64' ? 'ARM64' : 'x64'] : []),
]);
cmake(['--build', build, '--config', 'Release', '--parallel']);
fs.rmSync(dest, { recursive: true, force: true });
cmake(['--install', build, '--config', 'Release', '--prefix', dest]);
for (const item of [cli, library]) {
  const target = path.join(dest, item);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(sdk, item), target);
}
const vendor = path.join(root, 'web/vendor');
const echarts = path.join(root, 'node_modules/echarts');
fs.rmSync(vendor, { recursive: true, force: true });
fs.mkdirSync(vendor, { recursive: true });
for (const name of ['LICENSE', 'NOTICE']) {
  const contents = fs.readFileSync(path.join(sdk, doc, name), 'utf8');
  const notice = name === 'NOTICE' ? fs.readFileSync(path.join(root, '../NOTICE'), 'utf8') + '\n' : '';
  fs.writeFileSync(path.join(root, name), notice + contents);
  fs.copyFileSync(path.join(echarts, name), path.join(vendor, name));
}
fs.cpSync(path.join(echarts, 'licenses'), path.join(vendor, 'licenses'), { recursive: true });
fs.copyFileSync(path.join(echarts, 'dist/echarts.min.js'), path.join(vendor, 'echarts.min.js'));
if (!win) fs.chmodSync(path.join(dest, cli), 0o755);
const version = execFileSync(path.join(dest, cli), ['--version'], { encoding: 'utf8' }).trim();
if (!version.startsWith('tsfile-cli 2.5.1 ')) throw Error(version);
console.log(version);

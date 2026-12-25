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

// Install and exercise the actual archive with an isolated VS Code profile.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { version, name, publisher } = require('../package.json');
const target = process.platform + '-' + process.arch;
const vsix = path.resolve('dist', name + '-' + target + '-' + version + '.vsix');
const code =
  process.env.CODE_BIN ||
  (process.platform === 'darwin'
    ? '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'
    : 'code');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tsfile-vscode-'));
const logs = path.join(temp, 'profile'),
  folder = path.join(temp, 'extensions');
const args = [
  '--user-data-dir',
  logs,
  '--extensions-dir',
  folder,
  '--disable-telemetry',
  '--skip-welcome',
  '--skip-release-notes',
];
const env = { ...process.env, TSFILE_TEST_PROFILE: logs };
delete env.VSCODE_IPC_HOOK_CLI;
const run = (more) => execFileSync(code, [...args, ...more], { stdio: 'inherit', timeout: 100000, env });
try {
  execFileSync(process.execPath, ['scripts/example.js', path.join(temp, 'pumps.tsfile')]);
  run(['--install-extension', vsix, '--force']);
  const installed = fs.readdirSync(folder).find((f) => f.startsWith(publisher + '.' + name + '-'));
  if (!installed) throw Error('Missing installed extension');
  const dir = path.join(folder, installed);
  execFileSync(
    path.join(dir, 'runtime/bin/tsfile-cli' + (process.platform === 'win32' ? '.exe' : '')),
    ['--version'],
    { stdio: 'inherit' }
  );
  const app =
    process.env.CODE_APP ||
    (process.platform === 'darwin' ? '/Applications/Visual Studio Code.app/Contents/MacOS/Code' : code);
  delete env.ELECTRON_RUN_AS_NODE;
  console.log('Testing ' + dir);
  execFileSync(
    app,
    [
      ...args,
      '--new-window',
      '--extensionDevelopmentPath=' + dir,
      '--extensionTestsPath=' + path.resolve('test/host.js'),
    ],
    { stdio: 'inherit', env, timeout: 85000 }
  );
  if (!fs.existsSync(path.join(temp, 'passed'))) throw Error('No test completion from VS Code');
  console.log('VSIX smoke test passed');
} finally {
  if (fs.existsSync(path.join(temp, 'passed')))
    fs.rmSync(temp, { force: true, recursive: true, maxRetries: 3 });
  else console.log('Profile for diagnosis: ' + temp);
}

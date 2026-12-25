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

const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');

exports.run = async () => {
  const viewer = vscode.extensions.getExtension('apache-tsfile.tsfile-viewer');
  assert.ok(viewer, 'VS Code did not register the Apache TsFile Viewer extension');
  const profile = process.env.TSFILE_TEST_PROFILE;
  const logs = path.join(profile, 'logs');
  const fixtures = path.resolve(__dirname, './fixtures');
  const samples = [
    [path.join(fixtures, 'complex_tree.tsfile'), 20],
    [path.join(fixtures, 'complex_table.tsfile'), 20],
    [path.resolve(profile, '..', 'pumps.tsfile'), 100],
  ];
  const expected = new Map();
  for (const [file, count] of samples) {
    const uri = vscode.Uri.file(file);
    const marker = 'Rendered ' + count + ' rows';
    expected.set(marker, (expected.get(marker) || 0) + 1);
    await vscode.commands.executeCommand('vscode.open', uri);
    let detail = '';
    for (let trial = 0; trial < 120; trial++) {
      await delay(250);
      const logFiles = fs
        .readdirSync(logs, { recursive: true })
        .filter((f) => f.includes('TsFile Viewer') && f.endsWith('.log'));
      detail = logFiles.map((f) => fs.readFileSync(path.join(logs, f), 'utf8')).join('\n');
      if (detail.split(marker).length - 1 >= expected.get(marker)) break;
    }
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    assert.ok(viewer.isActive, 'Expected the installed Apache TsFile Viewer to be active');
    assert.equal(tab?.input?.viewType, 'tsfile.viewer', tab?.label);
    assert.ok(
      detail.split(marker).length - 1 >= expected.get(marker),
      'Expected ' + file + ' to render. ' + detail
    );
  }
  fs.writeFileSync(path.join(profile, '..', 'passed'), 'ok');
};

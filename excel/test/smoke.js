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

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { text } from 'node:stream/consumers';
import { chromium, webkit } from 'playwright-core';
import { handler } from '../scripts/site.js';
import { mockOffice } from './host.js';

const useWebKit = process.env.BROWSER === 'webkit';
const browser = useWebKit ? await webkit.launch() : await chromium.launch({ channel: 'chrome' });
const server = createServer(handler).listen(0, '127.0.0.1');
await once(server, 'listening');
const url = 'http://127.0.0.1:' + server.address().port;
try {
  const page = await browser.newPage({ viewport: { width: 320, height: 700 }, locale: 'zh-CN' });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('https://appsforoffice.microsoft.com/lib/1/hosted/office.js', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: 'window.Excel = (' + mockOffice.toString() + ')();' +
        'window.Office = { HostType: { Excel: "Excel" }, context: { displayLanguage: navigator.language,' +
        ' requirements: { isSetSupported: () => true } }, onReady: f => f({ host: "Excel" }) };',
    }));
  page.setDefaultTimeout(10000);
  const sheets = () => page.evaluate(() => window.Excel.context.workbook.worksheets.items);
  const shot = async (name) => {
    if (process.env.SCREENSHOTS) {
      await page.screenshot({ path: process.env.SCREENSHOTS + '/' + name + '.png', fullPage: true });
    }
  };
  async function wait(id) {
    await page.waitForFunction((id) => document.getElementById(id).offsetWidth ||
      document.querySelector('#feedback.error'), id);
    assert.equal(await page.locator('#feedback.error').count(), 0, await page.innerText('#feedback'));
    assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  }

  await page.goto(url + '/taskpane.html');
  await page.waitForSelector('#choose');
  await shot('start');
  await page.setInputFiles('#file', '../vscode/test/fixtures/complex_table.tsfile');
  await wait('inspect');
  assert.equal(await page.locator('#list input:checked').count(), 2);
  await page.locator('.choice button').nth(1).click();
  await page.waitForSelector('#preview[aria-label=table2]');
  assert.equal(await page.locator('tbody tr').count(), 5);
  await shot('tables');
  await page.click('#import');
  await wait('result');
  const [existing, first, second] = await sheets();
  assert.equal(existing.name, 'Table1');
  assert.equal(first.name, 'table1 (2)');
  assert.equal(first.active, true);
  assert.equal(second.name, 'table2');
  assert.equal(second.data.length, 21);
  assert.deepEqual(second.data[0], ['Time', 'site', 'rack', 'sensor', 'reading']);
  assert.deepEqual(second.data.slice(1, 4).map((r) => r[1]), [null, '', 'null']);
  assert.equal(second.filtered, second.data.length);

  await page.click('#again');
  await page.click('[data-sample=tree]');
  await wait('inspect');
  await shot('tree');
  await page.click('#import');
  await wait('result');
  const tree = (await sheets()).at(-1).data;
  assert.equal(tree.length, 61);
  assert.equal(tree[0].length, 13);
  assert.deepEqual(tree[0].slice(0, 5), ['Time', 'DeviceId', 'xx', 'xx_double', 'xx_text']);
  assert.deepEqual(tree[1].slice(0, 6), ['0', 'root.t3', true, 10.5, 'xx_0', null]);
  assert.deepEqual(tree[21].slice(0, 8), ['0', 'root.test.d1', null, null, null, 0, 0.5, 'value_0']);
  assert.equal(tree[41][1], 'root.test2.d2.t2');

  await page.click('#again');
  await page.click('[data-sample=table]');
  await wait('inspect');
  await page.uncheck('#all');
  assert.ok(await page.isDisabled('#import'));
  await page.locator('#list input').nth(1).check();
  await page.click('#import');
  await wait('result');
  assert.equal((await sheets()).length, 5);
  assert.deepEqual((await sheets()).at(-1).data, second.data);

  await page.click('#again');
  await page.click('[data-sample=tree]');
  await wait('inspect');
  // Cancel during a sync. Only the new sheet may be rolled back.
  await page.evaluate(() => {
    const context = window.Excel.context;
    context.sync = async () => {
      if (context.workbook.worksheets.items.length === 6) {
        context.sync = async () => {};
        document.getElementById('cancel').click();
      }
    };
  });
  await page.click('#import');
  await page.waitForSelector('#landing:visible');
  assert.match(await page.innerText('#feedback'), /已取消|Cancelled/);
  assert.equal((await sheets()).length, 5);

  await page.setInputFiles('#file', { name: 'bad.tsfile', mimeType: 'application/octet-stream',
    buffer: Buffer.from('incomplete') });
  await page.waitForSelector('#feedback.error');
  assert.equal((await sheets()).length, 5);

  await page.goto(new URL('../dist/preview.html', import.meta.url).href);
  for (const address of ['http://pilot.test/', 'https://localhost:3000/', 'https://pilot.test/?token=a']) {
    await page.fill('#base', address);
    assert.ok(await page.isDisabled('#download'));
  }
  await page.fill('#base', 'https://pilot.test/a&b/taskpane.html');
  assert.equal(await page.getAttribute('#preview', 'href'), 'https://pilot.test/a&b/taskpane.html');
  const downloaded = page.waitForEvent('download');
  await page.click('#download');
  const file = await downloaded;
  assert.equal(file.suggestedFilename(), 'TsFile-Excel-Preview.xml');
  const manifest = await text(await file.createReadStream());
  assert.doesNotMatch(manifest, /localhost|__HOSTED_BASE__/);
  assert.equal(manifest.split('https://pilot.test/a&amp;b/').length - 1, 8);
  assert.match(manifest, /TsFile Importer \(Preview\)/);
  assert.deepEqual(errors, []);
  console.log('Passed preview manifest, task pane, Wasm and simulated Excel writes on', browser.version());
} finally {
  await browser.close();
  server.close();
}

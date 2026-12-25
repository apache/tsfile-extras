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
const fs = require('node:fs/promises');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { randomBytes, createHash } = require('node:crypto');
const { languageFor, translator } = require('./i18n');

const language = languageFor(vscode.env.language);
const t = translator(language);
const viewType = 'tsfile.viewer';
const webRoot = path.resolve(__dirname, '../web');
const bin = path.resolve(
  __dirname,
  '../runtime/bin',
  process.platform === 'win32' ? 'tsfile-viewer.exe' : 'tsfile-viewer'
);

async function html(webview) {
  const nonce = randomBytes(18).toString('hex');
  const base = webview.asWebviewUri(vscode.Uri.file(webRoot)).toString();
  return (await fs.readFile(path.join(webRoot, 'index.html'), 'utf8'))
    .replaceAll('{{language}}', language)
    .replaceAll('{{nonce}}', nonce)
    .replaceAll('{{source}}', webview.cspSource)
    .replaceAll('{{base}}', base);
}

async function destination(uri, ext) {
  if (!['csv', 'json', 'svg', 'png'].includes(ext)) throw Error(t('exportFormat'));
  const chosen = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(uri.fsPath.replace(/\.tsfile$/i, '') + '-export.' + ext),
    filters: { [ext.toUpperCase()]: [ext] },
  });
  if (!chosen) return;
  if (
    chosen.scheme !== 'file' ||
    path.extname(chosen.fsPath).toLowerCase() !== '.' + ext ||
    chosen.fsPath === uri.fsPath
  )
    throw Error(t('localFile', ext));
  return chosen.fsPath;
}

async function saveImage(dest, ext, data) {
  if (typeof data !== 'string' || data.length > 32 * 1024 * 1024) throw Error(t('imageSize'));
  const content = ext === 'png' ? Buffer.from(data, 'base64') : Buffer.from(data);
  if (
    ext === 'png'
      ? !content.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
      : !data.trimStart().startsWith('<svg')
  )
    throw Error(t('imageFormat'));
  const temp = dest + '.' + randomBytes(12).toString('hex') + '.tmp';
  try {
    await fs.writeFile(temp, content, { flag: 'wx' });
    await fs.rename(temp, dest);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

async function resolveCustomEditor({ uri }, panel, log, workspaceState) {
  const viewsKey = 'views.' + createHash('sha256').update(uri.toString()).digest('hex');
  const views = () => workspaceState.get(viewsKey, []);
  const web = panel.webview;
  web.options = { enableScripts: true, localResourceRoots: [vscode.Uri.file(webRoot)] };
  const page = await html(web);
  const worker = new Worker(path.join(__dirname, 'worker.js'), {
    workerData: { file: uri.fsPath, bin, language },
  });
  let disposed = false,
    failed,
    last;
  const send = (msg) => {
    if (!disposed) void web.postMessage(msg);
  };
  worker.on('message', (msg) => {
    if (msg.error) log.warn(msg.type + ' failed');

    send(msg);
  });
  worker.on('error', (e) => {
    failed = e.message;
    log.error(failed);
    send({ id: last, error: failed });
  });
  worker.on('exit', (code) => {
    if (!disposed && !failed) {
      failed = t('workerExit', code);
      send({ id: last, error: failed });
    }
  });
  const listener = web.onDidReceiveMessage(async (msg) => {
    if (!msg || !Number.isSafeInteger(msg.id)) return;
    const { id, type, q, ext } = msg;
    if (type === 'saveView' || type === 'removeView') {
      try {
        let saved = views();
        if (type === 'saveView') {
          const name = (
            await vscode.window.showInputBox({
              title: t('saveView'),
              prompt: t('viewName'),
              validateInput: (v) => {
                if (!v.trim() || v.length > 80) return t('nameLength');
                if (views().some((x) => x.name === v.trim())) return t('nameExists');
              },
            })
          )?.trim();
          if (!name || disposed) return;
          saved = [...views(), { name, q, unit: msg.unit }];
        } else {
          const name = await vscode.window.showQuickPick(
            saved.map((v) => v.name),
            { title: t('deleteView') }
          );
          if (!name || disposed) return;
          saved = views().filter((v) => v.name !== name);
        }
        await workspaceState.update(viewsKey, saved);
        send({ type: 'views', saved });
      } catch (e) {
        vscode.window.showErrorMessage(e.message);
      }
      return;
    }
    if (type === 'open') send({ type: 'views', saved: views() });
    if (type === 'rendered') {
      if (last === id && Number.isSafeInteger(msg.count)) log.info('Rendered ' + msg.count + ' rows');
      return;
    }
    if (type === 'renderError') {
      log.error(String(msg.error));
      return;
    }
    last = id;
    try {
      if (failed) throw Error(failed);
      if (['open', 'query', 'cancel', 'structure', 'stats', 'codecs'].includes(type)) {
        worker.postMessage({ id, type, q });
      } else if (type === 'export' || type === 'image') {
        const data = type === 'export';
        if (!(data ? ['csv', 'json'] : ['png', 'svg']).includes(ext)) throw Error(t('exportFormat'));
        const dest = await destination(uri, ext);
        if (disposed || id !== last) return;
        if (!dest) send({ id, type, cancelled: true });
        else if (data) worker.postMessage({ id, type, q, dest });
        else {
          await saveImage(dest, ext, msg.data);
          send({ id, type, result: true });
        }
      }
    } catch (e) {
      send({ id, type, error: e.message });
    }
  });
  panel.onDidDispose(() => {
    disposed = true;
    listener.dispose();
    worker.postMessage({ type: 'close' });
  });
  web.html = page;
}

function activate(context) {
  const log = vscode.window.createOutputChannel('TsFile Viewer', { log: true });
  context.subscriptions.push(
    log,
    vscode.window.registerCustomEditorProvider(
      viewType,
      {
        async openCustomDocument(uri) {
          if (uri.scheme !== 'file') throw Error(t('localOnly'));
          if (!(await fs.stat(uri.fsPath)).isFile()) throw Error(t('regularFile'));
          await fs.access(bin, fs.constants.X_OK);
          return { uri, dispose() {} };
        },
        resolveCustomEditor: (doc, panel) => resolveCustomEditor(doc, panel, log, context.workspaceState),
      },
      { webviewOptions: { retainContextWhenHidden: true } }
    ),
    vscode.commands.registerCommand('tsfile.open', async () => {
      const chosen = await vscode.window.showOpenDialog({
        filters: { TsFile: ['tsfile'] },
        canSelectMany: false,
      });
      if (chosen?.length) await vscode.commands.executeCommand('vscode.openWith', chosen[0], viewType);
    })
  );
}

module.exports = { activate };

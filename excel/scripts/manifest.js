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

import { readFileSync, writeFileSync } from 'node:fs';

const local = 'https://localhost:3000/';
const base = new URL(process.argv[2] ?? local);
if (base.protocol !== 'https:' || base.search || base.hash || base.username || base.password) {
  throw Error('Provide an HTTPS base URL without credentials, query or fragment.');
}
if (!base.pathname.endsWith('/')) base.pathname += '/';

const manifest = readFileSync('manifest.xml', 'utf8')
  .replaceAll(local, () => base.href.replaceAll('&', '&amp;'));
writeFileSync('dist/manifest.xml', manifest);
console.log('Staged dist/manifest.xml for ' + base.href);

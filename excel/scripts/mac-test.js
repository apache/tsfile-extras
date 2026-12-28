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

import { createServer } from 'node:http';
import { handler } from './site.js';

// The local test manifest is separate from the HTTPS deployment manifest.
const servers = [];
for (const host of ['127.0.0.1', '::1']) {
  const server = createServer((req, res) => {
    if (req.headers.host !== 'localhost:3001') return res.writeHead(403).end();
    res.setHeader('Cache-Control', 'no-store');
    return handler(req, res);
  });
  servers.push(server);
  server.on('error', (e) => {
    console.error('Cannot bind the local test server', e.code);
    for (const instance of servers) instance.close();
    process.exitCode = 1;
  });
  server.listen(3001, host, () => console.log('TsFile Local Test on ' + host + ' port 3001'));
}

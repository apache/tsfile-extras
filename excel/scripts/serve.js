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

import { readFileSync } from 'node:fs';
import { createServer as http } from 'node:http';
import { createServer as https } from 'node:https';
import { handler } from './site.js';

if (process.argv.includes('--preview')) {
  http(handler).listen(0, '127.0.0.1', function () {
    console.log('Browser preview at http://127.0.0.1:' + this.address().port + '/taskpane.html');
  });
} else {
  const { TLS_CERT, TLS_KEY } = process.env;
  if (!TLS_CERT || !TLS_KEY) throw Error('Set TLS_CERT and TLS_KEY to a trusted localhost certificate and key.');
  const config = { cert: readFileSync(TLS_CERT), key: readFileSync(TLS_KEY) };
  https(config, handler).listen(3000, 'localhost', () => {
    console.log('Listening at https://localhost:3000/taskpane.html');
  });
}

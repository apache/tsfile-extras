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

export class ReaderClient {
  #worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  #pending;

  constructor() {
    this.#worker.onmessage = ({ data }) => {
      const { resolve, reject } = this.#pending;
      this.#pending = null;
      if (data.error) reject(Error(data.error));
      else resolve(data.result);
    };
    this.#worker.onerror = () => this.close('decode');
    this.#worker.onmessageerror = () => this.close('decode');
  }

  request(action, options) {
    return new Promise((resolve, reject) => {
      if (!this.#worker) throw Error('cancelled');
      if (this.#pending) throw Error('busy');
      this.#pending = { resolve, reject };
      this.#worker.postMessage({ action, ...options });
    });
  }

  async *rows(index) {
    let rows = await this.request('start', { index });
    while (rows) {
      yield rows;
      rows = await this.request('next');
    }
  }

  close(reason = 'cancelled') {
    this.#worker?.terminate();
    this.#worker = null;
    this.#pending?.reject(Error(reason));
    this.#pending = null;
  }
}

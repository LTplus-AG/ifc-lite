/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { ValueReport } from './values-check.js';
import { createValuesClient, type ValuesWorkerLike } from './values-client.js';
import type { ValuesWorkerRequest } from './values-check-protocol.js';

const report = (code: string): ValueReport => ({ problems: [{ code, message: code }], failedChecks: [], hidden: [], disabled: [] });

it('ifcx-param#95 reloads after a watchdog and replaces the worker only after a trap', async () => {
  const workers: (ValuesWorkerLike & { posted: ValuesWorkerRequest[] })[] = [];
  const client = createValuesClient({
    create: () => {
      const worker: (typeof workers)[number] = {
        posted: [], onmessage: null, onerror: null, onmessageerror: null, terminate: () => {},
        postMessage(message) {
          this.posted.push(message);
          const answer = message.values.width === 3
            ? { problems: [], failedChecks: [], hidden: [], disabled: [], pending: 'fuel' }
            : report(String(message.values.width));
          const data = message.values.width === 0 ? { id: message.id, error: 'trap' } : { id: message.id, report: answer };
          queueMicrotask(() => this.onmessage?.({ data } as MessageEvent));
        },
      };
      workers.push(worker);
      return worker;
    },
  });
  const [cabinet, shelf] = ['cabinet', 'shelf'].map((definition) => ({ definition, documents: [], meshes: [] }));
  assert.deepEqual(await client.check(cabinet, { width: 1 }), report('1'));
  assert.deepEqual(await client.check(cabinet, { width: 2 }), report('2'));
  assert.equal((await client.check(shelf, { width: 3 }))?.pending, 'fuel');
  await client.check(shelf, { width: 4 });
  assert.deepEqual(workers[0].posted.map(({ open }) => open?.definition), ['cabinet', undefined, 'shelf', 'shelf']);
  assert.equal(workers.length, 1, 'a stopped load can retry in the same worker');
  await assert.rejects(client.check(shelf, { width: 0 }), /trap/);
  await client.check(shelf, { width: 4 });
  assert.deepEqual(workers[1].posted.map(({ open }) => open?.definition), ['shelf'], 'a new worker has no definition');
});

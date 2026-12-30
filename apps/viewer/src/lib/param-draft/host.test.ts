/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { Evaluator } from '@ifc-lite/ifcx';
import { createIfcxEvaluator } from '@ifc-lite/param-runtime';
import type { LatestWorkerLike } from '../workers/latest-worker.js';
import { cabinetSource } from './__tests__/cabinet-model.js';
import { createDraftActions } from './actions.js';
import { createDraftHost } from './host.js';
import type { HostWorkerRequest, HostWorkerResponse } from './host-protocol.js';

function worker() {
  const sent: HostWorkerRequest[] = [];
  let stops = 0;
  const transport: LatestWorkerLike<HostWorkerRequest, HostWorkerResponse> = {
    onmessage: null, onerror: null, onmessageerror: null,
    postMessage(message) { sent.push(message); },
    terminate() { stops++; },
  };
  return {
    sent, transport, stops: () => stops,
    reply(data: HostWorkerResponse) { transport.onmessage?.(new MessageEvent('message', { data })); },
  };
}

const file = { documents: [], meshes: [] };
const page: Required<Evaluator> = {
  async evaluate() { throw new Error('unexpected geometry'); },
  release() {},
};

it('ifcx-param#95 ending the draft settles a running values request and prevents a worker restart', async () => {
  const w = worker();
  const host = createDraftHost(page, () => w.transport);
  const request = host.values({ file, definition: '{}', profile: ['Body'], values: {} });
  assert.equal(w.sent[0].ask, 'values');
  host.dispose();
  host.dispose();
  w.reply({ id: w.sent[0].id, ask: 'values', answer: { status: 'failed', message: 'late' }, evaluator: 'late' });
  assert.equal((await request).status, 'pending');
  assert.equal((await host.canonical!({}, file)).status, 'pending');
  assert.equal(w.stops(), 1);
  assert.equal(w.sent.length, 1);
  assert.notEqual(host.id, 'late');
});

it('ifcx-param#95 a worker trap terminates its worker and does not stamp a later canonical answer', async () => {
  const broken = worker(), next = worker();
  let count = 0;
  const host = createDraftHost(page, () => (++count === 1 ? broken : next).transport);
  const first = host.canonical!({}, file);
  broken.reply({ id: broken.sent[0].id, error: 'trap' });
  await assert.rejects(first, /trap/);
  const retry = host.canonical!({}, file);
  next.reply({ id: next.sent[0].id, ask: 'canonical', answer: { status: 'ok', json: '{}' }, evaluator: 'ifcx-param@0.5.0' });
  assert.deepEqual(await retry, { status: 'ok', json: '{}' });
  assert.equal(host.id, 'ifcx-param@0.5.0');
  host.dispose();
  assert.deepEqual([broken.stops(), next.stops()], [1, 1]);
});

// Delay the actual page client's startup. Its file registry is empty until it sends
// 'evaluate', so releasing on cancellation alone leaves the worker holding the file.
for (const reply of ['result', 'error'] as const) {
  it(`ifcx-param#95 cancelling before geometry starts still releases the worker file after ${reply}`, async t => {
    const f = cabinetSource();
    const w = worker();
    let started!: () => void;
    const init = new Promise<void>(resolve => { started = resolve; });
    const messages: { type: string; id?: number; file?: number }[] = [];
    class GeometryWorker extends EventTarget {
      postMessage(message: (typeof messages)[number]) {
        messages.push(message);
        if (message.type === 'init') started();
      }
      terminate() { messages.push({ type: 'terminate' }); }
    }
    const geometry = new GeometryWorker();
    const shared = createIfcxEvaluator({ createWorker: () => geometry });
    t.after(shared.dispose);
    const actions = createDraftActions(f.source, () => createDraftHost(shared, () => w.transport));
    t.after(actions.dispose);
    w.transport.postMessage = ({ id }) => {
      w.reply({ id, ask: 'values', evaluator: 'ifcx-param@0.5.0',
        answer: { status: 'ok', sourceHash: 'unused', derived: {}, properties: {} } });
    };
    const pending = actions.changeDraft('m', [{ op: 'set_inputs', path: 'cabinet', inputs: { width: 0.9 } }]);
    await init;
    f.update({ layerStack: [...f.stack] });
    await assert.rejects(pending, /changed/);
    assert.equal(w.stops(), 1);
    assert.equal(actions.getState().draft, null);
    assert.deepEqual(messages.map(m => m.type), ['init'], 'cancellation finished before the page worker was ready');
    geometry.dispatchEvent(new MessageEvent('message', { data: { type: 'ready' } }));
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(messages.map(m => m.type), ['init', 'evaluate'], 'the worker still needs the open file');
    const { id, file } = messages[1];
    assert.equal(typeof file, 'number');
    const data = reply === 'error'
      ? { type: 'error', id, message: 'geometry failed' }
      : { type: 'result', id, result: { status: 'pending', message: 'limit' } };
    geometry.dispatchEvent(new MessageEvent('message', { data }));
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(messages.map(m => m.type), ['init', 'evaluate', 'release']);
    assert.equal(messages[2].file, file);
  });
}

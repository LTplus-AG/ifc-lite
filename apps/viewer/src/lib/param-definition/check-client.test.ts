/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DefinitionCheck } from './check.js';
import type { DefinitionWorkerLike } from './check-client.js';
import type { DefinitionWorkerRequest, DefinitionWorkerResponse } from './definition-check-protocol.js';
import { requiredModule } from '@/i18n/__tests__/required-module';

// Loaded per test, so a production revert fails an assertion, not the file load (#8890).
let createDefinitionChecker: typeof import('./check-client.js').createDefinitionChecker;
beforeEach(async () => {
  ({ createDefinitionChecker } = await requiredModule(() => import('./check-client.js'), './check-client.js exists'));
});

class FakeWorker implements DefinitionWorkerLike {
  onmessage: DefinitionWorkerLike['onmessage'] = null;
  onerror: DefinitionWorkerLike['onerror'] = null;
  onmessageerror: DefinitionWorkerLike['onmessageerror'] = null;
  posted: DefinitionWorkerRequest[] = [];
  terminated = false;
  postMessage(message: DefinitionWorkerRequest): void { this.posted.push(message); }
  terminate(): void { this.terminated = true; }
  answer(data: DefinitionWorkerResponse): void { this.onmessage?.(new MessageEvent('message', { data })); }
}

const result = (message: string): DefinitionCheck => ({ messages: [{ severity: 'error', from: 0, to: 1, line: 1, column: 1, message }] });

function setup(timeoutMs?: number) {
  const workers: FakeWorker[] = [];
  const checker = createDefinitionChecker({ timeoutMs, create: () => { const worker = new FakeWorker(); workers.push(worker); return worker; } });
  return { workers, checker };
}

describe('definition checker (LTplus-AG/ifcx-param#34)', () => {
  it('never resolves an old request with its result once a newer one exists', async () => {
    const { workers, checker } = setup();
    const first = checker.check('one', []);
    const second = checker.check('two', []);
    const third = checker.check('three', []);
    const [worker] = workers;
    assert.deepEqual(worker.posted.map((m) => m.text), ['one'], 'one check runs at a time');
    worker.answer({ id: worker.posted[0].id, check: result('old') });
    assert.equal(await first, null);
    assert.equal(await second, null);
    assert.deepEqual(worker.posted.map((m) => m.text), ['one', 'three']);
    worker.answer({ id: worker.posted[0].id, check: result('late repeat') });
    worker.answer({ id: worker.posted[1].id, check: result('new') });
    assert.deepEqual(await third, result('new'));
    assert.equal(workers.length, 1);
  });

  it('replaces a worker that reported an error or crashed', async () => {
    const { workers, checker } = setup();
    const trapped = checker.check('a', []);
    workers[0].answer({ id: workers[0].posted[0].id, error: 'unreachable' });
    await assert.rejects(trapped, /unreachable/);
    const crashed = checker.check('b', []);
    workers[1].onerror?.(Object.assign(new Event('error'), { message: 'crash' }) as ErrorEvent);
    await assert.rejects(crashed, /crash/);
    assert.deepEqual(workers.map((worker) => worker.terminated), [true, true]);
    const next = checker.check('c', []);
    workers[2].answer({ id: workers[2].posted[0].id, check: result('c') });
    assert.deepEqual(await next, result('c'));
  });

  it('stops a check that takes too long and runs the waiting one in a new worker', async () => {
    const { workers, checker } = setup(5);
    const stuck = checker.check('stuck', []);
    await assert.rejects(stuck, /too long/);
    assert.equal(workers[0].terminated, true);
    const next = checker.check('fine', []);
    workers[1].answer({ id: workers[1].posted[0].id, check: result('fine') });
    assert.deepEqual(await next, result('fine'));
  });

  it('answers open requests with null when disposed', async () => {
    const { workers, checker } = setup();
    const open = [checker.check('a', []), checker.check('b', [])];
    checker.dispose();
    assert.deepEqual(await Promise.all(open), [null, null]);
    assert.equal(workers[0].terminated, true);
  });
});

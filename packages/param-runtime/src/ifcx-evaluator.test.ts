/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import type { Evaluator } from '@ifc-lite/ifcx';
import { createIfcxEvaluator } from './index.js';
import { answerEvaluation, evaluateOnApi, meshTransferables } from './evaluator/evaluator-core.js';
import type { EvaluatorWorkerInbound, EvaluatorWorkerOutbound } from './evaluator/evaluator-protocol.js';

class TestWorker extends EventTarget {
  terminated = false;
  requests: EvaluatorWorkerInbound[] = [];
  transferCounts: number[] = [];

  constructor(private readonly answer: (request: EvaluatorWorkerInbound) => EvaluatorWorkerOutbound | undefined) {
    super();
  }

  postMessage(request: EvaluatorWorkerInbound) {
    this.requests.push(structuredClone(request));
    const response = this.answer(request);
    if (!response) return;
    const transfer = response.type === 'result' ? meshTransferables(response.result) : [];
    this.transferCounts.push(transfer.length);
    const data = structuredClone(response, { transfer });
    queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data })));
  }

  terminate() {
    this.terminated = true;
  }
}

function request(width: number): Parameters<Evaluator['evaluate']>[0] {
  const node = { path: 'instance', attributes: new Map(), children: new Map() };
  return {
    definitionJson: '{"id":"test"}', definitionDigest: 'sha256-definition',
    valuesJson: JSON.stringify({ width }), profile: ['Body', 'Clearance'],
    occurrence: { expressId: 1, node, scene: new Map([[node.path, node]]) },
  };
}

test('#13035 uses a single lazy worker, transferring local mesh buffers and retaining diagnostics', async () => {
  const a = request(1);
  const b = request(2);
  const worker = new TestWorker(message => {
    if (message.type === 'init') return { type: 'ready' };
    const result = evaluateOnApi((definition, values, profile) => {
      assert.equal(definition, a.definitionJson);
      assert.deepEqual(profile, ['Body', 'Clearance']);
      const width = JSON.parse(values).width;
      if (width === 2) return { status: 'evaluation-error', message: 'Bad input', code: 'range', path: '#/width', at: '#/ops/3' };
      return {
        status: 'ok', sourceHash: 'test-hash', records: { width },
        children: [{ name: 'Body', path: 'body', outputDigest: 'mesh-digest', invisible: false,
          mesh: { positions: new Float64Array([0, 0, 0, width, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) } }],
      };
    }, message.input);
    return { type: 'result', id: message.id, result };
  });
  let starts = 0;
  const evaluator = createIfcxEvaluator({ createWorker: () => { starts++; return worker; } });
  try {
    assert.equal(starts, 0);
    const [success, failure] = await Promise.all([evaluator.evaluate(a), evaluator.evaluate(b)]);
    assert.equal(starts, 1);
    assert.deepEqual(worker.requests.map(message => message.type), ['init', 'evaluate', 'evaluate']);
    assert.deepEqual(worker.transferCounts, [0, 2, 0]);
    for (const message of worker.requests) {
      if (message.type === 'evaluate') {
        assert.equal(message.input.definitionDigest, a.definitionDigest);
        assert.equal('occurrence' in message.input, false);
      }
    }
    assert.equal(success.status, 'ok');
    assert.equal(success.sourceHash, 'test-hash');
    assert.deepEqual(success.records, { width: 1 });
    assert.deepEqual(success.meshes, [{
      name: 'Body', invisible: false, positions: new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]),
    }]);
    assert.deepEqual(failure, { status: 'failed', message: 'Bad input (#/width at #/ops/3)', code: 'range' });
  } finally {
    evaluator.dispose();
  }
  assert.equal(worker.terminated, true);
});

test('#13035 a deadline kills the worker; queued work retries on a fresh one; the killing definition cools down', async () => {
  const hung = new TestWorker(message => message.type === 'init' ? { type: 'ready' } : undefined);
  const answering = () => new TestWorker(message => message.type === 'init'
    ? { type: 'ready' }
    : { type: 'result', id: message.id, result: { status: 'pending', message: 'later' } });
  const workers = [hung, answering(), answering()];
  const evaluator = createIfcxEvaluator({ createWorker: () => workers.shift()!, requestTimeoutMs: 10, retryAfterMs: 1000 });
  let now = 0;
  mock.method(Date, 'now', () => now);
  const other = { ...request(2), definitionDigest: 'sha256-other' };
  try {
    const [killed, queued] = await Promise.allSettled([evaluator.evaluate(request(1)), evaluator.evaluate(other)]);
    assert.equal(killed.status, 'rejected');
    assert.match(String(killed.reason), /did not answer within 10 ms/);
    assert.deepEqual(queued, { status: 'fulfilled', value: { status: 'pending', message: 'later' } });
    assert.equal(hung.terminated, true);
    assert.deepEqual(hung.requests.map(message => message.type), ['init', 'evaluate']);
    assert.equal(workers.length, 1);
    // The definition that hung fails at once while cooling down, without a new worker.
    await assert.rejects(evaluator.evaluate(request(3)), /did not answer within 10 ms/);
    assert.equal(workers.length, 1);
    now = 1000;
    assert.deepEqual(await evaluator.evaluate(request(3)), { status: 'pending', message: 'later' });
  } finally {
    evaluator.dispose();
    mock.restoreAll();
  }
  await assert.rejects(evaluator.evaluate(request(4)), /disposed/);
});

test('#13035 a failed start cools down instead of starting a worker per occurrence', async () => {
  let starts = 0;
  const evaluator = createIfcxEvaluator({
    createWorker: () => {
      starts++;
      return new TestWorker(() => ({ type: 'init-error', message: 'wasm 404' }));
    },
    retryAfterMs: 1000,
  });
  let now = 0;
  mock.method(Date, 'now', () => now);
  try {
    for (const width of [1, 2, 3]) {
      await assert.rejects(
        evaluator.evaluate({ ...request(width), definitionDigest: `sha256-${width}` }),
        /failed to start: wasm 404/,
      );
    }
    assert.equal(starts, 1);
    now = 1000;
    await assert.rejects(evaluator.evaluate(request(4)), /failed to start: wasm 404/);
    assert.equal(starts, 2);
  } finally {
    evaluator.dispose();
    mock.restoreAll();
  }
});

test('#13035 dispose() with queued work starts no new worker', async () => {
  let starts = 0;
  const evaluator = createIfcxEvaluator({ createWorker: () => {
    starts++;
    return new TestWorker(message => message.type === 'init' ? { type: 'ready' } : undefined);
  } });
  const running = evaluator.evaluate(request(1));
  const queued = evaluator.evaluate({ ...request(2), definitionDigest: 'sha256-other' });
  await new Promise(resolve => setTimeout(resolve, 0));
  evaluator.dispose();
  for (const result of await Promise.allSettled([running, queued])) {
    assert.equal(result.status, 'rejected');
    assert.match(String(result.reason), /disposed/);
  }
  assert.equal(starts, 1);
});

test('#13035 a request queued behind its own definition’s killer gets the same error and no new worker', async () => {
  let starts = 0;
  const evaluator = createIfcxEvaluator({ requestTimeoutMs: 10, createWorker: () => {
    starts++;
    return new TestWorker(message => message.type === 'init' ? { type: 'ready' } : undefined);
  } });
  try {
    for (const result of await Promise.allSettled([evaluator.evaluate(request(1)), evaluator.evaluate(request(2))])) {
      assert.equal(result.status, 'rejected');
      assert.match(String(result.reason), /did not answer within 10 ms/);
    }
    assert.equal(starts, 1);
  } finally {
    evaluator.dispose();
  }
});

test('#13035 a worker constructor that throws cools down instead of retrying per occurrence', async () => {
  let starts = 0;
  const evaluator = createIfcxEvaluator({ retryAfterMs: 1000, createWorker: () => {
    starts++;
    if (starts <= 2) throw new Error('module workers unsupported');
    return new TestWorker(message => message.type === 'init'
      ? { type: 'ready' }
      : { type: 'result', id: message.id, result: { status: 'pending', message: 'later' } });
  } });
  let now = 0;
  mock.method(Date, 'now', () => now);
  try {
    for (const width of [1, 2]) {
      await assert.rejects(evaluator.evaluate({ ...request(width), definitionDigest: `sha256-${width}` }), /unsupported/);
    }
    assert.equal(starts, 1);
    now = 1000;
    await assert.rejects(evaluator.evaluate(request(3)), /unsupported/);
    assert.equal(starts, 2);
    // After the next cooldown a working constructor recovers the evaluator.
    now = 2000;
    assert.deepEqual(await evaluator.evaluate(request(4)), { status: 'pending', message: 'later' });
    assert.deepEqual(await evaluator.evaluate(request(5)), { status: 'pending', message: 'later' });
    assert.equal(starts, 3);
  } finally {
    evaluator.dispose();
    mock.restoreAll();
  }
});

test('#13035 a worker crash during a request (WASM trap) recycles the worker and cools down that definition', async () => {
  let starts = 0;
  const evaluator = createIfcxEvaluator({ createWorker: () => {
    starts++;
    const worker: TestWorker = new TestWorker(message => {
      if (message.type === 'init') return { type: 'ready' };
      if (message.input.definitionDigest === a.definitionDigest) {
        queueMicrotask(() => worker.dispatchEvent(new Event('error')));
        return undefined;
      }
      return { type: 'result', id: message.id, result: { status: 'pending', message: 'later' } };
    });
    first ??= worker;
    return worker;
  } });
  let first: TestWorker | undefined;
  const a = request(1);
  try {
    await assert.rejects(evaluator.evaluate(a), /IFCX evaluator worker failed/);
    assert.equal(first?.terminated, true);
    await assert.rejects(evaluator.evaluate(request(2)), /IFCX evaluator worker failed/);
    assert.equal(starts, 1);
    assert.deepEqual(
      await evaluator.evaluate({ ...request(3), definitionDigest: 'sha256-other' }),
      { status: 'pending', message: 'later' },
    );
    assert.equal(starts, 2);
  } finally {
    evaluator.dispose();
  }
});

test('#13035 the worker answers binding failures but rethrows engine faults', () => {
  const input = { definitionJson: '{}', definitionDigest: 'sha256-d', valuesJson: '{}', profile: ['Body'] };
  const throwing = (error: unknown) => () => { throw error; };
  assert.deepEqual(
    answerEvaluation(throwing('Invalid mesh in ifcx-param bake output'), 7, input),
    { message: { type: 'error', id: 7, message: 'Invalid mesh in ifcx-param bake output' }, transfer: [] },
  );
  assert.deepEqual(
    answerEvaluation(throwing(new SyntaxError('Unexpected token')), 7, input).message,
    { type: 'error', id: 7, message: 'Unexpected token' },
  );
  const internal = Object.assign(new Error('too much recursion'), { name: 'InternalError' });
  assert.deepEqual(answerEvaluation(throwing(new TypeError('')), 7, input).message, { type: 'error', id: 7, message: 'TypeError' });
  for (const fault of [
    new WebAssembly.RuntimeError('unreachable'), new RangeError('Maximum call stack size exceeded'), internal, 'out of memory',
  ]) {
    assert.throws(() => answerEvaluation(throwing(fault), 7, input), (thrown: unknown) => thrown === fault);
  }
});

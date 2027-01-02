/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import type { EvaluationFile, Evaluator } from '@ifc-lite/ifcx';
import { createIfcxEvaluator } from './index.js';
import { createParamFiles, meshTransferables } from './evaluator/evaluator-core.js';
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

const FILE: EvaluationFile = { documents: ['{"id":"test"}'], meshes: [] };

function request(width: number, file = FILE): Parameters<Evaluator['evaluate']>[0] {
  const node = { path: 'instance', attributes: new Map(), children: new Map() };
  return {
    file, nodesJson: JSON.stringify({ width }),
    definitionJson: '{"id":"test"}', definitionDigest: 'sha256-definition',
    valuesJson: JSON.stringify({ width }), profile: ['Body', 'Clearance'],
    occurrence: { expressId: 1, node, scene: new Map([[node.path, node]]) },
  };
}

test('#13035 uses a single lazy worker, transferring local mesh buffers and retaining diagnostics', async () => {
  const a = request(1);
  const b = request(2);
  const freed: unknown[] = [];
  const files = createParamFiles((documents, meshes) => ({ free: () => freed.push([documents, meshes]), evaluate: (digest, path, nodes, profile) => {
      assert.deepEqual([digest, path, profile], [a.definitionDigest, 'instance', ['Body', 'Clearance']]);
      const width = JSON.parse(nodes).width;
      if (width === 2) return { status: 'evaluation-error', message: 'Bad input', code: 'range', path: '#/width', at: '#/ops/3' };
      return {
        status: 'ok', sourceHash: 'test-hash', bakeProfileDigest: 'profile-hash', records: { width },
        children: [{ name: 'Body', path: 'body', outputDigest: 'mesh-digest', invisible: false,
          mesh: { positions: new Float64Array([0, 0, 0, width, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) } }],
      };
  } }));
  const worker = new TestWorker(message => {
    if (message.type === 'init') return { type: 'ready' };
    if (message.type === 'release') return void files.release(message.file);
    return files.evaluate(message).message;
  });
  let starts = 0;
  const evaluator = createIfcxEvaluator({ createWorker: () => { starts++; return worker; } });
  try {
    assert.equal(starts, 0);
    const [success, failure] = await Promise.all([evaluator.evaluate(a), evaluator.evaluate(b)]);
    assert.equal(starts, 1);
    assert.deepEqual(worker.requests.map(message => message.type), ['init', 'evaluate', 'evaluate']);
    assert.deepEqual(worker.transferCounts, [0, 2, 0]);
    assert.deepEqual(worker.requests.slice(1).map(message => message.type === 'evaluate' && [message.open, Object.keys(message.input).sort()]),
      [FILE, undefined].map(open => [open, ['definitionDigest', 'nodesJson', 'path', 'profile']]), 'the documents are sent once');
    assert.equal(success.status, 'ok');
    assert.equal(success.sourceHash, 'test-hash');
    assert.equal(success.bakeProfileDigest, 'profile-hash');
    assert.deepEqual(success.records, { width: 1 });
    assert.deepEqual(success.meshes, [{
      name: 'Body', invisible: false, positions: new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]),
    }]);
    assert.deepEqual(failure, { status: 'failed', message: 'Bad input (#/width at #/ops/3)', code: 'range' });
    evaluator.release(FILE);
    evaluator.release(FILE);
    assert.deepEqual(freed, [[FILE.documents, FILE.meshes]]);
    // Another parse of the same documents is another file, and one asked for again is sent again.
    await evaluator.evaluate(request(1, { ...FILE }));
    await evaluator.evaluate(a);
    assert.deepEqual(worker.requests.flatMap(message => message.type === 'evaluate' ? [[message.file, !!message.open]] : []),
      [[1, true], [1, false], [2, true], [1, true]]);
  } finally {
    evaluator.dispose();
  }
  assert.equal(worker.terminated, true);
});

test('#13035 a deadline kills the worker; queued work retries on a fresh one; the killing definition cools down', async () => {
  const hung = new TestWorker(message => message.type === 'init' ? { type: 'ready' } : undefined);
  const answering = () => new TestWorker(message => message.type === 'init'
    ? { type: 'ready' }
    : message.type === 'evaluate' ? { type: 'result', id: message.id, result: { status: 'pending', message: 'later' } } : undefined);
  const hungNext = answering();
  const workers = [hung, hungNext, answering()];
  const evaluator = createIfcxEvaluator({ createWorker: () => workers.shift()!, requestTimeoutMs: 10, retryAfterMs: 1000 });
  let now = 0;
  mock.method(Date, 'now', () => now);
  const other = { ...request(2), definitionDigest: 'sha256-other' };
  try {
    const slow = { status: 'pending', message: 'The evaluation did not finish within 10 ms' };
    const [killed, queued] = await Promise.all([evaluator.evaluate(request(1)), evaluator.evaluate(other)]);
    assert.deepEqual(killed, slow);
    assert.deepEqual(queued, { status: 'pending', message: 'later' });
    const [, resent] = hungNext.requests;
    assert.deepEqual(resent.type === 'evaluate' && resent.open, FILE, 'a new worker gets the documents again');
    assert.equal(hung.terminated, true);
    assert.deepEqual(hung.requests.map(message => message.type), ['init', 'evaluate']);
    assert.equal(workers.length, 1);
    // The definition that hung fails at once while cooling down, without a new worker.
    assert.deepEqual(await evaluator.evaluate(request(3)), slow);
    assert.equal(workers.length, 1);
    now = 1000;
    assert.deepEqual(await evaluator.evaluate(request(3)), { status: 'pending', message: 'later' });
  } finally {
    evaluator.dispose();
    mock.restoreAll();
  }
  await assert.rejects(evaluator.evaluate(request(4)), /disposed/);
});

test('ifcx-param#34 the documents of a file are sent until the worker holds it', async () => {
  let failures = 1;
  let freed = 0;
  const files = createParamFiles(() => {
    if (failures-- > 0) throw new Error('not now');
    return { free: () => { freed++; }, evaluate: (_digest, _path, nodes) => {
      if (JSON.parse(nodes).width === 2) throw new Error('Invalid mesh');
      return { status: 'pending', message: 'later', path: '#' };
    } };
  });
  const worker = new TestWorker(message => message.type === 'init' ? { type: 'ready' }
    : message.type === 'release' ? void files.release(message.file) : files.evaluate(message).message);
  const evaluator = createIfcxEvaluator({ createWorker: () => worker });
  const later = { status: 'pending', message: 'later' };
  try {
    await assert.rejects(evaluator.evaluate(request(1)), /not now/);
    assert.deepEqual(await evaluator.evaluate(request(1)), later);
    await assert.rejects(evaluator.evaluate(request(2)), /Invalid mesh/);
    assert.deepEqual(await evaluator.evaluate(request(3)), later);
    evaluator.release!(FILE);
    assert.equal(freed, 1);
    // A file whose requests all failed can still be held.
    await assert.rejects(evaluator.evaluate(request(2)), /Invalid mesh/);
    evaluator.release!(FILE);
    assert.equal(freed, 2);
    assert.deepEqual(worker.requests.flatMap(message => message.type === 'evaluate' ? [!!message.open] : []),
      [true, true, false, false, true]);
  } finally {
    evaluator.dispose();
  }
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
    for (const result of await Promise.all([evaluator.evaluate(request(1)), evaluator.evaluate(request(2))])) {
      assert.deepEqual(result, { status: 'pending', message: 'The evaluation did not finish within 10 ms' });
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
      : message.type === 'evaluate' ? { type: 'result', id: message.id, result: { status: 'pending', message: 'later' } } : undefined);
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
      if (message.type !== 'evaluate') return { type: 'ready' };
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
  const input = { definitionDigest: 'sha256-d', path: 'p', nodesJson: '{}', profile: ['Body'] };
  const answerEvaluation = (evaluate: () => never, id: number) =>
    createParamFiles(() => ({ evaluate, free: () => undefined })).evaluate({ type: 'evaluate', id, file: 1, open: FILE, input });
  const throwing = (error: unknown) => () => { throw error; };
  assert.deepEqual(
    answerEvaluation(throwing('Invalid mesh in ifcx-param bake output'), 7),
    { message: { type: 'error', id: 7, message: 'Invalid mesh in ifcx-param bake output' }, transfer: [] },
  );
  assert.deepEqual(
    answerEvaluation(throwing(new SyntaxError('Unexpected token')), 7).message,
    { type: 'error', id: 7, message: 'Unexpected token' },
  );
  const internal = Object.assign(new Error('too much recursion'), { name: 'InternalError' });
  assert.deepEqual(answerEvaluation(throwing(new TypeError('')), 7).message, { type: 'error', id: 7, message: 'TypeError' });
  for (const fault of [
    new WebAssembly.RuntimeError('unreachable'), new RangeError('Maximum call stack size exceeded'), internal, 'out of memory',
  ]) {
    assert.throws(() => answerEvaluation(throwing(fault), 7), (thrown: unknown) => thrown === fault);
  }
});

test('ifcx-param#34 the time of a file counts over its occurrences and leaves the rest pending', async () => {
  let now = 0;
  mock.method(Date, 'now', () => now);
  let starts = 0;
  const workers: TestWorker[] = [];
  const evaluator = createIfcxEvaluator({ fileTimeoutMs: 50, requestTimeoutMs: 40, createWorker: () => {
    starts++;
    const worker = new TestWorker(message => {
      if (message.type !== 'evaluate') return { type: 'ready' };
      if (message.input.nodesJson === '{"width":9}') return undefined;
      now += 20;
      return { type: 'result', id: message.id, result: { status: 'failed', message: 'done' } };
    });
    workers.push(worker);
    return worker;
  } });
  const done = { status: 'failed', message: 'done' };
  const stopped = { status: 'pending', message: 'The evaluation of this file stopped after 50 ms' };
  const other = (width: number, file?: EvaluationFile) => ({ ...request(width, file), definitionDigest: `sha256-${width}` });
  try {
    for (const width of [1, 2, 3]) assert.deepEqual(await evaluator.evaluate(other(width)), done);
    assert.deepEqual(await evaluator.evaluate(other(4)), stopped);
    assert.equal(workers[0].requests.length, 4, 'nothing is sent once the time is spent');
    // Another file has its own time. What it has left ends a request before the deadline of one occurrence, and that
    // does not hold the definition back.
    const second = { ...FILE };
    assert.deepEqual(await evaluator.evaluate(other(1, second)), done);
    const hanging = evaluator.evaluate(other(9, second));
    const queued = evaluator.evaluate(other(3, second));
    assert.deepEqual(await Promise.all([hanging, queued]), [stopped, stopped]);
    assert.equal(workers[0].terminated, true);
    assert.deepEqual(await evaluator.evaluate(other(2, second)), stopped);
    assert.equal(starts, 1, 'an exhausted file cannot start a replacement worker');
    assert.deepEqual(await evaluator.evaluate({ ...other(1, { ...FILE }), definitionDigest: 'sha256-9' }), done);
    assert.equal(starts, 2);
  } finally {
    evaluator.dispose();
    mock.restoreAll();
  }
});

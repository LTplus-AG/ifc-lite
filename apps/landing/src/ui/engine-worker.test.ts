/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EngineWorker, type Port } from './engine-worker.ts';
import type { Reply, Request } from './parse-worker.ts';

class FakeWorker implements Port {
  readonly requests: Request[] = [];
  ended = false;
  private readonly heard = { message: [] as ((event: { data: Reply }) => void)[], error: [] as ((event: { message?: string }) => void)[] };

  postMessage(request: Request): void { this.requests.push(request); }
  terminate(): void { this.ended = true; }
  addEventListener(type: 'message' | 'error', listener: (event: { data: Reply } & { message?: string }) => void): void {
    if (type === 'message') this.heard.message.push(listener as (event: { data: Reply }) => void);
    else this.heard.error.push(listener as (event: { message?: string }) => void);
  }
  say(data: Reply): void { this.heard.message.forEach((listener) => listener({ data })); }
  crash(message = ''): void { this.heard.error.forEach((listener) => listener({ message })); }
}

function demo() {
  const made: FakeWorker[] = [];
  const answers: Reply[] = [];
  const engine = new EngineWorker(() => {
    const worker = new FakeWorker();
    made.push(worker);
    return worker;
  });
  const ask = (name: string): void => engine.ask({ url: `/${name}`, name }, (reply) => void answers.push(reply));
  return { made, answers, ask };
}

test('the engine stays for the next file as long as it works', () => {
  const { made, ask } = demo();
  ask('a.ifc');
  made[0].say({ kind: 'done', name: 'a.ifc', bytes: 1, read: 1, mesh: 1, entities: 1, triangles: 1, elements: 1 });
  ask('b.ifc');
  assert.equal(made.length, 1);
  assert.equal(made[0].requests.length, 2);
});

test('a file the engine fails on ends the worker, and the next click starts a new one', () => {
  const { made, answers, ask } = demo();
  ask('broken.ifc');
  made[0].say({ kind: 'failed', reason: 'unreachable' });
  assert.ok(made[0].ended);
  ask('terrace.ifc');
  assert.equal(made.length, 2);
  assert.equal(made[1].requests.length, 1);
  assert.deepEqual(answers.map(({ kind }) => kind), ['failed']);
});

test('a worker that does not load is answered in words and replaced', () => {
  const { made, answers, ask } = demo();
  ask('terrace.ifc');
  made[0].crash();
  const [answer] = answers;
  assert.ok(answer.kind === 'failed' && answer.reason.startsWith('the engine did not start'));
  ask('terrace.ifc');
  assert.equal(made.length, 2);
  // What the old one still says is not about the new request.
  made[0].say({ kind: 'step', step: 'read' });
  assert.equal(answers.length, 1);
});

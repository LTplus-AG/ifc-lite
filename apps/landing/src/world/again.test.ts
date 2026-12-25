/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { again, fetchFile, LostFile, STALL, WAITS } from './again.js';

const quick = [1, 3];
const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; mock.timers.reset(); });

/** Answers requests from a list, a status or a broken connection each, and keeps what was asked. */
function serve(...answers: (number | 'broken' | 'half')[]): RequestInit[] {
  const asked: RequestInit[] = [];
  globalThis.fetch = async (_url, init = {}) => {
    asked.push(init);
    const answer = answers.shift();
    if (answer === undefined || answer === 'broken') throw new TypeError('Failed to fetch');
    if (answer !== 'half') return new Response('stone', { status: answer });
    return new Response(new ReadableStream({ start(stream) { stream.enqueue(new Uint8Array(3)); stream.error(new TypeError('network error')); } }));
  };
  return asked;
}

test('a file that fails twice arrives with the third try', async () => {
  const asked = serve(503, 'broken', 200);
  assert.equal(await (await fetchFile('a.avif', { waits: quick })).text(), 'stone');
  assert.deepEqual(asked.map(({ cache }) => cache), ['default', 'reload', 'reload'], 'later tries go past the cache');
});

test('a connection that breaks off half way counts as a failure', async () => {
  const asked = serve('half', 200);
  assert.equal(await (await fetchFile('a.avif', { waits: quick })).text(), 'stone');
  assert.equal(asked.length, 2);
});

/** Lets everything that waits for no clock go on. */
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => { setImmediate(resolve); }); };

/** Answers that come when the test says so: `open` starts one, `send` brings a byte of it, `end` its last. */
function slow() {
  const asked: { init: RequestInit; open(status?: number): void; send(): void; end(): void }[] = [];
  globalThis.fetch = (_url, init = {}) => new Promise((resolve, reject) => {
    let stream: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: (controller) => { stream = controller; } });
    init.signal?.addEventListener('abort', () => { reject(init.signal?.reason); stream.error(init.signal?.reason); });
    asked.push({ init, open: (status = 200) => resolve(new Response(body, { status })), send: () => stream.enqueue(new Uint8Array(1)), end: () => stream.close() });
  });
  return asked;
}

test('a file that never answers, or falls silent half way, is asked for again', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const asked = slow();
  const file = fetchFile('a.avif', { waits: [1, 1] });
  await settle();
  mock.timers.tick(STALL - 1);
  await settle();
  assert.equal(asked.length, 1);
  mock.timers.tick(1);
  await settle();
  mock.timers.tick(1);
  await settle();
  assert.equal(asked.length, 2, 'no answer at all');
  asked[1].open();
  asked[1].send();
  await settle();
  mock.timers.tick(STALL);
  await settle();
  mock.timers.tick(1);
  await settle();
  assert.equal(asked.length, 3, 'silent half way');
  asked[2].open();
  asked[2].send();
  asked[2].end();
  assert.equal((await file).size, 1, 'nothing of the broken try is in the file');
});

test('a slow file is not given up as long as something of it comes', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const asked = slow();
  const file = fetchFile('a.avif', { waits: [1, 1] });
  await settle();
  asked[0].open();
  for (let i = 0; i < 6; i += 1) {
    asked[0].send();
    await settle();
    mock.timers.tick(STALL - 1);
    await settle();
  }
  asked[0].end();
  assert.equal((await file).size, 6);
  assert.equal(asked.length, 1);
});

test('a file that only waits its turn on a slow line is not given up, but once nothing comes at all it is', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const asked = slow();
  const [first, second] = [fetchFile('a.avif', { waits: [1, 1] }), fetchFile('b.avif', { waits: [1, 1] })];
  await settle();
  asked[0].open();
  for (let i = 0; i < 6; i += 1) {
    asked[0].send();
    await settle();
    mock.timers.tick(STALL - 1);
    await settle();
  }
  asked[0].end();
  assert.equal((await first).size, 6);
  assert.equal(asked.length, 2, 'the second one was asked for again although the line was busy');
  mock.timers.tick(1);
  await settle();
  mock.timers.tick(1);
  await settle();
  assert.equal(asked.length, 3, 'now the line is silent');
  asked[2].open();
  asked[2].send();
  asked[2].end();
  assert.equal((await second).size, 1);
});

test('the first answer for one file is news for the others too', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const asked = slow();
  const files = [fetchFile('a.avif', { waits: [1] }), fetchFile('b.avif', { waits: [1] })];
  await settle();
  mock.timers.tick(STALL - 1);
  asked[0].open();
  await settle();
  mock.timers.tick(STALL - 2);
  await settle();
  mock.timers.tick(1);
  await settle();
  assert.equal(asked.length, 2, 'the second one was asked for again');
  asked[1].open();
  for (const { end } of asked) end();
  await Promise.all(files);
});

test('a file that is there, is missing or is no longer wanted leaves no clock behind', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const asked = slow();
  const stop = new AbortController();
  const [there, missing, left, last] = [fetchFile('a.avif'), fetchFile('b.avif'), fetchFile('c.avif', { signal: stop.signal }), fetchFile('d.avif')];
  await settle();
  asked[0].open();
  asked[0].end();
  asked[1].open(404);
  stop.abort();
  await there;
  await assert.rejects(missing, LostFile);
  await assert.rejects(left, { name: 'AbortError' });
  asked[3].open();
  await settle();
  const clocks = mock.method(globalThis, 'setTimeout');
  asked[3].send();
  await settle();
  assert.equal(clocks.mock.callCount(), 1, 'only the file still on its way gets a new one');
  clocks.mock.restore();
  asked[3].end();
  await last;
});

test('after three tries the file is given up, and what needed it is not tried again', async () => {
  const asked = serve(503, 'broken', 502, 200);
  const level = again(() => fetchFile('a.avif', { waits: quick }), { waits: quick });
  await assert.rejects(level, (error) => error instanceof LostFile && /a\.avif/.test(error.message) && /502/.test(String(error.cause)));
  assert.equal(asked.length, 3);
});

test('a file that is not there is asked for once', async () => {
  const asked = serve(404, 200);
  await assert.rejects(again(() => fetchFile('a.avif', { waits: quick }), { waits: quick }), LostFile);
  assert.equal(asked.length, 1);
});

test('nothing is asked again once the level is no longer wanted', async () => {
  const asked = serve('broken', 200);
  const stop = new AbortController();
  const waiting = fetchFile('a.avif', { waits: [5000], signal: stop.signal });
  setTimeout(() => stop.abort(), 5);
  await assert.rejects(waiting, { name: 'AbortError' });
  assert.equal(asked.length, 1);
});

test('each wait is longer than the one before, and all together they stay short', () => {
  assert.equal(WAITS.length, 2);
  assert.ok(WAITS[1] > WAITS[0]);
  assert.ok(WAITS[0] + WAITS[1] < 3000);
});

test('failures on the way are told, the last one is thrown', async () => {
  const told: unknown[] = [];
  await assert.rejects(again(async (attempt) => { throw new Error(`try ${attempt}`); }, { waits: quick, onFailure: (error) => told.push(String(error)) }), /try 2/);
  assert.deepEqual(told, ['Error: try 0', 'Error: try 1']);
});

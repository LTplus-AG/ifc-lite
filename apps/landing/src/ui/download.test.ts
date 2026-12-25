/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { download } from './download.ts';

const answer = (status: number): Response => {
  const pieces = [[1, 2], [3], [4, 5, 6]].map((piece) => new Uint8Array(piece));
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(into) {
      const piece = pieces.shift();
      if (piece) into.enqueue(piece);
      else into.close();
    },
  });
  return new Response(body, { status, headers: { 'content-type': 'application/wasm' } });
};

afterEach(() => mock.restoreAll());

test('every piece of a download is a sign of life, and nothing of it is lost', async () => {
  mock.method(globalThis, 'fetch', async () => answer(200));
  let signs = 0;
  const response = await download('/engine.wasm', () => void (signs += 1));
  assert.equal(response.headers.get('content-type'), 'application/wasm');
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [1, 2, 3, 4, 5, 6]);
  assert.equal(signs, 3);
});

test('a file that is not there is an error with its name', async () => {
  mock.method(globalThis, 'fetch', async () => answer(404));
  await assert.rejects(download('/engine.wasm', () => {}), /\/engine\.wasm: 404/);
});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import { streamWhileOpen, whileOpen } from './ending.js';

const closed = new Error('closed');

it('whoever waits gets the reason of the end, also if the work never answers or fails for another reason', async () => {
  const ending = new AbortController();
  const never = whileOpen(ending.signal, () => new Promise<number>(() => {}));
  const fails = whileOpen(ending.signal, () => new Promise<number>((_, reject) => { ending.signal.addEventListener('abort', () => reject(new Error('inner'))); }));
  ending.abort(closed);
  await expect(never).rejects.toBe(closed);
  await expect(fails).rejects.toBe(closed);
  await expect(whileOpen(ending.signal, async () => 1)).rejects.toBe(closed);
});

it('an error of the work itself comes through unchanged', async () => {
  const error = new Error('inner');
  await expect(whileOpen(new AbortController().signal, () => Promise.reject(error))).rejects.toBe(error);
});

it('a stream ends with the reason while it waits for the next part, and lets go of its source', async () => {
  const ending = new AbortController();
  let released = false;
  async function* source() {
    try {
      yield 1;
      await new Promise((resolve) => { setTimeout(resolve, 5); });
      yield 2;
    } finally {
      released = true;
    }
  }
  const seen: number[] = [];
  const reading = (async () => { for await (const part of streamWhileOpen(ending.signal, source)) { seen.push(part); setTimeout(() => ending.abort(closed), 0); } })();
  await expect(reading).rejects.toBe(closed);
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  expect([seen, released]).toEqual([[1], true]);
});

it('a caller that stops early lets go of the source too', async () => {
  let released = false;
  async function* source() { try { yield 1; yield 2; } finally { released = true; } }
  for await (const part of streamWhileOpen(new AbortController().signal, source)) if (part === 1) break;
  expect(released).toBe(true);
});

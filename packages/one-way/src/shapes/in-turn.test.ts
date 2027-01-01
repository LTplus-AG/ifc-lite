/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { inTurn } from './in-turn.js';

let working = 0;
/** Like the engine: refuses to start while another one is still at work. */
async function* engine(name: string, count: number, failAt = Infinity): AsyncGenerator<string> {
  if (working > 0) throw new Error('two at the same time');
  working++;
  try {
    for (let i = 0; i < count; i++) {
      await new Promise((resolve) => { setTimeout(resolve, 0); });
      if (i === failAt) throw new Error(`${name} failed`);
      yield `${name}${i}`;
    }
  } finally {
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    working--;
  }
}

async function all(stream: AsyncIterable<string>): Promise<string[]> {
  const got: string[] = [];
  for await (const item of stream) got.push(item);
  return got;
}

describe('inTurn', () => {
  it('runs one after the other, each one complete and in order', async () => {
    const got = await Promise.all(['a', 'b', 'c'].map((name) => all(inTurn(() => engine(name, 3)))));
    expect(got).toEqual([['a0', 'a1', 'a2'], ['b0', 'b1', 'b2'], ['c0', 'c1', 'c2']]);
  });

  it('a stream asked for inside the loop of another one: nobody waits for ever, nothing is lost', async () => {
    const got: string[] = [];
    for await (const outer of inTurn(() => engine('a', 3))) got.push(outer, ...await all(inTurn(() => engine('b', 2))));
    expect(got).toEqual(['a0', 'b0', 'b1', 'a1', 'b0', 'b1', 'a2', 'b0', 'b1']);
  });

  it('a failure reaches its own reader after what came before, and nobody else', async () => {
    const got: string[] = [];
    const first = (async () => { for await (const item of inTurn(() => engine('a', 3, 2))) got.push(item); })();
    const second = all(inTurn(() => engine('b', 1)));
    await expect(first).rejects.toThrow('a failed');
    expect(got).toEqual(['a0', 'a1']);
    expect(await second).toEqual(['b0']);
  });

  it('stopping early passes the turn on once the engine has let go', async () => {
    for await (const item of inTurn(() => engine('a', 3))) { expect(item).toBe('a0'); break; }
    expect(await all(inTurn(() => engine('b', 1)))).toEqual(['b0']);
    expect(working).toBe(0);
  });
});

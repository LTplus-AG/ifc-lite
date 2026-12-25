/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What is given up, and what is told about it: a shader that does not get ready in time, and a page that is closed. */
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { STOPS } from './journey.js';
import { testPage } from './test-page.js';
import { asked, driver, Engine, PAINTS, pass, slow } from './test/slow.js';

test('a level that waits for a shader of its own while it loads is given up after a minute, not after three', async () => {
  const { id } = STOPS[1];
  PAINTS.add(id);
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer, (name) => name === `paint of ${id}`);
  const lost: { stop: number; at: number }[] = [];
  const begun = driver.now;
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high', onLost: (stop) => lost.push({ stop, at: driver.now - begun }) });
  await pass(frame, 240_000, undefined, 100);
  assert.deepEqual(lost.map(({ stop }) => stop), [1]);
  assert.ok(lost[0].at > 59_000 && lost[0].at < 75_000, `it was given up after ${lost[0].at} milliseconds`);
  assert.deepEqual([asked.filter((name) => name === id).length, card.handed.filter((name) => name === `paint of ${id}`).length], [1, 1], 'it was tried again');
  engine.dispose();
  await pass(frame, 500);
});

test('a page that is closed while its shaders are built tells nobody that something failed', async () => {
  // Whatever is in the line at that moment: what every picture needs, a level, what moves on it, or its lines.
  for (const mode of ['render', 'mesh'] as const) {
    for (let after = 240; after < 12_000; after += 120) {
      driver.takes = 500;
      const { canvas, renderer, frame } = testPage();
      slow(renderer);
      const told: string[] = [];
      const warned = mock.method(console, 'warn', (...said: unknown[]) => told.push(said.join(' ')));
      const engine = new Engine(canvas, renderer, { start: 1, quality: 'high', onFail: (reason) => told.push(reason), onLost: (stop) => told.push(`lost ${stop}`) });
      engine.setMode(mode);
      await pass(frame, after);
      engine.dispose();
      await pass(frame, 1000);
      assert.deepEqual(told, [], `closed after ${after} milliseconds, ${mode}`);
      warned.mock.restore();
    }
  }
});

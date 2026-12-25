/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STOPS } from './journey.js';
import { ScrollMap } from './scroll-map.js';
import { testPage } from './test-page.js';
import { asked, Engine, FILES, pass, slow } from './test/slow.js';

test('who rests a little before a stop and then goes on does not have the next level loaded twice', async () => {
  const { canvas, renderer, frame } = testPage();
  slow(renderer);
  Object.assign(globalThis, {
    scrollY: 0, history: { scrollRestoration: 'auto' }, scrollTo: ({ top }: { top: number }) => { Object.assign(globalThis, { scrollY: top }); },
  });
  const track = Object.assign(new EventTarget(), { style: {}, getBoundingClientRect: () => ({ top: -scrollY }) });
  const next = STOPS[2].id;
  // Still loading when the visitor goes on.
  FILES.set(next, 5000);
  const engine = new Engine(canvas, renderer, { start: 0, quality: 'high', track: track as unknown as HTMLElement });
  const map = new ScrollMap(innerHeight);
  const go = async (from: number, to: number): Promise<void> => {
    for (let step = 1; step <= 10; step += 1) {
      dispatchEvent(new Event('wheel'));
      scrollTo({ top: map.toY(from + ((to - from) * step) / 10) });
      dispatchEvent(new Event('scroll'));
      await pass(frame, 40);
    }
  };
  await pass(frame, 6000);
  assert.equal(asked.filter((id) => id === next).length, 0, 'it was there before it was needed, so this shows nothing');
  await go(0, 0.95);
  await pass(frame, 3000);
  assert.ok(engine.state.p > 0.99, `the picture did not settle on the stop: ${engine.state.p}`);
  await go(0.95, 1.6);
  await pass(frame, 6000);
  assert.equal(asked.filter((id) => id === next).length, 1);
  engine.dispose();
});

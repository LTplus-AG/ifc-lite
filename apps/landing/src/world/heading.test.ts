/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STOPS } from './journey.js';
import { ScrollMap } from './scroll-map.js';
import { testPage } from './test-page.js';
import { asked, Engine, FILES, pass, slow } from './test/slow.js';

/** A page that scrolls, on a screen with so many pixels to one of the page: browsers round the offset to those. */
function scrolls(pixels = Infinity): HTMLElement {
  const round = (top: number): number => (pixels === Infinity ? top : Math.round(top * pixels) / pixels);
  Object.assign(globalThis, {
    scrollY: 0, history: { scrollRestoration: 'auto' }, scrollTo: ({ top }: { top: number }) => { Object.assign(globalThis, { scrollY: round(top) }); },
  });
  return Object.assign(new EventTarget(), { style: {}, getBoundingClientRect: () => ({ top: -scrollY }) }) as unknown as HTMLElement;
}

test('who rests a little before a stop and then goes on does not have the next level loaded twice', async () => {
  const { canvas, renderer, frame } = testPage();
  slow(renderer);
  const track = scrolls();
  const next = STOPS[2].id;
  // Still loading when the visitor goes on.
  FILES.set(next, 5000);
  const engine = new Engine(canvas, renderer, { start: 0, quality: 'high', track });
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

test('after a flight the next level is loaded once and without a break, also where the offset is rounded to a little before the stop', async () => {
  let before = 0;
  for (const pixels of [1, 1.1, 1.25, 1.5]) for (const height of [700, 801, 937]) for (const goal of [1, 2, 5]) {
    const { canvas, renderer, frame } = testPage();
    Object.assign(globalThis, { innerHeight: height });
    slow(renderer);
    const engine = new Engine(canvas, renderer, { start: goal - 1, quality: 'high', track: scrolls(pixels) });
    const map = new ScrollMap(innerHeight);
    await pass(frame, 6000);
    asked.length = 0;
    const next = STOPS[goal + 1].id;
    FILES.set(next, 2500);
    void engine.flyTo(goal, { seconds: 1.5 });
    await pass(frame, 5000);
    if (map.toP(scrollY) < goal) before += 1;
    assert.equal(asked.filter((id) => id === next).length, 1, `${pixels} pixels to one, a screen ${height} high, stop ${goal}`);
    engine.dispose();
    await pass(frame, 500);
  }
  assert.ok(before > 3, `only ${before} flights ended before their stop, so this shows little`);
});

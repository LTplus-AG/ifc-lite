/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { testPage } from './test-page.js';
import { drew, driver, Engine, pass, slow } from './test-slow.js';

test('the page is told which way of drawing is chosen and which one is there to see', async () => {
  driver.takes = 500;
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high' });
  for (let i = 0; i < 500 && !card.drawn.has('city'); i += 1) await pass(frame, 20);
  card.drawn.clear();
  engine.setMode('drawing');
  let waited = 0;
  await pass(frame, 6000, () => {
    if (drew(card.drawn, 'out vec4 surface;')) return;
    waited += 1;
    if (waited > 1) assert.deepEqual([engine.state.mode, engine.state.shown, engine.state.ink], ['drawing', 'render', 'light']);
  });
  assert.ok(waited > 5, 'it was there at once, so this shows nothing');
  assert.deepEqual([engine.state.mode, engine.state.shown, engine.state.ink], ['drawing', 'drawing', 'dark']);
  engine.dispose();
});

test('a way of drawing whose shaders fail is taken back, every time it is chosen', async () => {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer, (name) => name.includes('out vec4 surface;'));
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high' });
  await pass(frame, 4000);
  engine.setMode('drawing');
  await pass(frame, 1000);
  assert.equal(engine.state.mode, 'drawing', 'the click was not heard');
  await pass(frame, 75_000);
  assert.deepEqual([engine.state.mode, engine.state.shown], ['render', 'render']);
  engine.setMode('mesh');
  await pass(frame, 100);
  assert.deepEqual([engine.state.mode, engine.state.shown], ['render', 'render']);
  assert.deepEqual(card.early, []);
  engine.dispose();
});

test('another way of drawing waits for its shaders, also when it is chosen before the first picture or the card is lost', async () => {
  for (const mode of ['drawing', 'mesh'] as const) for (const reducedMotion of [false, true]) {
    const { canvas, renderer, frame } = testPage();
    const card = slow(renderer);
    const engine = new Engine(canvas, renderer, { start: 1, quality: 'high', reducedMotion });
    const there = (): unknown[] => [engine.state.mode, engine.state.shown, drew(card.drawn, 'out vec4 surface;'), card.drawn.has('city'), card.early];
    engine.setMode(mode);
    await pass(frame, 100);
    assert.deepEqual([engine.state.mode, engine.state.shown], [mode, 'render']);
    await pass(frame, 9000);
    assert.deepEqual(there(), [mode, mode, true, true, []], `from the start, reduced motion: ${reducedMotion}`);
    // In the middle of a change, so there is a picture whose brightness has not been read yet.
    for (const other of ['render', mode] as const) {
      engine.setMode(other);
      await pass(frame, 100);
    }
    canvas.dispatchEvent(new Event('webglcontextlost'));
    card.forget();
    card.drawn.clear();
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    await pass(frame, 9000);
    assert.deepEqual(there(), [mode, mode, true, true, []], `after the card was lost, reduced motion: ${reducedMotion}`);
    engine.dispose();
    await pass(frame, 500);
  }
});

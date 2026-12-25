/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STOPS } from './journey.js';
import { testPage } from './test-page.js';
import { drew, driver, Engine, FILES, pass, slow } from './test/slow.js';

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

test('a chosen way of drawing is kept when the visitor leaves the level before it is ready for it', async () => {
  for (const mode of ['drawing', 'mesh'] as const) {
    driver.takes = 400;
    const { canvas, renderer, frame } = testPage();
    slow(renderer);
    // There is nothing to see at the goal for a while, so the picture is still that of the level left behind.
    globalThis.fetch = () => new Promise(() => undefined);
    const goal = 6;
    FILES.set(STOPS[goal].id, 3000);
    const engine = new Engine(canvas, renderer, { start: 1, quality: 'high' });
    await pass(frame, 12_000);
    engine.setMode(mode);
    await pass(frame, 60);
    engine.setPosition(goal);
    const told = new Set<string>();
    await pass(frame, 9000, () => { told.add(engine.state.mode); });
    assert.deepEqual([...told], [mode]);
    assert.deepEqual([engine.state.stop, engine.state.shown], [goal, mode]);
    engine.dispose();
    await pass(frame, 500);
  }
});

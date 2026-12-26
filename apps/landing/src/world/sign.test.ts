/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The title block says what is still coming, with the whole engine behind it. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Coming } from '../ui/coming.js';
import { STOPS } from './journey.js';
import { testPage } from './test-page.js';
import { drew, driver, Engine, FILES, GONE, pass, slow } from './test/slow.js';

/** A page whose lines are never ready for a level of another shape: stop 2 is one, the others are not. */
const never = (name: string, attributes: readonly string[]): boolean => name === 'MeshBasicMaterial' && !attributes.includes('uv');
function start(at: number, fails = never) {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer, fails);
  const seen: { mode: string | null; at: number; flies: boolean }[] = [];
  const coming = new Coming((mode) => seen.push({ mode, at: driver.now, flies: Reflect.get(engine, 'flight') !== null }), () => { said += 1; });
  let said = 0;
  const engine = new Engine(canvas, renderer, { start: at, quality: 'high', onFrame: (state) => coming.frame(state) });
  return { canvas, engine, coming, card, frame, seen, said: () => said, close: () => { coming.end(); engine.dispose(); } };
}

test('a level whose lines are not ready is still coming, whether its still is late or cannot be had', async () => {
  const { id } = STOPS[2];
  for (const still of ['late', 'lost']) {
    globalThis.fetch = async (url) => {
      if (String(url).includes(`/${id}/`) && still === 'late') await new Promise((resolve) => { setTimeout(resolve, 20_000); });
      return new Response('a still', { status: still === 'late' ? 200 : 404 });
    };
    FILES.set(id, 15_000);
    const { engine, card, frame, seen, close } = start(1);
    await pass(frame, 6000);
    engine.setMode('mesh');
    await pass(frame, 5000);
    card.drawn.clear();
    seen.length = 0;
    engine.setPosition(2);
    await pass(frame, 30_000);
    assert.equal(card.drawn.has(id), false, 'the level is on screen, so this tells nothing');
    assert.deepEqual(seen.map(({ mode }) => mode), ['mesh'], `its still is ${still}`);
    close();
    await pass(frame, 60_000, undefined, 100);
  }
});

test('nothing is said in flight, however long the visitor waited before it began', async () => {
  for (const waited of [900, 980, 2000]) {
    FILES.set(STOPS[1].id, 30_000);
    const { engine, frame, seen, close } = start(1);
    let first = 0;
    for (let i = 0; i < 500 && !first; i += 1, await pass(frame, 20)) if (engine.state.scaleDenominator !== 1 && Reflect.get(engine, 'opened')) first = driver.now;
    await pass(frame, waited);
    // Its first pictures take long: whatever was due by then is due now.
    void engine.flyTo(2);
    await pass(() => undefined, 200);
    await pass(frame, 1000);
    assert.deepEqual(seen.filter(({ mode, flies }) => mode && flies), [], `after ${waited} milliseconds`);
    assert.equal(seen.at(-1)?.mode ?? null, null, 'it stays on the way');
    close();
    await pass(frame, 5000);
  }
});

test('under the index nothing is said, and it is still said once the picture is back', async () => {
  FILES.set(STOPS[1].id, 30_000);
  const { engine, coming, frame, seen, said, close } = start(1);
  for (let i = 0; i < 500 && !Reflect.get(engine, 'opened'); i += 1) await pass(frame, 20);
  await pass(frame, 500);
  // As the page does it. A picture that was already asked for may still come.
  engine.setCovered(true);
  coming.end();
  await pass(frame, 5000);
  assert.deepEqual([seen, said()], [[], 0]);
  engine.setCovered(false);
  await pass(frame, 1200);
  assert.deepEqual([seen.map(({ mode }) => mode), said()], [['render'], 1]);
  close();
  await pass(frame, 5000);
});

test('a flight that begins in the last moment of the second is asked about, though no picture has told of it', async () => {
  const { engine, coming, frame, seen, said, close } = start(2);
  await pass(frame, 6000);
  // The lines never come, so the engine sleeps until somebody does something.
  engine.setMode('mesh');
  const due = (): boolean => Reflect.get(coming, 'look') !== undefined;
  for (let i = 0; i < 200 && !due(); i += 1) await pass(() => { if (!due()) frame(); }, 20);
  assert.ok(due(), 'nothing was about to be said');
  assert.equal(Reflect.get(engine, 'queued'), 0, 'the engine is awake, so this tells nothing');
  void engine.flyTo(3);
  await pass(frame, 500);
  assert.deepEqual([seen, said()], [[], 0]);
  close();
  await pass(frame, 60_000, undefined, 100);
});

test('a card that is lost and comes back under the index uses up nothing of what is to be said after it', async () => {
  FILES.set(STOPS[1].id, 30_000);
  const { canvas, engine, coming, card, frame, seen, said, close } = start(1);
  for (let i = 0; i < 500 && !Reflect.get(engine, 'opened'); i += 1) await pass(frame, 20);
  engine.setCovered(true);
  coming.end();
  await pass(frame, 300);
  canvas.dispatchEvent(new Event('webglcontextlost'));
  card.forget();
  await pass(frame, 1500);
  canvas.dispatchEvent(new Event('webglcontextrestored'));
  await pass(frame, 2000);
  assert.deepEqual([seen, said()], [[], 0]);
  coming.end();
  engine.setCovered(false);
  await pass(frame, 1500);
  assert.deepEqual([seen.map(({ mode }) => mode), said()], [['render'], 1]);
  close();
  await pass(frame, 5000);
});

test('the page that comes back from under the index with its card lost is told that the canvas is empty', async () => {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  const told: string[] = [];
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high', onFrame: ({ shown }) => told.push(shown) });
  await pass(frame, 2000);
  engine.setMode('drawing');
  await pass(frame, 5000);
  assert.equal(told.at(-1), 'drawing');
  engine.setCovered(true);
  told.length = 0;
  canvas.dispatchEvent(new Event('webglcontextlost'));
  card.forget();
  await pass(frame, 100);
  assert.deepEqual(told, []);
  engine.setCovered(false);
  assert.deepEqual(told, ['render']);
  assert.equal(engine.state.last, null, 'what was drawn before it was lost');
  engine.dispose();
  await pass(frame, 500);
});

test('a choice that is taken back in the last moment of the second is not announced', async () => {
  const { engine, coming, frame, seen, said, close } = start(2);
  await pass(frame, 6000);
  engine.setMode('mesh');
  const due = (): boolean => Reflect.get(coming, 'look') !== undefined;
  for (let i = 0; i < 200 && !due(); i += 1) await pass(() => { if (!due()) frame(); }, 20);
  assert.ok(due(), 'nothing was about to be said');
  engine.setMode('render');
  await pass(frame, 1500);
  assert.deepEqual([seen, said()], [[], 0]);
  close();
  await pass(frame, 60_000, undefined, 100);
});

test('of a level whose files are lost together with the card nothing is said while there is no card', async () => {
  const { canvas, engine, card, frame, seen, said, close } = start(1);
  await pass(frame, 5000);
  FILES.set(STOPS[6].id, 300);
  GONE.add(STOPS[6].id);
  engine.setPosition(6);
  await pass(frame, 280);
  // The level is given up between the last picture and the loss, and no picture tells of it.
  await pass(() => undefined, 60);
  assert.equal(Reflect.get(engine, 'parts').streamer.isLost(6), true, 'its files are not lost yet, so this tells nothing');
  canvas.dispatchEvent(new Event('webglcontextlost'));
  card.forget();
  await pass(frame, 2000);
  assert.deepEqual([seen, said()], [[], 0]);
  close();
  await pass(frame, 5000);
});

test('a photograph of the stop before that covers the level is waited for too, but not when it is all there will ever be', async () => {
  const { id } = STOPS[1];
  for (const lost of [false, true]) {
    driver.fades = true;
    const { engine, frame, seen, close } = start(3, () => false);
    await pass(frame, 5000);
    engine.setMode('mesh');
    await pass(frame, 5000);
    // The building stands there as meshes, and around it still lies the photograph of the city.
    if (lost) GONE.add(id);
    FILES.set(id, 8000);
    engine.setPosition(1.6);
    await pass(frame, 6000);
    seen.length = 0;
    assert.deepEqual([engine.state.ready, engine.state.mode, engine.state.shown, engine.state.coming], [true, 'mesh', 'render', true]);
    await pass(frame, 15_000);
    assert.deepEqual([engine.state.shown, engine.state.coming, seen.map(({ mode }) => mode)], [lost ? 'render' : 'mesh', false, [null]], lost ? 'lost' : 'late');
    close();
    await pass(frame, 60_000, undefined, 100);
    GONE.clear();
  }
});

test('two levels that can never be shown in one picture are not said to be loading', async () => {
  driver.fades = true;
  const { engine, card, frame, close } = start(3, (name) => name.includes('parentDepth'));
  await pass(frame, 5000);
  engine.setMode('mesh');
  await pass(frame, 5000);
  engine.setPosition(1.6);
  await pass(frame, 90_000, undefined, 50);
  assert.ok(!drew(card.drawn, 'parentDepth'));
  assert.deepEqual([engine.state.mode, engine.state.shown, engine.state.coming], ['mesh', 'render', false]);
  close();
  await pass(frame, 60_000, undefined, 100);
});

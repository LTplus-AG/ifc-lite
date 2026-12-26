/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The title block says what is still coming, with the whole engine behind it. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Coming } from '../ui/coming.js';
import { STOPS } from './journey.js';
import type { Parts } from './parts.js';
import { testPage } from './test-page.js';
import { APART, drew, driver, Engine, FILES, GONE, pass, slow } from './test/slow.js';

/** A page whose lines are never ready for a level of another shape: stop 2 is one, the others are not. */
const never = (name: string, attributes: readonly string[]): boolean => name === 'MeshBasicMaterial' && !attributes.includes('uv');
function start(at: number, fails: Parameters<typeof slow>[1] = never, reducedMotion = false, track?: HTMLElement) {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer, fails);
  const seen: { mode: string | null; at: number; flies: boolean }[] = [];
  const coming = new Coming((mode) => seen.push({ mode, at: driver.now, flies: Reflect.get(engine, 'flight') !== null }), () => { said += 1; });
  let said = 0;
  /** What the page heard, each time: how the picture looks and the colour of the letters. */
  const told: string[] = [];
  const engine = new Engine(canvas, renderer, { start: at, track, quality: 'high', reducedMotion, onFrame: (state) => { told.push(`${state.shown} ${state.ink}`); coming.frame(state); } });
  return { canvas, engine, coming, card, frame, seen, said: () => said, told, close: () => { coming.end(); engine.dispose(); } };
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
  // The lines never come, and the next frame would say so.
  engine.setMode('mesh');
  const due = (): boolean => Reflect.get(coming, 'look') !== undefined;
  for (let i = 0; i < 200 && !due(); i += 1) await pass(() => { if (!due()) frame(); }, 20);
  assert.ok(due(), 'nothing was about to be said');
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
  const { engine, card, frame, seen, close } = start(3, (name) => name.includes('parentDepth'));
  await pass(frame, 5000);
  engine.setMode('mesh');
  await pass(frame, 5000);
  engine.setPosition(1.6);
  await pass(frame, 90_000, undefined, 50);
  assert.ok(!drew(card.drawn, 'parentDepth'));
  assert.deepEqual([engine.state.mode, engine.state.shown, engine.state.coming, seen.at(-1)?.mode ?? null], ['mesh', 'render', false, null]);
  close();
  await pass(frame, 60_000, undefined, 100);
});

test('a level that is loaded and left out until two can be shown in one picture is waited for', async () => {
  for (const mode of ['drawing', 'mesh'] as const) {
    driver.fades = true;
    const { engine, frame, seen, close } = start(3, (name) => name.includes('parentDepth') && 40_000);
    await pass(frame, 5000);
    engine.setMode(mode);
    await pass(frame, 10_000);
    seen.length = 0;
    // The building stands there as chosen, and over it lies the photograph of the city, which is loaded too.
    engine.setPosition(1.6);
    const from = driver.now;
    await pass(frame, 5000);
    assert.equal(Reflect.get(engine, 'parts').streamer.isReal(1), true, 'the city is not loaded, so this tells nothing');
    assert.deepEqual([engine.state.shown, engine.state.coming, seen.map((one) => one.mode)], ['render', true, [mode]]);
    assert.ok(seen[0].at >= from + 1000 && seen[0].at < from + 2000, `it came after ${seen[0].at - from} milliseconds`);
    await pass(frame, 30_000);
    assert.deepEqual([engine.state.shown, engine.state.coming, seen.map((one) => one.mode)], [mode, false, [mode, null]]);
    close();
    await pass(frame, 60_000, undefined, 100);
  }
});

test('a flight, a jump and another choice change the sign at once, and not with the next picture', async () => {
  for (const [does, reducedMotion, then] of [
    [(engine: InstanceType<typeof Engine>) => void engine.flyTo(3), false, null],
    [(engine: InstanceType<typeof Engine>) => void engine.flyTo(3), true, null],
    [(engine: InstanceType<typeof Engine>) => engine.setPosition(3), false, null],
    [(engine: InstanceType<typeof Engine>) => engine.setMode('drawing'), false, 'drawing'],
  ] as const) {
    const { engine, frame, seen, close } = start(2, (name, attributes) => never(name, attributes) || (name.includes('out vec4 surface;') && 60_000), reducedMotion);
    await pass(frame, 6000);
    engine.setMode('mesh');
    // Every picture takes long, so the engine leaves out frames.
    await pass(frame, 3000, undefined, 200);
    assert.deepEqual(seen.map(({ mode }) => mode), ['mesh'], 'the sign is not there, so this tells nothing');
    does(engine);
    assert.equal(seen.at(-1)?.mode, then);
    close();
    await pass(frame, 60_000, undefined, 100);
  }
});

test('a click back to what is on the screen takes the sign away at once', async () => {
  const { engine, frame, seen, close } = start(3, (name) => name === 'MeshBasicMaterial');
  await pass(frame, 6000);
  engine.setMode('mesh');
  for (let i = 0; i < 200 && seen.length === 0; i += 1) await pass(frame, 20);
  assert.deepEqual(seen.map(({ mode }) => mode), ['mesh'], 'the sign is not there, so this tells nothing');
  await pass(frame, 100);
  engine.setMode('render');
  assert.deepEqual(seen.map(({ mode }) => mode), ['mesh', null]);
  close();
  await pass(frame, 60_000, undefined, 100);
});

test('a flight that a key ends before its first picture is not told of for ever', async () => {
  Object.assign(globalThis, { history: { scrollRestoration: 'auto' }, scrollY: 0, scrollTo: ({ top }: { top: number }) => Object.assign(globalThis, { scrollY: Math.round(top) }) });
  const track = Object.assign(new EventTarget(), { style: {}, getBoundingClientRect: () => ({ top: -scrollY }) }) as unknown as HTMLElement;
  const { engine, frame, seen, close } = start(2, (name, attributes) => never(name, attributes) && 60_000, false, track);
  await pass(frame, 6500);
  engine.setMode('mesh');
  await pass(frame, 3000, undefined, 200);
  assert.deepEqual(seen.map(({ mode }) => mode), ['mesh'], 'the sign is not there, so this tells nothing');
  const flight = engine.flyTo(3);
  dispatchEvent(new Event('keydown'));
  assert.deepEqual([await flight, engine.state.flying, seen.map(({ mode }) => mode)], [false, false, ['mesh', null]]);
  await pass(frame, 3000);
  assert.deepEqual(seen.map(({ mode }) => mode), ['mesh', null, 'mesh']);
  close();
  await pass(frame, 60_000, undefined, 100);
});

test('what the visitor does is told to nobody before the first picture, under the index or on a closed page', async () => {
  const { engine, frame, told, close } = start(2);
  const act = (): void => {
    engine.setMode('drawing');
    void engine.flyTo(4);
    engine.setPosition(2);
    engine.setMode('render');
  };
  act();
  assert.equal(told.length, 0, 'there is no picture yet');
  await pass(frame, 6000);
  engine.setCovered(true);
  let before = told.length;
  act();
  assert.equal(told.length, before, 'under the index');
  engine.setCovered(false);
  await pass(frame, 1000);
  before = told.length;
  act();
  assert.ok(told.length > before, 'nothing is told at all, so this tells nothing');
  close();
  before = told.length;
  act();
  assert.equal(told.length, before, 'on a closed page');
  await pass(frame, 60_000, undefined, 100);
});

test('a level that comes in the middle of a wipe and is left out until its end is told as it is drawn', async () => {
  const { id } = STOPS[3];
  driver.fades = true;
  APART.add(id);
  FILES.set(id, 3000);
  const { engine, frame, told, close } = start(8, (name, attributes) => name === 'MeshBasicMaterial' && !attributes.includes('normal'));
  await pass(frame, 3000);
  for (const mode of ['drawing', 'mesh'] as const) {
    engine.setMode(mode);
    await pass(frame, 4000);
  }
  // Over the building lies the photograph of the storey. That comes while the lines give way to the drawing, and has none.
  engine.setPosition(2.7);
  await pass(frame, 2600);
  const { pipeline, streamer } = Reflect.get(engine, 'parts') as Parts;
  const [seen, render]: [string[], Parts['pipeline']['render']] = [[], pipeline.render];
  pipeline.render = (shot, ...rest) => {
    render.call(pipeline, shot, ...rest);
    const photograph = shot.plates.some(({ instead }) => instead >= 0.5);
    seen.push(`${streamer.isReal(3)} ${photograph ? 'render' : shot.modeTo}`);
  };
  engine.setMode('drawing');
  // It has heard of the choice. Now it hears of every picture, and once more at rest, how bright that one is.
  told.length = 0;
  await pass(frame, 2000);
  assert.deepEqual([...new Set(seen)], ['false render', 'true render', 'true drawing'], 'it did not come in the middle of the wipe, so this tells nothing');
  assert.deepEqual(told, [...seen.map((one) => (one.endsWith('drawing') ? 'drawing dark' : 'render light')), 'drawing dark']);
  close();
  await pass(frame, 60_000, undefined, 100);
});

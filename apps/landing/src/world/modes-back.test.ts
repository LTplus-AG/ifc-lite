/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/** Somebody looks at the meshes and comes to a level whose lines can never be drawn: the photograph comes back. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STOPS } from './journey.js';
import { Modes } from './modes.js';
import { testPage } from './test-page.js';
import { APART, drew, driver, Engine, pass, slow } from './test/slow.js';

const [GOOD, BAD] = [1, 2];
/** The lines have one material for all levels. That of the one level without `uv` is known by its attributes. */
const lines = (name: string, attributes: readonly string[]): boolean => name === 'MeshBasicMaterial' && !attributes.includes('uv');

function start(never = lines, reducedMotion = false) {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer, never);
  const engine = new Engine(canvas, renderer, { start: GOOD, quality: 'high', reducedMotion });
  const ways = (): string[] => [engine.state.mode, engine.state.shown];
  return { canvas, card, engine, frame, ways };
}

test('a visitor who waits at a level whose lines fail gets the photograph back, and the page is told', async () => {
  for (const reducedMotion of [false, true]) {
    const { card, engine, frame, ways } = start(lines, reducedMotion);
    await pass(frame, 1500);
    engine.setMode('mesh');
    await pass(frame, 3000);
    assert.deepEqual(ways(), ['mesh', 'mesh']);
    engine.setPosition(BAD);
    // Not ready is no reason to go back: they may still come. After a minute they count as failed.
    await pass(frame, 50_000);
    assert.deepEqual(ways(), ['mesh', 'render'], 'the still stands in until then');
    assert.ok(!card.drawn.has(STOPS[BAD].id));
    await pass(frame, 60_000);
    assert.deepEqual(ways(), ['render', 'render'], `reduced motion: ${reducedMotion}`);
    assert.ok(card.drawn.has(STOPS[BAD].id), 'the level can be drawn, and its still stays');
    assert.deepEqual(card.early, []);
    engine.dispose();
    await pass(frame, 500);
  }
});

test('it also comes back for who stops where that level is nearest and has not begun to fade in', async () => {
  // The storey fades in late, at 2.72. Its lines are the only ones that fail.
  APART.add(STOPS[3].id);
  driver.fades = true;
  for (const place of [2.52, 2.6, 2.7]) {
    const { engine, frame, ways } = start((name, attributes) => name === 'MeshBasicMaterial' && !attributes.includes('normal'));
    engine.setPosition(2);
    await pass(frame, 3000);
    engine.setMode('mesh');
    await pass(frame, 3000);
    engine.setPosition(place);
    await pass(frame, 50_000);
    assert.equal(ways()[0], 'mesh', 'they may still come');
    await pass(frame, 40_000);
    assert.deepEqual(ways(), ['render', 'render'], `at ${place}`);
    engine.setMode('mesh');
    await pass(frame, 1000, () => assert.equal(engine.state.shown, 'render', 'the lines were there and went again'));
    assert.deepEqual(ways(), ['render', 'render'], 'chosen again it is taken back');
    engine.setPosition(2);
    engine.setMode('mesh');
    await pass(frame, 3000);
    assert.deepEqual(ways(), ['mesh', 'mesh'], 'at the stop before it the lines are there');
    engine.dispose();
    await pass(frame, 500);
  }
});

test('a level whose lines fail does not keep them from the other levels', async () => {
  const { card, engine, frame, ways } = start();
  await pass(frame, 1500);
  engine.setMode('mesh');
  await pass(frame, 3000);
  engine.setPosition(BAD);
  await pass(frame, 110_000, undefined, 40);
  assert.deepEqual(ways(), ['render', 'render']);
  engine.setPosition(5);
  await pass(frame, 3000);
  engine.setMode('mesh');
  await pass(frame, 3000);
  assert.deepEqual(ways(), ['mesh', 'mesh']);
  assert.deepEqual(card.early, []);
  engine.dispose();
});

test('lines that failed for the next level take nothing back before that level comes into the picture', async () => {
  const { card, engine, frame, ways } = start();
  await pass(frame, 1500);
  engine.setMode('mesh');
  await pass(frame, 120_000);
  assert.deepEqual(ways(), ['mesh', 'mesh']);
  card.drawn.clear();
  const handed = card.handed.length;
  const seen: string[] = [];
  void engine.flyTo(BAD, { seconds: 3 });
  await pass(frame, 4000, () => seen.push(`${ways().join()} ${engine.state.p >= GOOD + 0.3}`));
  assert.deepEqual([...new Set(seen)], ['mesh,mesh false', 'render,render true']);
  assert.ok(drew(card.drawn, 'parentDepth'), 'the two levels were never in one picture');
  assert.ok(card.drawn.has(STOPS[BAD].id));
  assert.ok(!card.handed.slice(handed).includes('MeshBasicMaterial'), 'lines were asked for again');
  assert.deepEqual(card.early, []);
  engine.dispose();
});

test('after a lost card the meshes are tried once more, and taken back once more', async () => {
  const { canvas, card, engine, frame, ways } = start();
  await pass(frame, 1500);
  engine.setMode('mesh');
  await pass(frame, 3000);
  engine.setPosition(BAD);
  await pass(frame, 5000);
  const lose = (): void => {
    canvas.dispatchEvent(new Event('webglcontextlost'));
    card.forget();
    card.handed.length = 0;
    canvas.dispatchEvent(new Event('webglcontextrestored'));
  };
  lose();
  const told: string[] = [];
  await pass(frame, 200_000, () => { if (told.at(-1) !== ways().join()) told.push(ways().join()); }, 40);
  assert.deepEqual(told, ['mesh,render', 'render,render']);
  assert.equal(card.handed.filter((name) => name === 'MeshBasicMaterial').length, 2, 'the filled faces and the lines, once each');
  // Now that the photograph is what was left, nobody asks for lines after another loss.
  lose();
  await pass(frame, 9000);
  assert.deepEqual(ways(), ['render', 'render']);
  assert.ok(!card.handed.includes('MeshBasicMaterial'));
  engine.dispose();
});

test('a drawing chosen while the meshes fail comes when it is ready', async () => {
  const { card, engine, frame, ways } = start();
  await pass(frame, 1500);
  engine.setMode('mesh');
  await pass(frame, 3000);
  engine.setPosition(BAD);
  await pass(frame, 5000);
  engine.setMode('drawing');
  await pass(frame, 3000);
  assert.deepEqual(ways(), ['drawing', 'drawing']);
  card.drawn.clear();
  await pass(frame, 110_000);
  assert.deepEqual(ways(), ['drawing', 'drawing'], 'the lines have nothing to do with it');
  assert.ok(card.drawn.has(STOPS[BAD].id));
  assert.deepEqual(card.early, []);
  engine.dispose();
});

test('in the middle of a wipe the photograph is there at once, and what was chosen meanwhile still comes', () => {
  const no = (): boolean => false;
  const meshes = (mode: string): boolean => mode === 'mesh';
  const modes = new Modes();
  modes.choose('mesh');
  modes.step(0.1, false, () => true, no, () => true);
  modes.step(0.1, false, () => true, no, () => true);
  assert.ok(modes.to === 'mesh' && modes.wipe > 0 && modes.wipe < 1);
  modes.choose('drawing');
  assert.equal(modes.step(0.02, false, no, meshes, () => true), true, 'nobody draws or tells it');
  assert.deepEqual([modes.from, modes.to, modes.wipe, modes.chosen], ['render', 'render', 1, 'drawing']);
  modes.step(0.02, false, () => true, meshes, () => true);
  assert.deepEqual([modes.from, modes.to, modes.wipe], ['render', 'drawing', 0]);
  // From here on the meshes are gone, and their failing takes nothing back.
  modes.step(0.45, false, () => true, meshes, () => true);
  assert.deepEqual([modes.from, modes.to, modes.wipe], ['render', 'drawing', 0.5]);
});

test('a level that is left before its lines are ready is not one whose lines fail', async () => {
  driver.takes = 400;
  const { engine, frame, ways } = start(() => false);
  await pass(frame, 12_000);
  engine.setMode('mesh');
  await pass(frame, 3000);
  for (const stop of [BAD, 6, BAD, GOOD]) {
    engine.setPosition(stop);
    await pass(frame, 900, () => assert.equal(engine.state.mode, 'mesh'));
  }
  await pass(frame, 3000);
  assert.deepEqual(ways(), ['mesh', 'mesh']);
  engine.dispose();
});

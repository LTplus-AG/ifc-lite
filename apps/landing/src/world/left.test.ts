/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** A level the visitor leaves while one of its shaders is built: that one is waited for, and no other is begun. */
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { Mesh, MeshBasicMaterial, type Object3D } from 'three';
import { STOPS } from './journey.js';
import { testPage } from './test-page.js';
import { appleCard, driver, Engine, FILES, pass, slow } from './test/slow.js';

const HERE = 2;
const { id } = STOPS[HERE];
const SLOW = 3000;

/** What is built, and how to tell its shaders from the others: by their names, or that the level's shapes have none. */
const PARTS: Record<string, (name: string, shape: boolean) => boolean> = {
  'the level itself': (name) => name === id || name === `more of ${id}`,
  'what moves on it': (name) => name === `life of ${id}`,
  'its lines, in mesh mode': (name, shape) => shape && name === '',
};

for (const [part, isPart] of Object.entries(PARTS)) test(`a level that is left while ${part} is built`, async () => {
  // What moves goes ahead of the next level. That one has to be there as well, so here they are built side by side.
  driver.sideBySide = part === 'what moves on it';
  const { canvas, renderer, frame } = driver.sideBySide ? appleCard() : testPage();
  const card = slow(renderer);
  let [begun, until, freed] = [0, 0, 0];
  let shape: Mesh['geometry'] | undefined;
  const compile = renderer.compile.bind(renderer);
  renderer.compile = (object: Object3D, ...rest) => {
    if (!(object instanceof Mesh) || !(object.material instanceof MeshBasicMaterial)) return compile(object, ...rest);
    const { geometry, material: { name } } = object;
    if (name === id && !shape) {
      shape = geometry;
      geometry.addEventListener('dispose', () => { freed = driver.now; });
    }
    const [before, others] = [card.handed.length, driver.takes];
    const ours = isPart(name, geometry === shape);
    if (ours) driver.takes = SLOW;
    const made = compile(object, ...rest);
    driver.takes = others;
    if (ours && card.handed.length > before) {
      begun += 1;
      until = driver.now + SLOW;
    }
    return made;
  };
  const warned = mock.method(console, 'warn', () => undefined);
  const engine = new Engine(canvas, renderer, { start: HERE, quality: 'high' });
  if (part.endsWith('mesh mode')) {
    await pass(frame, 9000);
    engine.setMode('mesh');
  }
  for (let i = 0; i < 500 && begun === 0; i += 1) await pass(frame, 20);
  assert.equal(begun, 1, 'it was never begun, so this shows nothing');
  // Long enough for the next level to be there: a few are kept, and this is the oldest.
  await pass(frame, 1000);
  engine.setPosition(9);
  await pass(frame, 1500);
  assert.equal(freed, 0, 'freed while a shader was built with it');
  await pass(frame, 20_000);
  assert.ok(freed >= until, `freed at ${freed}, its shader was ready at ${until}`);
  assert.equal(begun, 1, 'more was built for a level nobody sees');
  assert.equal(warned.mock.callCount(), 0, 'nothing went wrong, so there is nothing to say');
  engine.dispose();
});

test('a visitor who comes back finds the lines of a level that were left undone', async () => {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  const engine = new Engine(canvas, renderer, { start: HERE, quality: 'high', reducedMotion: true });
  await pass(frame, 12_000);
  engine.setMode('drawing');
  await pass(frame, 3000);
  driver.takes = SLOW;
  engine.setMode('mesh');
  await pass(frame, 100);
  // Two stops on, so nobody asks for this level, but near enough for it to be kept.
  engine.setPosition(HERE + 2);
  await pass(frame, 40_000);
  engine.setPosition(HERE);
  await pass(frame, 12_000);
  assert.deepEqual([engine.state.stop, engine.state.shown, card.early], [HERE, 'mesh', []]);
  assert.ok(card.drawn.has(id));
  engine.dispose();
});

test('for a visitor who comes back they are built at once, not only when the next level wants something as well', async () => {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  FILES.set(STOPS[HERE - 1].id, 60_000);
  const engine = new Engine(canvas, renderer, { start: HERE, quality: 'high', reducedMotion: true });
  await pass(frame, 12_000);
  driver.takes = SLOW;
  engine.setMode('mesh');
  await pass(frame, 100);
  engine.setPosition(HERE + 1);
  await pass(frame, 40_000);
  const before = card.handed.length;
  engine.setPosition(HERE);
  await pass(frame, 200);
  assert.equal(card.handed.length, before + 1, 'the line stands still');
  await pass(frame, SLOW);
  assert.deepEqual([engine.state.stop, engine.state.shown, card.early], [HERE, 'mesh', []]);
  engine.dispose();
});

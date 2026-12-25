/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BufferGeometry, Camera, type Material, Mesh, MeshBasicMaterial, type Object3D, Scene, WebGLRenderTarget } from 'three';
import { allBuilt, build, isBuilding, Leaving, LONGEST } from './building.js';

interface Level { index: number; abort: AbortController }

/** A graphics card whose shaders are done when we say so. A mesh brings as many shaders as its material's name has letters. */
function card() {
  const screen = new WebGLRenderTarget(1, 1);
  let target: WebGLRenderTarget | null = screen;
  const programs = new Map<unknown, Map<string, object>>();
  const waiting: { done(shader?: number): void; into: WebGLRenderTarget | null }[] = [];
  return {
    waiting,
    screen,
    getRenderTarget: () => target,
    setRenderTarget: (next: WebGLRenderTarget | null) => { target = next; },
    properties: { get: (material: unknown) => ({ programs: programs.get(material) }), has: () => true, remove: () => undefined, update: () => undefined, dispose: () => undefined },
    compile: (scene: Object3D) => {
      const { material } = scene as Mesh<BufferGeometry, Material>;
      const ready = [...material.name].map(() => false);
      programs.set(material, new Map(ready.map((_, i) => [`${i}`, { isReady: () => ready[i] }])));
      waiting.push({ done: (shader) => { if (shader === undefined) ready.fill(true); else ready[shader] = true; }, into: target });
      return new Set([material]);
    },
  };
}
const thing = (name = 'a'): Mesh => new Mesh(new BufferGeometry(), Object.assign(new MeshBasicMaterial(), { name }));

test('a scene counts as building until its shaders are done, and is built for its own target', async () => {
  const renderer = card();
  const [scene, target] = [thing(), new WebGLRenderTarget(2, 2)];
  const built = build(renderer, scene, new Camera(), target);
  assert.equal(renderer.waiting[0].into, target);
  assert.equal(renderer.getRenderTarget(), renderer.screen, 'the target before was not put back');
  assert.equal(isBuilding(scene), true);
  assert.equal(isBuilding(new Scene()), false);
  assert.equal(isBuilding(undefined), false);
  renderer.waiting[0].done();
  await built;
  assert.equal(isBuilding(scene), false);
});

test('glass drawn from both sides has two shaders, and both have to be done', async () => {
  const renderer = card();
  const scene = thing('ab');
  const built = build(renderer, scene, new Camera(), renderer.screen);
  renderer.waiting[0].done(1);
  await new Promise((resolve) => { setTimeout(resolve, 40); });
  assert.equal(isBuilding(scene), true, 'the glass seen from behind is not there yet');
  renderer.waiting[0].done(0);
  await built;
});

test('a level does not wait for the shaders of another one', async () => {
  const renderer = card();
  const [slow, quick] = [thing(), thing()];
  const rest = build(renderer, slow, new Camera(), renderer.screen);
  const built = build(renderer, quick, new Camera(), renderer.screen);
  renderer.waiting[1].done();
  await built;
  assert.deepEqual([slow, quick].map(isBuilding), [true, false]);
  renderer.waiting[0].done();
  await rest;
});

test('a shader that never says it is done holds a level back for ten seconds, whatever the timers do', async (t) => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const renderer = card();
  const scene = thing();
  const built = build(renderer, scene, new Camera(), renderer.screen);
  now = LONGEST - 1;
  await new Promise((resolve) => { setTimeout(resolve, 40); });
  assert.equal(isBuilding(scene), true);
  now = LONGEST;
  await built;
  assert.equal(isBuilding(scene), false);
});

test('shaders that fail are told to who asked, and hold nothing back', async () => {
  const renderer = { ...card(), compile: () => { throw new Error('no shader'); } };
  const scene = thing();
  const built = build(renderer, scene, new Camera(), new WebGLRenderTarget(2, 2));
  const over = allBuilt();
  await assert.rejects(built, /no shader/);
  assert.equal(isBuilding(scene), false);
  assert.equal(renderer.getRenderTarget(), renderer.screen, 'the target before was not put back');
  await over;
});

test('closing the page waits for every build, also for one that begins meanwhile', async () => {
  const renderer = card();
  const start = (): Promise<unknown> => build(renderer, thing(), new Camera(), renderer.screen);
  void start();
  let over = false;
  const end = allBuilt().then(() => { over = true; });
  void start();
  renderer.waiting[0].done();
  await new Promise((resolve) => { setTimeout(resolve, 5); });
  assert.equal(over, false);
  renderer.waiting[1].done();
  await end;
  assert.equal(over, true);
});

test('a level that is left while its own shaders or those of its life are built stays, then it is freed', async () => {
  const renderer = card();
  const level = { index: 4, abort: new AbortController(), scene: thing(), life: thing() };
  const leaving = new Leaving<typeof level>(({ scene, life }) => isBuilding(scene) || isBuilding(life));
  const other = { index: 5, abort: new AbortController(), scene: thing(), life: thing() };
  const builds = [build(renderer, level.scene, new Camera(), renderer.screen), build(renderer, level.life, new Camera(), renderer.screen)];
  leaving.add(level);
  leaving.add(other);
  assert.equal(leaving.next(), other, 'one that builds nothing need not wait');
  assert.equal(leaving.next(), undefined);
  renderer.waiting[0].done();
  await builds[0];
  assert.equal(leaving.next(), undefined, 'its life was still being built');
  renderer.waiting[1].done();
  await builds[1];
  assert.equal(leaving.next(), level);
  assert.equal(leaving.size, 0);
});

test('thirty quick jumps load each level once and leave nothing behind', () => {
  let busy = true;
  const leaving = new Leaving<Level>(() => busy);
  let loads = 0;
  for (let jump = 0; jump < 30; jump += 1) {
    const index = jump % 10;
    let level = leaving.back(index);
    if (!level) {
      loads += 1;
      level = { index, abort: new AbortController() };
    }
    leaving.add(level);
  }
  assert.equal(loads, 10);
  assert.equal(leaving.next(), undefined);
  busy = false;
  let freed = 0;
  while (leaving.next()) freed += 1;
  assert.equal(freed, 10);
  assert.equal(leaving.size, 0);
});

test('a level that was given up before it was complete is not taken back, only freed', () => {
  const leaving = new Leaving<Level>(() => false);
  const [half, whole] = [{ index: 4, abort: new AbortController() }, { index: 4, abort: new AbortController() }];
  half.abort.abort();
  leaving.add(half);
  assert.equal(leaving.back(4), undefined);
  leaving.add(whole);
  assert.equal(leaving.back(4), whole);
  assert.equal(leaving.next(), half);
});

test('when the graphics context is lost all of them are handed over, once', () => {
  const leaving = new Leaving<Level>(() => true);
  const level = { index: 4, abort: new AbortController() };
  leaving.add(level);
  assert.deepEqual(leaving.clear(), [level]);
  assert.deepEqual(leaving.clear(), []);
});

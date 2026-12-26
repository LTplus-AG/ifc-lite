/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { BackSide, BufferGeometry, Camera, DoubleSide, FrontSide, type Material, Mesh, MeshBasicMaterial, type Object3D, Scene, WebGLRenderTarget } from 'three';
import { allBuilt, build, carryOn, isBuilding, isBusy, isIdle, Leaving, LONGEST, PATIENCE, SPARED, suit } from './building.js';

interface Level { index: number; abort: AbortController }

/** A graphics card whose shaders are done when we say so. */
function card() {
  const screen = new WebGLRenderTarget(1, 1);
  let target: WebGLRenderTarget | null = screen;
  const current = new Map<unknown, object>();
  const handed: { name: string; side: number; done(): void; into: WebGLRenderTarget | null }[] = [];
  return {
    extensions: { has: () => true, init: () => undefined, get: () => null },
    getContext: () => { throw new Error('this waits for the card'); },
    handed,
    names: () => handed.map(({ name }) => name).join(),
    screen,
    getRenderTarget: () => target,
    setRenderTarget: (next: WebGLRenderTarget | null) => { target = next; },
    properties: { get: (material: unknown) => ({ currentProgram: current.get(material) }), has: () => true, remove: () => undefined, update: () => undefined, dispose: () => undefined },
    compile: (object: Object3D) => {
      const made = new Set<Material>();
      object.traverse((one) => {
        const { material } = one as Mesh<BufferGeometry, Material>;
        let ready = false;
        current.set(material, { isReady: () => ready });
        handed.push({ name: material.name, side: material.side, done: () => { ready = true; }, into: target });
        made.add(material);
      });
      return made;
    },
  };
}
const thing = (name = 'a'): Mesh<BufferGeometry, Material> => new Mesh(new BufferGeometry(), Object.assign(new MeshBasicMaterial(), { name }));
const eye = new Camera();
const abortable = (): { rank: () => number; abort: AbortController; signal: AbortSignal } => {
  const abort = new AbortController();
  return { rank: () => 0, abort, signal: abort.signal };
};

let now = 0;
/** Lets this much time go by, and whatever happens in it. */
async function pass(milliseconds: number): Promise<void> {
  for (const end = now + milliseconds; now < end;) {
    const step = Math.min(milliseconds > 1000 ? 50 : 1, end - now);
    now += step;
    mock.timers.tick(step);
    await new Promise((resolve) => { setImmediate(resolve); });
  }
}
beforeEach(() => {
  now = 1000;
  mock.timers.enable({ apis: ['setTimeout'] });
  mock.method(performance, 'now', () => now);
});
afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});

test('a scene counts as building until its shaders are done, and is built for its own target', async () => {
  const renderer = card();
  const [scene, target] = [thing(), new WebGLRenderTarget(2, 2)];
  const built = build(renderer, scene, eye, target);
  assert.equal(renderer.handed[0].into, target);
  assert.equal(renderer.getRenderTarget(), renderer.screen, 'the target before was not put back');
  assert.equal(isBuilding(renderer, scene), true);
  assert.equal(isBuilding(renderer, new Scene()), false);
  assert.equal(isBuilding(renderer, undefined), false);
  renderer.handed[0].done();
  await pass(10);
  await built;
  assert.equal(isBuilding(renderer, scene), false);
});

test('one shader after another, with room in between for those of the browser', async () => {
  const renderer = card();
  const scene = new Scene().add(thing('a').add(thing('b')), thing('c'));
  const built = build(renderer, scene, eye, renderer.screen);
  await pass(300);
  assert.equal(renderer.names(), 'a', 'more than one at a time');
  renderer.handed[0].done();
  await pass(10);
  assert.equal(renderer.names(), 'a', 'no room after a new one');
  await pass(50);
  assert.equal(renderer.names(), 'a,b');
  renderer.handed[1].done();
  await pass(60);
  renderer.handed[2].done();
  await pass(10);
  await built;
  assert.equal(renderer.names(), 'a,b,c');
});

test('Apple cards get four at once, and the next one as soon as one of them is done', async () => {
  // As Chrome, Safari and Firefox name them.
  const apple = ['ANGLE (Apple, ANGLE Metal Renderer: Apple M5 Pro, Unspecified Version)', 'Apple GPU', 'Apple M1, or similar'];
  const others = [
    'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Ti Direct3D11 vs_5_0 ps_5_0, D3D11)', 'ANGLE (AMD, ANGLE Metal Renderer: AMD Radeon Pro 5500M, Unspecified Version)', 'Mali-G78',
    // Hidden by the browser, or none at all.
    'Mozilla', 'WebKit WebGL', '', 'null',
  ];
  for (const gpu of [...apple, ...others]) {
    const first = apple.includes(gpu) ? 'a,b,c,d' : 'a';
    const renderer = card();
    suit(renderer, gpu);
    build(renderer, new Scene().add(...[...'abcdef'].map(thing)), eye, renderer.screen).catch(() => undefined);
    await pass(300);
    assert.equal(renderer.names(), first, gpu);
    if (first === 'a') continue;
    renderer.handed[2].done();
    await pass(80);
    assert.equal(renderer.names(), 'a,b,c,d,e', gpu);
    assert.equal(isBusy(renderer, now), true);
  }
});

test('of several at once one that hangs holds up only itself, and a level is done with its last one', async () => {
  const renderer = card();
  suit(renderer, 'Apple GPU');
  let over = '';
  build(renderer, new Scene().add(...[...'abc'].map(thing)), eye, renderer.screen).then(() => { over = 'done'; }, () => { over = 'failed'; });
  const other = build(renderer, new Scene().add(...[...'xyz'].map(thing)), eye, renderer.screen, { rank: () => 1 });
  await pass(100);
  assert.equal(renderer.names(), 'a,b,c,x');
  for (const n of [1, 2, 3]) renderer.handed[n].done();
  await pass(100);
  for (const n of [4, 5]) renderer.handed[n].done();
  await pass(100);
  await other;
  assert.equal(over, '');
  renderer.handed[0].done();
  await pass(100);
  assert.equal(over, 'done');
  assert.equal(isIdle(renderer), true);
});

test('shaders the card knows already do not wait for one another', async () => {
  const renderer = card();
  const { compile } = renderer;
  Object.assign(renderer, { compile: (object: Object3D) => { const made = compile(object); renderer.handed.at(-1)?.done(); return made; } });
  await build(renderer, new Scene().add(...[...'abcdefgh'].map(thing)), eye, renderer.screen);
  assert.equal(renderer.handed.length, 8);
  assert.equal(now, 1000, 'time went by');
});

test('glass drawn from both sides has two shaders, and both have to be done', async () => {
  const renderer = card();
  const scene = thing('glass');
  Object.assign(scene.material, { transparent: true, side: DoubleSide });
  const built = build(renderer, scene, eye, renderer.screen);
  assert.deepEqual([...renderer.handed.map(({ side }) => side), scene.material.side], [BackSide, FrontSide, DoubleSide]);
  renderer.handed[1].done();
  await pass(40);
  assert.equal(isBuilding(renderer, scene), true, 'the glass seen from behind is not there yet');
  renderer.handed[0].done();
  await pass(10);
  await built;
});

test('who comes first is asked before every shader, and what is not wanted now waits until it is', async () => {
  const renderer = card();
  const ranks: Record<string, number> = { x: 2, y: 1, z: Infinity };
  const all = Object.keys(ranks).map((name) => build(renderer, new Scene().add(thing(name), thing(name.toUpperCase())), eye, renderer.screen, { rank: () => ranks[name] }));
  const next = async (): Promise<void> => {
    renderer.handed.at(-1)?.done();
    await pass(100);
  };
  await next();
  await next();
  assert.equal(renderer.names(), 'x,y,Y');
  // The visitor jumps to the third one.
  Object.assign(ranks, { x: Infinity, z: 0 });
  await next();
  await next();
  await next();
  assert.equal(renderer.names(), 'x,y,Y,z,Z', 'a level in between was built');
  ranks.x = 1;
  await pass(100);
  assert.equal(renderer.handed.length, 5, 'nobody has said that the visitor is back');
  carryOn(renderer);
  await next();
  await Promise.all(all);
  assert.equal(renderer.names(), 'x,y,Y,z,Z,X');
});

test('what nobody needs any more is not begun, and who asked hears of it when the shader in hand is done', async () => {
  const renderer = card();
  const [left, other] = [abortable(), thing('c')];
  const scene = new Scene().add(thing('a'), thing('b'));
  let over = '';
  const news = mock.fn();
  build(renderer, scene, eye, renderer.screen, { ...left, onBuilt: news }).catch((error: Error) => { over = error.name; });
  const built = build(renderer, other, eye, renderer.screen);
  left.abort.abort();
  await pass(30);
  assert.equal(over, '', 'the driver was still busy with it');
  assert.equal(isBuilding(renderer, scene), true);
  renderer.handed[0].done();
  await pass(60);
  assert.equal(over, 'AbortError');
  assert.equal(news.mock.callCount(), 0, 'it would be drawn although it is gone');
  assert.equal(renderer.names(), 'a,c');
  renderer.handed[1].done();
  await pass(10);
  await built;
  await assert.rejects(build(renderer, thing('d'), eye, renderer.screen, left), { name: 'AbortError' });
  assert.equal(renderer.names(), 'a,c', 'begun although nobody needed it from the start');
});

test('a shader that never gets ready holds the others up for ten seconds, and fails its own scene after a minute', async () => {
  const renderer = card();
  const [stuck, other] = [new Scene().add(thing('s'), thing('t')), thing('o')];
  let said = '';
  build(renderer, stuck, eye, renderer.screen, { rank: () => 1 }).catch((error: Error) => { said = error.message; });
  const built = build(renderer, other, eye, renderer.screen);
  await pass(PATIENCE - 100);
  assert.equal(renderer.names(), 's');
  await pass(400);
  assert.equal(renderer.names(), 's,o', 'the line stands still');
  renderer.handed[1].done();
  await pass(100);
  await built;
  assert.equal(renderer.names(), 's,o,t');
  renderer.handed[2].done();
  await pass(LONGEST - PATIENCE - 2000);
  assert.deepEqual([said, isBuilding(renderer, stuck)], ['', true]);
  await pass(3000);
  assert.match(said, /not ready in time/);
  assert.equal(isBuilding(renderer, stuck), false);
});

test('a computer that sleeps while a shader is built does not lose it', async () => {
  const renderer = card();
  const scene = new Scene().add(thing('a'), thing('b'));
  let said = '';
  const built = build(renderer, scene, eye, renderer.screen).catch((error: Error) => { said = error.message; });
  await pass(300);
  now += LONGEST * 3;
  await pass(300);
  assert.deepEqual([said, renderer.names()], ['', 'a'], 'the time asleep counted');
  renderer.handed[0].done();
  await pass(100);
  renderer.handed[1].done();
  await pass(100);
  await built;
  assert.equal(said, '');
});

test('shaders that fail are told to who asked, and hold nothing back', async () => {
  const good = card();
  const renderer = { ...good, compile: (object: Object3D) => { if (object === scene) throw new Error('no shader'); return good.compile(object); } };
  const scene = thing('x');
  const other = thing('o');
  const built = build(renderer, scene, eye, new WebGLRenderTarget(2, 2));
  const next = build(renderer, other, eye, renderer.screen);
  await assert.rejects(built, /no shader/);
  assert.equal(isBuilding(renderer, scene), false);
  assert.equal(renderer.getRenderTarget(), renderer.screen, 'the target before was not put back');
  assert.deepEqual([scene.material.name, scene.children.length], ['x', 0]);
  assert.equal(good.names(), 'o');
  good.handed[0].done();
  await pass(10);
  await next;
});

test('while new shaders are built and for a second after, the pace of the pictures does not count', async () => {
  const renderer = card();
  assert.equal(isBusy(renderer, now), false);
  void build(renderer, thing(), eye, renderer.screen);
  await pass(300);
  assert.equal(isBusy(renderer, now), true);
  renderer.handed[0].done();
  await pass(900);
  assert.equal(isBusy(renderer, now), true);
  await pass(200);
  assert.equal(isBusy(renderer, now), false);
  void build(renderer, thing(), eye, renderer.screen);
  renderer.handed[1].done();
  await pass(10);
  assert.equal(isBusy(renderer, now), false, 'that one was known already');
  build(renderer, thing('b'), eye, new WebGLRenderTarget(2, 2)).catch(() => undefined);
  await pass(SPARED - 100);
  assert.equal(isBusy(renderer, now), true);
  await pass(200);
  assert.equal(isBusy(renderer, now), false, 'a shader that hangs keeps a slow card from getting fewer pixels');
});

test('building that goes on without a break is no excuse for a slow pace after five seconds, the next time it is one again', async () => {
  const renderer = card();
  const build20 = async (): Promise<number> => {
    const from = renderer.handed.length;
    const begun = now;
    void build(renderer, new Scene().add(...Array.from({ length: 20 }, () => thing())), eye, renderer.screen);
    let spared = 0;
    for (let i = from; i < from + 20; i += 1) {
      await pass(400);
      renderer.handed[i].done();
      await pass(100);
      if (isBusy(renderer, now)) spared = now - begun;
    }
    return spared;
  };
  const first = await build20();
  assert.ok(first > SPARED - 600 && first < SPARED, `spared for ${first} milliseconds`);
  await pass(1100);
  assert.equal(await build20(), first);
  // A short pause is no break.
  await pass(500);
  assert.equal(await build20(), 0);
});

test('closing the page begins nothing more, and waits for what the driver has in hand', async () => {
  const renderer = card();
  const news = mock.fn();
  const [first, second] = ['a', 'b'].map((name) => build(renderer, thing(name), eye, renderer.screen, { rank: () => 0, onBuilt: news }).then(() => 'done', (error: Error) => error.name));
  let over = false;
  const end = allBuilt(renderer).then(() => { over = true; });
  assert.equal(await second, 'AbortError');
  await pass(100);
  assert.equal(over, false);
  renderer.handed[0].done();
  await pass(100);
  await end;
  assert.equal(await first, 'done');
  await assert.rejects(build(renderer, thing('c'), eye, renderer.screen), { name: 'AbortError' });
  assert.deepEqual([renderer.names(), news.mock.callCount()], ['a', 0], 'something is begun, or drawn, for a page that is gone');
  assert.equal(isIdle(renderer), true);
});

test('closing waits for both shaders of a glass, also when the driver was asked about one of them long before the other', async () => {
  const renderer = card();
  const { compile } = renderer;
  const programs = new Map<number, { isReady(): boolean }>();
  let questions = 0;
  // One shader for each side, whatever the thing: two things may share one of the two.
  Object.assign(renderer, { compile: (object: Mesh<BufferGeometry, Material>) => {
    const made = compile(object);
    const { side } = object.material;
    if (!programs.has(side)) programs.set(side, { isReady: () => { questions += 1; return false; } });
    renderer.properties.get = () => ({ currentProgram: programs.get(side) });
    return made;
  } });
  const [wall, glass] = [thing('wall'), thing('glass')];
  Object.assign(wall.material, { side: BackSide });
  Object.assign(glass.material, { transparent: true, side: DoubleSide });
  const failed = [build(renderer, wall, eye, renderer.screen).catch(() => undefined)];
  await pass(LONGEST / 2);
  failed.push(build(renderer, glass, eye, renderer.screen).catch(() => undefined));
  await pass(LONGEST / 2 + 1000);
  assert.equal(isBuilding(renderer, glass), true, 'the glass counts as done while its other side is being built');
  let over = false;
  const end = allBuilt(renderer).then(() => { over = true; });
  await pass(1000);
  assert.equal(over, false, 'closed, and the driver is still asked');
  await pass(LONGEST / 2);
  await Promise.all([...failed, end]);
  const before = questions;
  await pass(2000);
  assert.equal(questions, before);
});

test('a level that is left while one of its shaders is built stays until that one is done, then it is freed', async () => {
  const renderer = card();
  const level = { index: 4, abort: new AbortController(), scene: thing() };
  const leaving = new Leaving<typeof level>(({ scene }) => isBuilding(renderer, scene));
  const other = { index: 5, abort: new AbortController(), scene: thing() };
  const built = build(renderer, level.scene, eye, renderer.screen);
  void build(renderer, other.scene, eye, renderer.screen).catch(() => undefined);
  leaving.add(level);
  leaving.add(other);
  assert.equal(leaving.next(), other, 'one whose shaders are not begun need not wait');
  assert.equal(leaving.next(), undefined);
  renderer.handed[0].done();
  await pass(10);
  await built;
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

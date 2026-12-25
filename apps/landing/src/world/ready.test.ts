/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The whole engine on a card that takes its time: nothing may be drawn with a shader that is not ready. */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { BoxGeometry, Color, Group, type Material, Mesh, MeshBasicMaterial, type Object3D, Scene, Texture, type WebGLRenderer } from 'three';
import { isBusy } from './building.js';
import type { Level, LevelContext } from './contract.js';
import { STOPS } from './journey.js';
import { testPage, withoutVite } from './test-page.js';

/** Milliseconds the files of a level take, by its name. */
const FILES = new Map<string, number>();
const level = (id: string) => async (): Promise<{ load(context: LevelContext): Promise<Level> }> => ({
  load: async () => {
    const wait = FILES.get(id);
    if (wait) await new Promise((resolve) => { setTimeout(resolve, wait); });
    const mesh = new Mesh(new BoxGeometry(), new MeshBasicMaterial({ name: id, map: new Texture({ width: 1, height: 1 }) }));
    // Another set of attributes is another shader, also for the passes that draw a level's shapes in their own material.
    if (id === STOPS[2].id) mesh.geometry.deleteAttribute('uv');
    const alive = new Scene().add(new Mesh(new BoxGeometry(), new MeshBasicMaterial({ name: `life of ${id}` })));
    return {
      root: new Group().add(mesh, new Mesh(mesh.geometry, new MeshBasicMaterial({ name: `more of ${id}` }))), look: { exposure: 1, background: new Color(0), ink: 'light', bloom: 1, focus: { distance: 1, strength: 1 } },
      life: { scene: alive, update: () => undefined, dispose: () => undefined }, update: () => undefined, dispose: () => undefined,
    };
  },
});
withoutVite(STOPS.map(({ id }) => `${id}/plate.avif`), Object.fromEntries(STOPS.map(({ id }) => [id, level(id)])));
const { Engine } = await import('./engine.js');

/** Milliseconds a new shader takes. */
let takes = 100;
/** Whether the driver builds side by side what it is handed. */
let sideBySide = false;
let now = 0;

/** Gives the test card a driver: a shader is ready a while after it was handed over, or never. Drawing with one before is written down. */
function slow(renderer: WebGLRenderer, never: (name: string) => boolean = () => false) {
  const ready = new Map<string, number>();
  const books = new Map<Material, Map<string, object>>();
  const [early, drawn, handed]: [string[], Set<string>, string[]] = [[], new Set(), []];
  /** How many were on their way whenever one more was handed over. */
  const together: number[] = [];
  /** What was drawn where nobody sees it: with a shader for the first time, and into how many samples. */
  const firsts: { name: string; at: number; samples: number }[] = [];
  const used = new Set<string>();
  const nameOf = (material: Material): string => material.name || (Reflect.get(material, 'fragmentShader') ?? material.type);
  const keyOf = (object: Mesh, material: Material): string => `${material.uuid} ${Object.keys(object.geometry.attributes).sort().join()}`;
  const each = (scene: Object3D, visit: (mesh: Mesh, material: Material) => void, all: 'traverse' | 'traverseVisible'): void =>
    scene[all]((object) => { if (object instanceof Mesh) for (const material of [object.material].flat()) visit(object, material); });
  let busy = 0;
  const draw = renderer.render.bind(renderer);
  Object.assign(renderer, {
    xr: { enabled: false },
    initRenderTarget: () => undefined,
    initTexture: () => undefined,
    properties: { get: (material: Material) => ({ programs: books.get(material) }) },
    compile(scene: Object3D) {
      each(scene, (mesh, material) => {
        const key = keyOf(mesh, material);
        if (ready.has(key)) return;
        handed.push(nameOf(material));
        // Most drivers build one at a time, however many they are handed.
        busy = (sideBySide ? now : Math.max(busy, now)) + takes;
        together.push([...ready.values()].filter((at) => at > now).length + 1);
        ready.set(key, never(nameOf(material)) ? Infinity : busy);
        const programs = books.get(material) ?? new Map<string, object>();
        books.set(material, programs.set(key, { isReady: () => now >= (ready.get(key) ?? Infinity) }));
      }, 'traverse');
      return new Set();
    },
    render(scene: Object3D, camera: Parameters<WebGLRenderer['render']>[1]) {
      const into = renderer.getRenderTarget();
      const unseen = into?.width === 8;
      each(scene, (mesh, material) => {
        if (!mesh.layers.test(camera.layers)) return;
        const key = keyOf(mesh, material);
        if (now < (ready.get(key) ?? Infinity)) early.push(nameOf(material).slice(0, 200));
        if (unseen && !used.has(key)) firsts.push({ name: nameOf(material), at: now, samples: into.samples });
        used.add(key);
        if (!unseen) drawn.add(nameOf(material));
      }, 'traverseVisible');
      draw(scene, camera);
    },
  });
  return { early, drawn, handed, firsts, together, forget: () => { ready.clear(); books.clear(); used.clear(); } };
}

const failures = { warn: mock.fn(), error: mock.fn() };
beforeEach(() => {
  FILES.clear();
  takes = 100;
  sideBySide = false;
  now = 1000;
  mock.timers.enable({ apis: ['setTimeout'] });
  mock.method(performance, 'now', () => now);
  mock.method(console, 'warn', failures.warn);
  mock.method(console, 'error', failures.error);
  globalThis.fetch = async () => new Response('a still');
});
afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
  const broken = failures.error.mock.calls.map((call) => String(call.arguments)).filter((said) => said.includes('a frame broke'));
  failures.warn.mock.resetCalls();
  failures.error.mock.resetCalls();
  assert.deepEqual(broken, []);
});

/** Lets time go by, a frame every 20 milliseconds or whatever `gap` says. */
async function pass(frame: () => void, milliseconds: number, each: () => void = () => undefined, gap = 20): Promise<void> {
  for (const end = now + milliseconds; now < end;) {
    now += gap;
    mock.timers.tick(gap);
    each();
    frame();
    await new Promise((resolve) => { setImmediate(resolve); });
  }
}

function appleCard(): ReturnType<typeof testPage> {
  const page = testPage();
  const gl = { ...page.renderer.getContext(), getParameter: () => 'Apple GPU' };
  Object.assign(page.renderer, { getContext: () => gl });
  return page;
}

const drew = (drawn: Set<string>, word: string): boolean => [...drawn].some((name) => name.includes(word));

test('from the start through two levels and all modes nothing is drawn before its shader is ready', async () => {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  const engine = new Engine(canvas, renderer, { start: 0, quality: 'high' });
  await pass(frame, 6000);
  assert.ok(card.drawn.has('site'), 'there never was a picture, so this shows nothing');
  void engine.flyTo(1, { seconds: 3 });
  await pass(frame, 6000);
  assert.ok(card.drawn.has('city') && drew(card.drawn, 'parentDepth'), 'the two levels were never in one picture');
  for (const part of ['life of city', 'sceneDiffuse', 'exposureBefore']) assert.ok(drew(card.drawn, part), `${part} was never drawn, so this shows nothing about it`);
  engine.setMode('mesh');
  assert.equal(engine.state.stop, 1);
  await pass(frame, 4000);
  engine.setMode('drawing');
  await pass(frame, 4000);
  assert.deepEqual(card.early, []);
  engine.dispose();
});

test('another way of drawing starts when it can be drawn: the level never leaves the picture', async () => {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high' });
  await pass(frame, 6000);
  let without = 0;
  let traced = 0;
  const each = (): void => {
    if (drew(card.drawn, 'out vec4 surface;')) {
      traced += 1;
      if (!card.drawn.has('city')) without += 1;
    }
    card.drawn.clear();
  };
  each();
  engine.setMode('mesh');
  await pass(frame, 4000, each);
  assert.equal(engine.state.mode, 'mesh');
  assert.ok(traced > 10);
  assert.equal(without, 0);
  // On to a level that has never been drawn like this.
  void engine.flyTo(2, { seconds: 0.5 });
  await pass(frame, 4000);
  assert.ok(card.drawn.has(STOPS[2].id));
  assert.deepEqual(card.early, []);
  engine.dispose();
});

test('what the picture lacks now is built before the next levels', async () => {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high' });
  for (let i = 0; i < 200 && !card.drawn.has('city'); i += 1) await pass(frame, 20);
  engine.setMode('drawing');
  await pass(frame, 9000);
  const place = (word: string): number => card.handed.findIndex((name) => name.includes(word));
  const next = place(STOPS[2].id);
  assert.ok(next > 0);
  for (const part of ['focusAt', 'out vec4 surface;']) assert.ok(place(part) > 0 && place(part) < next, `${part.slice(0, 30)} came at ${place(part)}, the next level at ${next}`);
  engine.dispose();
});

test('while a slow card builds the shaders of the first picture, the page hears that it goes on', async () => {
  takes = 3000;
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high' });
  const heard: number[] = [];
  for (let i = 0; i < 2000 && !card.drawn.has('city'); i += 1) await pass(frame, 20, () => { if (engine.state.progress !== heard.at(-1)) heard.push(engine.state.progress); });
  assert.ok(card.drawn.has('city'));
  assert.ok(heard.length >= card.handed.indexOf('more of city') + 1, `${heard.length} times news of ${card.handed.length} shaders`);
  assert.deepEqual(heard, [...heard].sort((a, b) => a - b));
  engine.dispose();
});

test('a jump while all is new: the levels left behind get no more shaders, the goal is next', async () => {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  const names = STOPS.map(({ id }) => id);
  // While the goal's own files are on their way the line has time, and still nothing is built for a place left behind.
  FILES.set(names[6], 4000);
  const engine = new Engine(canvas, renderer, { start: 0, quality: 'high' });
  await pass(frame, 300);
  engine.setPosition(6);
  await pass(frame, 12_000);
  assert.ok(card.drawn.has(names[6]));
  assert.ok(!card.handed.includes(names[1]) && !card.handed.includes(names[2]), card.handed.map((name) => name.slice(0, 20)).join());
  assert.deepEqual(card.early, []);
  engine.dispose();
});

test('a level that is left while one of its shaders is built gets no other', async () => {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  FILES.set(STOPS[6].id, 9000);
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high' });
  for (let i = 0; i < 200 && !card.handed.includes('city'); i += 1) await pass(frame, 20);
  assert.equal(card.handed.at(-1), 'city');
  engine.setPosition(6);
  frame();
  // No picture for a while: the line goes on before the level can be freed.
  await pass(() => undefined, 5000);
  await pass(frame, 3000);
  assert.ok(!card.handed.includes('more of city'));
  engine.setPosition(1);
  await pass(frame, 5000);
  assert.ok(card.drawn.has('more of city'));
  assert.deepEqual(card.early, []);
  engine.dispose();
});

test('after a lost card, and with reduced motion, it is the same', async () => {
  for (const reducedMotion of [false, true]) {
    const { canvas, renderer, frame } = testPage();
    const card = slow(renderer);
    const engine = new Engine(canvas, renderer, { start: 1, quality: 'high', reducedMotion });
    await pass(frame, 700);
    canvas.dispatchEvent(new Event('webglcontextlost'));
    card.forget();
    card.drawn.clear();
    card.handed.length = 0;
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    await pass(frame, 8000);
    assert.ok(card.drawn.has('city'), 'no picture came back');
    const again = card.handed.filter((name) => name.includes('parentDepth')).length;
    assert.equal(again, 1, 'shaders of the lost pictures were built as well');
    engine.setPosition(2);
    await pass(frame, 6000);
    assert.ok(card.drawn.has(STOPS[2].id));
    assert.deepEqual(card.early, [], `reduced motion: ${reducedMotion}`);
    engine.dispose();
  }
});

test('a level whose shader never gets ready keeps its still, and the way goes on past it', async () => {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer, (name) => name === 'city');
  const lost: number[] = [];
  const engine = new Engine(canvas, renderer, { start: 0, quality: 'high', onLost: (stop) => lost.push(stop) });
  await pass(frame, 5000);
  engine.setPosition(1);
  await pass(frame, 75_000);
  assert.deepEqual(lost, [1]);
  engine.setPosition(2);
  await pass(frame, 14_000);
  assert.ok(card.drawn.has(STOPS[2].id), 'the line stands still');
  assert.ok(!card.drawn.has('city'));
  assert.deepEqual(card.early, []);
  engine.dispose();
});

test('without the pass that joins two levels the way goes on with one at a time', async () => {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer, (name) => name.includes('parentDepth'));
  const engine = new Engine(canvas, renderer, { start: 0, quality: 'high' });
  await pass(frame, 25_000);
  void engine.flyTo(1, { seconds: 3 });
  await pass(frame, 6000);
  assert.ok(card.drawn.has('city'));
  assert.ok(!drew(card.drawn, 'parentDepth'));
  assert.deepEqual(card.early, []);
  engine.dispose();
});

test('when what every picture needs never gets ready, the page is told after a minute', async () => {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer, (name) => name.includes('plateFeather'));
  const told: string[] = [];
  const engine = new Engine(canvas, renderer, { start: 0, quality: 'high', onFail: (reason) => told.push(reason) });
  await pass(frame, 58_000);
  assert.deepEqual(told, []);
  await pass(frame, 5000);
  assert.equal(told.length, 1);
  assert.match(told[0], /cannot be drawn/);
  assert.deepEqual(card.early, []);
  engine.dispose();
});

test('while shaders are built a slow pace costs no pixels; later on it does', async () => {
  const { canvas, renderer, frame } = testPage();
  slow(renderer);
  const widths: number[] = [];
  Object.assign(renderer, { setSize: (width: number) => { widths.push(width); } });
  const engine = new Engine(canvas, renderer, { start: 0 });
  let building = 0;
  const each = (): void => { if (isBusy(renderer, now)) building += 1; };
  for (const goal of [1, 2, 3]) {
    void engine.flyTo(goal, { seconds: 1.4 });
    await pass(frame, 1400, each, 40);
  }
  assert.ok(building > 90, `built in ${building} of 105 pictures only, so this shows nothing`);
  assert.deepEqual(widths, [900]);
  await pass(frame, 6000);
  for (const goal of [2, 3, 2, 3]) {
    void engine.flyTo(goal, { seconds: 2 });
    await pass(frame, 2000, undefined, 40);
  }
  assert.ok(Math.min(...widths) < 900, 'the pace never counts');
  engine.dispose();
});

test('every new shader is used once out of sight before it is needed, and those of a level each in a picture of its own', async () => {
  // Both shaders of the level are ready at the same time.
  sideBySide = true;
  const { canvas, renderer, frame } = appleCard();
  const card = slow(renderer);
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high' });
  const missing = new Set<string>();
  await pass(frame, 6000, () => {
    for (const name of card.drawn) if (!card.firsts.some((first) => first.name === name)) missing.add(name.slice(0, 200));
  }, 80);
  assert.ok(card.drawn.has('city') && card.drawn.has('life of city'));
  // The last step goes to the canvas itself, which has no such rehearsal.
  assert.deepEqual([...missing].filter((name) => !name.includes('SMAANeighborhoodBlendingPS')), []);
  const level = card.firsts.filter(({ name }) => ['city', 'more of city'].includes(name));
  assert.equal(level.length, 2);
  assert.notEqual(level[0].at, level[1].at, 'both in one picture');
  assert.deepEqual(level.map(({ samples }) => samples), [4, 4], 'not the kind of target a level is drawn into');
  assert.deepEqual(card.early, []);
  engine.dispose();
});

test('shaders the card knows already cost a level no picture', async () => {
  takes = 5;
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high' });
  await pass(frame, 3000);
  const level = card.firsts.filter(({ name }) => ['city', 'more of city'].includes(name));
  assert.equal(level.length, 2);
  assert.equal(level[0].at, level[1].at);
  engine.dispose();
});

test('the textures of a level go to the card while its shaders are built', async () => {
  takes = 500;
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer);
  const sent: { at: number; handed: number }[] = [];
  Object.assign(renderer, { initTexture: () => { sent.push({ at: now, handed: card.handed.indexOf('more of city') }); } });
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high' });
  await pass(frame, 9000);
  assert.ok(card.drawn.has('city'));
  assert.ok(sent.length > 0);
  assert.equal(sent[0].handed, -1, 'they waited for the shaders');
  engine.dispose();
});

test('on an Apple card four are built at once, and the levels are there sooner', async () => {
  sideBySide = true;
  const there: number[] = [];
  for (const most of [1, 4]) {
    const { canvas, renderer, frame } = most > 1 ? appleCard() : testPage();
    const card = slow(renderer);
    const engine = new Engine(canvas, renderer, { start: 1, quality: 'high' });
    const begun = now;
    while (!card.drawn.has('city') && now < begun + 9000) await pass(frame, 20);
    there.push(now - begun);
    await pass(frame, 5000);
    assert.equal(Math.max(...card.together), most);
    assert.deepEqual(card.early, []);
    engine.dispose();
    await pass(frame, 1000);
  }
  assert.ok(there[1] < there[0] * 0.6, `the level was there after ${there.join(' and ')} milliseconds`);
});

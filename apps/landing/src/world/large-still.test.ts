/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The large still of a stop comes as soon as the files of its level are here, and not only when the level is. */
import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { Texture } from 'three';
import type { Quality } from './contract.js';
import { STOPS } from './journey.js';
import { testPage } from './test-page.js';
import type { Streamer } from './streamer.js';
import { driver, Engine, FILES, pass, slow } from './test/slow.js';

const save = (saveData: boolean | undefined): void => { Object.defineProperty(navigator, 'connection', { value: saveData === undefined ? undefined : { saveData }, configurable: true }); };
afterEach(() => save(undefined));
const { Plates } = await import('./plates.js');

/** What was written down as a warning. */
const said = (): string[] => Reflect.get(console.warn, 'mock').calls.map((call: { arguments: unknown[] }) => String(call.arguments));

interface Asked { stop: string; file: string; at: number; signal: AbortSignal | null | undefined }
/** A page on a slow card whose large stills take this long to arrive, and what was asked for of them. */
function start(at: number, { takes = 10, never = (_name: string): boolean => false, quality = 'high' as Quality, reducedMotion = false } = {}) {
  const large: Asked[] = [];
  const small: string[] = [];
  globalThis.fetch = async (url, init) => {
    const [stop, file] = String(url).split('/').slice(-2);
    if (file === 'plate.avif' || file === 'plate-p.avif') {
      large.push({ stop, file, at: driver.now, signal: init?.signal });
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, takes);
        init?.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(init.signal?.reason); });
      });
    }
    if (file === 'plate-s.avif') small.push(stop);
    return new Response('a still');
  };
  const { canvas, renderer, frame } = testPage();
  slow(renderer, never);
  const engine = new Engine(canvas, renderer, { start: at, quality, reducedMotion });
  const of = (index: number): Asked[] => large.filter(({ stop }) => stop === STOPS[index].id);
  /** When something came true for the first time. */
  const until = async (what: () => boolean, most = 60_000): Promise<number> => {
    const end = driver.now + most;
    while (!what() && driver.now < end) await pass(frame, 20);
    assert.ok(what(), 'it never came true');
    return driver.now;
  };
  return { engine, frame, large, small, of, until };
}

test('it is asked for once the files of the level are here, while its shaders are built, and only once', async () => {
  driver.takes = 1500;
  FILES.set(STOPS[1].id, 6000);
  const { engine, frame, of, until } = start(1);
  const asked = await until(() => of(1).length > 0);
  assert.ok(asked - 1000 >= 6000, 'it takes the line from the files of the level');
  const live = await until(() => engine.state.ready);
  assert.ok(live - asked > 2000, `asked for at ${asked}, the level was there at ${live}`);
  await pass(frame, 5000);
  assert.equal(of(1).length, 1);
  assert.equal(engine.state.resting, true);
  engine.dispose();
});

test('the level that becomes live while its large still is on the way does not ask for it again', async () => {
  driver.takes = 300;
  const { engine, frame, of, until } = start(1, { takes: 4000, reducedMotion: true });
  await until(() => of(1).length > 0);
  await until(() => engine.state.ready);
  assert.equal(engine.state.resting, false);
  await until(() => engine.state.resting);
  await pass(frame, 2000);
  assert.deepEqual(of(1).map(({ signal }) => signal?.aborted), [false]);
  engine.dispose();
});

test('on a flight it is that of the goal, and none of the stops on the way', async () => {
  driver.takes = 1500;
  const { engine, large, of, until } = start(1);
  await until(() => engine.state.resting);
  large.length = 0;
  void engine.flyTo(5, { seconds: 8 });
  await until(() => of(5).length > 0);
  assert.ok(engine.state.stop !== 5, 'the goal was reached by then');
  await until(() => engine.state.stop === 5 && engine.state.ready);
  assert.deepEqual(large.map(({ stop }) => stop), [STOPS[5].id]);
  engine.dispose();
});

test('who does not stay at a stop asks for none', async () => {
  driver.takes = 1500;
  const { engine, frame, large } = start(1);
  engine.setPosition(1.3);
  await pass(frame, 8000);
  assert.deepEqual([engine.state.stop, engine.state.ready, large.length], [1, false, 0]);
  engine.dispose();
});

test('whoever leaves lets go of it, and gets it when coming back', async () => {
  driver.takes = 1500;
  const { engine, frame, of, until } = start(1, { takes: 60_000 });
  await until(() => of(1).length === 1);
  engine.setPosition(6);
  await pass(frame, 40);
  assert.equal(of(1)[0].signal?.aborted, true, 'it goes on for nobody');
  await pass(frame, 40);
  assert.ok(!said().some((line) => line.includes('plate')), 'nothing went wrong, it was given up');
  engine.setPosition(1);
  await until(() => of(1).length === 2);
  assert.equal(of(1)[1].signal?.aborted, false);
  engine.dispose();
  // What the driver has in hand is waited for, then all goes at once.
  await pass(frame, 5000);
  assert.equal(of(1)[1].signal?.aborted, true, 'the page is closed');
});

test('where data is saved there is none, not even at rest, and the page waits for nothing', async () => {
  save(true);
  const { engine, frame, large, until } = start(1);
  await until(() => engine.state.ready);
  await pass(frame, 6000);
  assert.deepEqual([large.length, engine.state.resting], [0, false]);
  let frames = 0;
  const { canvas, renderer, frame: still } = testPage();
  slow(renderer);
  const calm = new Engine(canvas, renderer, { start: 1, quality: 'high', reducedMotion: true });
  await pass(still, 20_000);
  await pass(() => { if (still()) frames += 1; }, 3000);
  assert.equal(frames, 0, 'it draws on for a still that never comes');
  assert.equal(large.length, 0);
  for (const one of [engine, calm]) one.dispose();
});

test('a slow machine, whose large still is the small one, asks for nothing more', async () => {
  driver.takes = 1500;
  const { engine, frame, large, small } = start(1, { quality: 'low', never: (name) => name === STOPS[1].id });
  await pass(frame, 20_000);
  assert.deepEqual([large.length, small.filter((stop) => stop === STOPS[1].id).length], [0, 1]);
  engine.dispose();
});

/** The stills alone, at a stop whose files are here and whose level never comes. */
async function stills(): Promise<{ plates: InstanceType<typeof Plates>; at(stop: number): Promise<void> }> {
  const plates = new Plates('high', () => undefined);
  const streamer = { isReal: () => false, isLost: () => false, layer: () => null, hasFiles: () => true } as unknown as Streamer;
  return { plates, at: async (stop) => { for (let i = 0; i < 4; i += 1) { plates.plan(stop, streamer, 1); await pass(() => undefined, 40); } } };
}

test('a phone that is turned while it is on its way gets the other one, and the first when it is turned back', async () => {
  const { engine, large, of } = start(1, { takes: 60_000 });
  engine.dispose();
  large.length = 0;
  const { plates, at } = await stills();
  plates.aspect = 0.5;
  await at(1);
  plates.aspect = 1.6;
  await at(1);
  assert.deepEqual(of(1).map(({ file }) => file), ['plate-p.avif', 'plate.avif']);
  plates.aspect = 0.5;
  await at(1);
  assert.deepEqual(of(1).map(({ file, signal }) => [file, signal?.aborted]), [['plate-p.avif', true], ['plate.avif', true], ['plate-p.avif', false]]);
  await at(6);
  assert.deepEqual(of(1).map(({ signal }) => signal?.aborted), [true, true, true], 'one goes on for nobody');
  await at(1);
  assert.equal(of(1).length, 4, 'the one that was given up is never asked for again');
  plates.dispose();
});

test('one large still is kept, also from stops whose levels never came', async () => {
  const { engine } = start(1);
  engine.dispose();
  const { plates, at } = await stills();
  await at(1);
  assert.equal(plates.hasFull(1), true);
  await at(4);
  assert.deepEqual([plates.hasFull(1), plates.hasFull(4)], [false, true]);
  plates.dispose();
});

test('nine flights in a row, none of which lets the picture come to rest, leave one large still and never more than two', async () => {
  const held = new Set<Texture>();
  const free = Texture.prototype.dispose;
  mock.method(Texture.prototype, 'dispose', function dispose(this: Texture) { held.delete(this); free.call(this); });
  const { engine, frame, large, until } = start(0);
  const plates = (): InstanceType<typeof Plates> => Reflect.get(engine, 'parts').plates;
  let most = 0;
  const count = (): void => {
    for (let stop = 0; stop < STOPS.length; stop += 1) if (plates().hasFull(stop)) held.add(plates().get(stop) as Texture);
    most = Math.max(most, held.size);
  };
  await until(() => engine.state.resting);
  driver.takes = 3500;
  for (let stop = 1; stop <= 9; stop += 1) {
    void engine.flyTo(stop, { way: 'deeper' });
    await pass(() => { frame(); count(); }, 2100);
  }
  assert.ok(large.length > 5, 'the flights asked for too few to tell');
  assert.deepEqual([held.size <= 1, most <= 2], [true, true], `${held.size} are left, and there were ${most} at once`);
  engine.dispose();
  await pass(frame, 5000);
  assert.equal(held.size, 0, 'some are never freed');
});

test('on a slow machine it comes at rest and not before, also where data is saved, and stays when the visitor goes on', async () => {
  save(true);
  start(1).engine.dispose();
  const plates = new Plates('low', () => undefined);
  let real = false;
  // The level was there before any still.
  const streamer = { isReal: () => real, isLost: () => false, layer: () => ({ level: {} }), hasFiles: () => true } as unknown as Streamer;
  for (const aspect of [1.6, 0.5]) {
    plates.aspect = aspect;
    real = false;
    await pass(() => plates.plan(1, streamer, 1), 200);
    assert.equal(plates.hasFull(1), false, `${aspect} wide, before the level`);
    real = true;
    await pass(() => plates.plan(1, streamer, 1), 200);
    assert.equal(plates.hasFull(1), true, `${aspect} wide`);
  }
  const still = plates.get(1);
  await pass(() => plates.plan(6, streamer, 1), 200);
  assert.ok(plates.get(1) === still, 'a small one was let go of like a large one');
  plates.dispose();
});

test('the small ones come two at a time, and all of them come', async () => {
  testPage();
  let [now, most] = [0, 0];
  const files = new Set<string>();
  globalThis.fetch = async (url) => {
    files.add(String(url));
    most = Math.max(most, now += 1);
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    now -= 1;
    return new Response('a still');
  };
  const plates = new Plates('low', () => undefined);
  const streamer = { isReal: () => true, isLost: () => false, layer: () => null, hasFiles: () => true } as unknown as Streamer;
  await pass(() => plates.plan(1, streamer, 1), 10_000);
  assert.deepEqual([most, files.size], [2, STOPS.length]);
  plates.dispose();
});

/** A page whose stills take as long as this says, and which of them the last picture is made of. */
function each(at: number, takes: (file: string) => number, late: string[]) {
  driver.takes = 50;
  driver.fades = true;
  const { canvas, renderer, frame } = testPage();
  slow(renderer, (name) => (late.includes(name) ? 11_000 : 0));
  globalThis.fetch = async (url) => {
    const file = String(url).split('/').slice(-2).join('/');
    await new Promise((resolve) => { setTimeout(resolve, takes(file)); });
    return new Response(null, { headers: { 'content-type': file } });
  };
  mock.method(globalThis, 'createImageBitmap', async ({ type }: Blob) => ({ type, width: type.includes('-p') ? 8 : 16, height: type.includes('-p') ? 10 : 9 }));
  const engine = new Engine(canvas, renderer, { start: at, quality: 'high' });
  const { finishQuad } = Reflect.get(engine, 'parts').pipeline as { finishQuad: { uniforms: Record<string, { value: Texture | null }> } };
  const seen = (): string[] => [finishQuad.uniforms.plateA, finishQuad.uniforms.plateB].flatMap(({ value }) => (value ? [Reflect.get(value.image as object, 'type') as string] : []));
  return { engine, canvas, frame, seen };
}

test('a flight ends on the still of its goal, also while a large one and a small one are slow', async () => {
  for (const { id } of STOPS) if (id !== STOPS[1].id && id !== STOPS[5].id) FILES.set(id, 20_000);
  const slowly = (file: string): boolean => file === `${STOPS[2].id}/plate-s.avif` || !file.endsWith('-s.avif');
  const { engine, frame, seen } = each(1, (file) => (slowly(file) ? 10_000 : 80), [STOPS[1].id, STOPS[5].id]);
  await pass(frame, 1000);
  void engine.flyTo(5);
  await pass(frame, 5000);
  assert.deepEqual([engine.state.stop, engine.state.flying, engine.state.ready], [5, false, false]);
  assert.deepEqual(seen(), [`${STOPS[5].id}/plate-s.avif`]);
  engine.dispose();
  await pass(frame, 15_000);
});

test('a screen that is turned shows its own still soon, also while the large one is slow', async () => {
  FILES.set(STOPS[3].id, 25_000);
  const takes: Record<string, number> = { [`${STOPS[1].id}/plate-s.avif`]: 1200, [`${STOPS[2].id}/plate-s.avif`]: 80, [`${STOPS[2].id}/plate.avif`]: 60 };
  const { engine, canvas, frame, seen } = each(2, (file) => takes[file] ?? (file.endsWith('-p-s.avif') ? 80 : 10_000), [STOPS[2].id]);
  await pass(frame, 1000);
  assert.deepEqual(seen(), [`${STOPS[2].id}/plate.avif`]);
  Object.assign(canvas, { clientWidth: canvas.clientHeight, clientHeight: canvas.clientWidth });
  Reflect.get(engine, 'invalidate')();
  await pass(frame, 1000);
  assert.deepEqual(seen(), [`${STOPS[2].id}/plate-p-s.avif`]);
  engine.dispose();
  await pass(frame, 15_000);
});

test('whoever leaves while others are fetched in advance finds the still of the next place', async () => {
  for (const { id } of STOPS) if (id !== STOPS[1].id && id !== STOPS[2].id) FILES.set(id, 15_000);
  const slowly = [STOPS[3].id, STOPS[4].id].map((id) => `${id}/plate-s.avif`);
  const { engine, frame, seen } = each(1, (file) => (slowly.includes(file) ? 9000 : file === `${STOPS[1].id}/plate.avif` ? 1800 : 80), []);
  await pass(frame, 1400);
  assert.equal(engine.state.ready, true);
  void engine.flyTo(7);
  await pass(frame, 5000);
  assert.deepEqual([engine.state.stop, engine.state.flying, engine.state.ready], [7, false, false]);
  assert.deepEqual(seen(), [`${STOPS[7].id}/plate-s.avif`]);
  engine.dispose();
  await pass(frame, 17_000);
});

test('the still of the place waits for no other: the last one asked for makes room, but none of the neighbours', async () => {
  testPage();
  const asked: { stop: number; signal?: AbortSignal | null }[] = [];
  globalThis.fetch = (url, init) => {
    asked.push({ stop: STOPS.findIndex(({ id }) => String(url).includes(`/${id}/`)), signal: init?.signal });
    return new Promise((_, reject) => { init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)); });
  };
  const plates = new Plates('high', () => undefined);
  const streamer = { isReal: () => false, isLost: () => false, layer: () => null, hasFiles: () => false } as unknown as Streamer;
  const coming = async (stop: number): Promise<number[]> => {
    await pass(() => plates.plan(stop, streamer, 1), 200);
    return asked.filter(({ signal }) => !signal?.aborted).map((one) => one.stop);
  };
  assert.deepEqual(await coming(1), [1, 2]);
  assert.deepEqual(await coming(3), [2, 3], 'the neighbour has to stay');
  assert.deepEqual(await coming(7), [2, 7], 'the last one asked for has the longest way to go');
  assert.deepEqual(await coming(8), [7, 8]);
  assert.equal(asked.length, 5, 'one is asked for again and again');
  plates.dispose();
});

test('a still that could not be had is asked for again after a quarter of a minute, and not before', async () => {
  testPage();
  const at: number[] = [];
  globalThis.fetch = async (url) => {
    if (!String(url).endsWith('/plate.avif')) return new Response('a still');
    at.push(driver.now);
    return new Response('', { status: at.length === 1 ? 404 : 200 });
  };
  const plates = new Plates('high', () => undefined);
  const streamer = { isReal: () => true, isLost: () => false, layer: () => null, hasFiles: () => true } as unknown as Streamer;
  await pass(() => plates.plan(1, streamer, 1), 20_000);
  assert.equal(at.length, 2);
  assert.ok(at[1] - at[0] >= 15_000, `again after ${at[1] - at[0]} milliseconds`);
  assert.ok(plates.hasFull(1));
  plates.dispose();
});

test('on a slow machine the one file that serves as both is asked for once', async () => {
  const { engine, frame, large, small, until } = start(1, { quality: 'low' });
  await until(() => engine.state.resting);
  await pass(frame, 10_000);
  assert.deepEqual([large.length, small.length], [0, STOPS.length]);
  assert.equal(new Set(small).size, small.length, small.join());
  engine.dispose();
});

test('a still that is on screen stays until another picture is drawn, also when only what lies over it is drawn anew', async () => {
  for (const { id } of STOPS) if (id !== STOPS[2].id) FILES.set(id, 20_000);
  const { canvas, renderer, frame } = testPage();
  slow(renderer);
  let slowly = false;
  globalThis.fetch = async (url) => {
    if (slowly || !String(url).includes(`/${STOPS[2].id}/`)) await new Promise((resolve) => { setTimeout(resolve, 9000); });
    return new Response('a still');
  };
  const gone = new Set<unknown>();
  const free = Texture.prototype.dispose;
  mock.method(Texture.prototype, 'dispose', function dispose(this: Texture) { gone.add(this); free.call(this); });
  let [drawn, bad] = [0, 0];
  const draw = renderer.render.bind(renderer);
  renderer.render = (scene, camera) => {
    scene.traverse((object) => {
      for (const { value } of Object.values(Reflect.get(Reflect.get(object, 'material') ?? {}, 'uniforms') ?? {}) as { value: unknown }[]) {
        if (!(value instanceof Texture)) continue;
        drawn += 1;
        if (gone.has(value)) bad += 1;
      }
    });
    draw(scene, camera);
  };
  const engine = new Engine(canvas, renderer, { start: 2, quality: 'high' });
  const plates = Reflect.get(engine, 'parts').plates as InstanceType<typeof Plates>;
  await pass(frame, 7000);
  assert.equal(engine.state.resting, true);
  const still = plates.get(2);
  slowly = true;
  // Nothing of that place is here yet, so the last picture stays on the canvas, and with it that still.
  engine.setPosition(6);
  drawn = 0;
  await pass(frame, 3000);
  assert.ok(drawn > 0, 'nothing was drawn anew, so this tells nothing');
  assert.equal(bad, 0, 'a still that was freed is drawn again');
  await pass(frame, 30_000);
  assert.equal(engine.state.resting, true);
  assert.deepEqual([gone.has(still), plates.hasFull(6), bad], [true, true, 0], 'it is let go of once the next picture is there');
  engine.dispose();
  await pass(frame, 5000);
});

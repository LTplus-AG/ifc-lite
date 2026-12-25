/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The large still of a stop comes as soon as the files of its level are here, and not only when the level is. */
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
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
  await at(6);
  assert.deepEqual(of(1).map(({ signal }) => signal?.aborted), [true, true]);
  plates.aspect = 0.5;
  await at(1);
  assert.equal(of(1).length, 3, 'the one that was given up is never asked for again');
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

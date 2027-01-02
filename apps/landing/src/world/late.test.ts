/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What is given up, and what is told about it: a shader that does not get ready in time, and a page that is closed. */
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { STOPS } from './journey.js';
import { opening, whileOpen } from './state.js';
import { testPage } from './test-page.js';
import { asked, driver, Engine, FILES, GONE, PAINTS, pass, slow } from './test/slow.js';

test('a level that waits for a shader of its own while it loads is given up after a minute, not after three', async () => {
  const { id } = STOPS[1];
  PAINTS.add(id);
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer, (name) => name === `paint of ${id}`);
  const lost: { stop: number; at: number }[] = [];
  const begun = driver.now;
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high', onLost: (stop) => lost.push({ stop, at: driver.now - begun }) });
  await pass(frame, 240_000, undefined, 100);
  assert.deepEqual(lost.map(({ stop }) => stop), [1]);
  assert.ok(lost[0].at > 59_000 && lost[0].at < 75_000, `it was given up after ${lost[0].at} milliseconds`);
  assert.deepEqual([asked.filter((name) => name === id).length, card.handed.filter((name) => name === `paint of ${id}`).length], [1, 1], 'it was tried again');
  engine.dispose();
  await pass(frame, 500);
});

test('a page that is closed while its shaders are built tells nobody that something failed', async () => {
  // Whatever is in the line at that moment: what every picture needs, a level, what moves on it, or its lines.
  for (const mode of ['render', 'mesh'] as const) {
    for (let after = 240; after < 12_000; after += 120) {
      driver.takes = 500;
      const { canvas, renderer, frame } = testPage();
      slow(renderer);
      const told: string[] = [];
      const warned = mock.method(console, 'warn', (...said: unknown[]) => told.push(said.join(' ')));
      const engine = new Engine(canvas, renderer, { start: 1, quality: 'high', onFail: (reason) => told.push(reason), onLost: (stop) => told.push(`lost ${stop}`) });
      engine.setMode(mode);
      await pass(frame, after);
      engine.dispose();
      await pass(frame, 1000);
      assert.deepEqual(told, [], `closed after ${after} milliseconds, ${mode}`);
      warned.mock.restore();
    }
  }
});

test('a page that is closed while a shader hangs hears nothing of it later, and nothing more is begun for it', async () => {
  const { id } = STOPS[1];
  // The level comes only after the page was closed, and has shaders of its own while it loads.
  FILES.set(id, 300);
  PAINTS.add(id);
  for (const after of [100, 15_000]) for (const never of ['plateFeather', id]) {
    asked.length = 0;
    const { canvas, renderer, frame } = testPage();
    const card = slow(renderer, (name) => name.includes(never));
    const told: string[] = [];
    const warned = mock.method(console, 'warn', (...said: unknown[]) => told.push(said.join(' ')));
    const engine = new Engine(canvas, renderer, { start: 1, quality: 'high', onFail: (reason) => told.push(reason), onLost: (stop) => told.push(`lost ${stop}`), onFrame: () => told.push('a picture') });
    await pass(frame, after);
    assert.ok(asked.includes(id));
    const freed = mock.method(renderer, 'dispose');
    const handed = card.handed.length;
    told.length = 0;
    engine.dispose();
    await pass(frame, 40_000, undefined, 40);
    if (after > 1000) assert.equal(freed.mock.callCount(), 0, 'the shader that hangs is still being built');
    await pass(frame, 40_000, undefined, 40);
    const name = `closed after ${after} milliseconds, ${never} hangs`;
    assert.deepEqual([told, card.handed.slice(handed), freed.mock.callCount()], [[], [], 1], name);
    warned.mock.restore();
  }
});

test('a page that is closed hears nothing at all any more, whatever still comes in and whatever it asks for', async () => {
  // Its level is not on the server, and that is known only after the page was closed, while a shader still hangs.
  FILES.set(STOPS[1].id, 1000);
  GONE.add(STOPS[1].id);
  const { canvas, renderer, frame } = testPage();
  slow(renderer, (name) => name.includes('plateFeather'));
  const told: string[] = [];
  const say = (what: string) => (): void => { told.push(what); };
  const engine = new Engine(canvas, renderer, { start: 1, quality: 'high', onFrame: say('frame'), onHover: say('hover'), onLost: say('lost'), onFail: say('fail') });
  await pass(frame, 200);
  engine.dispose();
  told.length = 0;
  const before = [...asked];
  assert.ok(before.includes(STOPS[1].id));
  engine.setCovered(false);
  engine.setPosition(3);
  assert.equal(frame(), false, 'it goes on drawing');
  await pass(frame, 5000);
  assert.deepEqual([told, asked], [[], before]);
  // A page that stood still when it was closed does not wake up either.
  const other = testPage();
  slow(other.renderer);
  const still = new Engine(other.canvas, other.renderer, { start: 2, quality: 'high' });
  await pass(other.frame, 12_000);
  assert.equal(other.frame(), false, 'it never came to rest, so this shows nothing');
  still.dispose();
  still.setCovered(false);
  still.setMode('drawing');
  assert.equal(other.frame(), false, 'it wakes up');
});

test('every callback of the engine is behind the same door', () => {
  const closed = new AbortController();
  const told: string[] = [];
  const say = (what: string) => (): void => { told.push(what); };
  const { onFrame, onHover, onLost, onFail, start } = whileOpen(closed.signal, { onFrame: say('frame'), onHover: say('hover'), onLost: say('lost'), onFail: say('fail'), start: 4 });
  const all = (): void => { onFrame?.(opening(0, 'low')); onHover?.(null, null); onLost?.(1); onFail?.(''); };
  all();
  assert.deepEqual([told, start], [['frame', 'hover', 'lost', 'fail'], 4]);
  closed.abort();
  all();
  assert.equal(told.length, 4);
  assert.equal(whileOpen(closed.signal, {}).onHover, undefined, 'it would look under the pointer for nobody');
});

test('a stop whose level could not be had says so in the last picture, until the network is back and it is tried again', async () => {
  const { id } = STOPS[2];
  const { canvas, renderer, frame } = testPage();
  slow(renderer, (name) => name === id);
  const told: string[] = [];
  const engine = new Engine(canvas, renderer, { start: 2, quality: 'high', onFrame: ({ ready, coming }) => told.push(`${ready ? 'ready' : 'not ready'}${coming ? ', coming' : ''}`) });
  await pass(frame, 5000);
  assert.equal(told.at(-1), 'not ready, coming');
  await pass(frame, 75_000);
  assert.equal(told.at(-1), 'not ready');
  dispatchEvent(new Event('online'));
  await pass(frame, 5000);
  assert.equal(told.at(-1), 'not ready, coming');
  engine.dispose();
  await pass(frame, 500);
});

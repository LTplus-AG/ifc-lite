/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The title block says what is still coming, with the whole engine behind it. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Coming } from '../ui/coming.js';
import { STOPS } from './journey.js';
import { testPage } from './test-page.js';
import { driver, Engine, FILES, pass, slow } from './test/slow.js';

/** A page whose lines are never ready for a level of another shape: stop 2 is one, the others are not. */
function start(at: number) {
  const { canvas, renderer, frame } = testPage();
  const card = slow(renderer, (name, attributes) => name === 'MeshBasicMaterial' && !attributes.includes('uv'));
  const seen: { mode: string | null; at: number; flies: boolean }[] = [];
  const coming = new Coming((mode) => seen.push({ mode, at: driver.now, flies: Reflect.get(engine, 'flight') !== null }), () => undefined, () => 0);
  const engine = new Engine(canvas, renderer, { start: at, quality: 'high', onFrame: (state) => coming.frame(state) });
  return { engine, card, frame, seen, close: () => { coming.end(); engine.dispose(); } };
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
    for (; !first; await pass(frame, 20)) if (engine.state.scaleDenominator !== 1 && Reflect.get(engine, 'opened')) first = driver.now;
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

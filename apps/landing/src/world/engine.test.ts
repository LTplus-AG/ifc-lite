/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { LostFile } from './again.js';
import { STOPS } from './journey.js';
import { testPage, withoutVite } from './test-page.js';

const asked: string[] = [];
const lose = (name: string): never => {
  asked.push(name);
  throw new LostFile(name);
};
withoutVite(STOPS.map(({ id }) => `${id}/plate.avif`), Object.fromEntries(STOPS.map(({ id }) => [id, async () => lose(`level ${id}`)])));
const noStills: typeof fetch = async (url) => lose(`still ${String(url).split('/').at(-2)}`);
beforeEach(() => { globalThis.fetch = noStills; });
afterEach(() => assert.deepEqual(errors.mock.calls.map((call) => String(call.arguments)).filter((said) => said.includes('a frame broke')), []));
// A still that did not come is asked for again after a while by itself. Here time stands still.
mock.timers.enable({ apis: ['setTimeout'] });
mock.method(console, 'warn', () => undefined);
const errors = mock.method(console, 'error', () => undefined);
const { Engine } = await import('./engine.js');
const { Parts } = await import('./parts.js');

/** Lets some frames pass, with whatever is loading in between. */
async function run(frame: () => void): Promise<string[]> {
  const before = asked.length;
  for (let i = 0; i < 40; i += 1) {
    frame();
    await new Promise((resolve) => { setImmediate(resolve); });
  }
  return asked.slice(before).sort();
}

test('levels and stills that did not come are asked for again when the network is back, also where the visitor stands', async () => {
  const { canvas, renderer, frame } = testPage();
  const engine = new Engine(canvas, renderer, { start: 1, reducedMotion: true });
  const first = await run(frame);
  assert.ok(first.includes('level city') && first.includes('still city'), first.join());
  assert.deepEqual(await run(frame), [], 'without a sign from the network nothing is asked for twice');
  dispatchEvent(new Event('online'));
  assert.deepEqual(await run(frame), first);
  engine.dispose();
});

test('with reduced motion the page hears of the new stop at once, not with the next frame', () => {
  const { canvas, renderer } = testPage();
  const engine = new Engine(canvas, renderer, { start: 0, reducedMotion: true });
  void engine.flyTo(6);
  assert.equal(engine.state.stop, 6);
  engine.dispose();
});

test('after the card was away the still of the page stands in until there is a picture, not only until the card is back', async () => {
  const { canvas, renderer, frame } = testPage();
  const lost = mock.method(canvas, 'toggleAttribute');
  const engine = new Engine(canvas, renderer, { start: 1, reducedMotion: true, quality: 'low' });
  await run(frame);
  canvas.dispatchEvent(new Event('webglcontextlost'));
  canvas.dispatchEvent(new Event('webglcontextrestored'));
  await run(frame);
  assert.deepEqual(lost.mock.calls.map((call) => call.arguments), [['data-lost', true]], 'nothing has come yet, so nothing was drawn');
  globalThis.fetch = async () => new Response('a still');
  dispatchEvent(new Event('online'));
  await run(frame);
  assert.deepEqual(lost.mock.calls.at(-1)?.arguments, ['data-lost', false]);
  engine.dispose();
});

test('levels go from the card before the targets they were built for', () => {
  const { renderer } = testPage();
  const parts = new Parts(renderer, { quality: 'high', files: 'high', calm: true, invalidate: () => undefined, onLost: () => undefined });
  const gone: string[] = [];
  for (const part of ['pipeline', 'plates', 'streamer'] as const) mock.method(parts[part], 'dispose', () => gone.push(part));
  parts.dispose();
  assert.deepEqual(gone, ['streamer', 'plates', 'pipeline']);
});

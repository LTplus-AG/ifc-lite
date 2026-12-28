/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BoxGeometry, Group, Mesh } from 'three';
import { testCard } from '../../test-card.js';
import { drawHeights } from './heights.js';

function country(): { root: Group; land: Mesh[] } {
  const land = [new Mesh(new BoxGeometry()), new Mesh(new BoxGeometry()), new Mesh(new BoxGeometry())];
  return { root: new Group().add(...land), land };
}

const targets = (held: () => string[]): string[] => held().filter((name) => name === 'target');

test('every piece of land is added to the ones before, also where the renderer clears before each draw', async () => {
  const { card, renderer, screen, held, done } = testCard();
  const { root, land } = country();
  const heights = await drawHeights(renderer, root, land, 24, 8, new AbortController().signal);
  assert.deepEqual(done.map(({ kind }) => kind), ['build', 'build', 'build', 'clear', 'draw', 'draw', 'draw']);
  assert.ok(done.slice(4).every(({ meshes }, i) => meshes.length === 1 && meshes[0].geometry === land[i].geometry), 'not one piece at a time');
  assert.ok(done.slice(4).every(({ autoClear }) => !autoClear), 'a piece wiped the ones before');
  assert.ok(done.every(({ into }) => into?.texture === heights.texture));
  assert.equal(card.autoClear, true, 'the renderer does not clear any more');
  assert.ok(card.getRenderTarget() === screen, 'the target before was not put back');
  assert.deepEqual([card.clearColour.getHex(), card.clearAlpha], [0x123456, 0.5], 'the clear colour before was not put back');
  heights.dispose();
  assert.deepEqual(targets(held), []);
});

test('nothing is drawn after the visitor has left, and the picture is freed', async () => {
  // 1, 2, 3: while the shaders are built. 5, 6, 7: in the pause after each piece.
  for (const last of [1, 2, 3, 5, 6, 7]) {
    const abort = new AbortController();
    const { renderer, held, done } = testCard((_, count) => { if (count === last) abort.abort(); });
    const { root, land } = country();
    await assert.rejects(drawHeights(renderer, root, land, 24, 8, abort.signal), { name: 'AbortError' });
    assert.equal(done.length, last, `drawn on after step ${last}`);
    assert.deepEqual(targets(held), [], `the picture stayed after step ${last}`);
  }
});

test('a draw that fails leaves the renderer as it was', async () => {
  const { card, renderer, screen, held } = testCard(({ kind }) => { if (kind === 'draw') throw new Error('no draw'); });
  const { root, land } = country();
  await assert.rejects(drawHeights(renderer, root, land, 24, 8, new AbortController().signal), /no draw/);
  assert.equal(card.autoClear, true);
  assert.ok(card.getRenderTarget() === screen, 'the target before was not put back');
  assert.deepEqual(targets(held), []);
});

test('a visitor who has left before gets nothing', async () => {
  const { renderer, held, done } = testCard();
  const { root, land } = country();
  await assert.rejects(drawHeights(renderer, root, land, 24, 8, AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(done.length + held().length, 0);
});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Material, WebGLCubeRenderTarget } from 'three';
import { testCard } from '../../test-card.js';
import { rehearse, surroundingsFor } from './metal.js';

/** The test card with what the filter asks of a renderer besides. Its context is lost by an event on `domElement`. */
function filtering(onWork?: Parameters<typeof testCard>[0]) {
  const made = testCard(onWork);
  const domElement = new EventTarget();
  Object.assign(made.renderer, { domElement, xr: { enabled: false }, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0, getContext: () => ({ isContextLost: () => false }) });
  return { ...made, domElement };
}
const room = new Uint16Array(128 * 64 * 3);

test('what the steel mirrors is made once per renderer, and anew after its context was lost', async () => {
  const { renderer, done, domElement } = filtering();
  const asked = surroundingsFor(renderer, room);
  assert.equal(surroundingsFor(renderer, room), asked, 'the second level asked before they were there, and they were made twice');
  const first = await asked;
  const work = done.length;
  assert.equal(await surroundingsFor(renderer, room), first, 'the second level has the same two pictures');
  assert.equal(done.length, work);
  domElement.dispatchEvent(new Event('webglcontextlost'));
  assert.notEqual(await surroundingsFor(renderer, room), first);
  assert.notEqual(await surroundingsFor(filtering().renderer, room), first);
});

test('when the filter fails half way the finished picture goes too, and the next level may try again', async () => {
  let broken = true;
  let draws = 0;
  const { renderer, held } = filtering(({ kind }) => { if (kind === 'draw' && broken && (draws += 1) > 60) throw new Error('no draw'); });
  await assert.rejects(surroundingsFor(renderer, room), /no draw/);
  assert.ok(draws > 42, 'the first of the two pictures was not complete');
  // three does not hand out the one it was filling, so that one is out of reach.
  assert.deepEqual(held(), ['target']);
  broken = false;
  await surroundingsFor(renderer, room);
});

test('every shader of the filter is built before the filter draws, for the targets it will draw into', async () => {
  const names = new Set<string>();
  const { renderer, done, held } = filtering(({ meshes }) => { for (const { material } of meshes) names.add((material as Material).name); });
  const rehearsal = await rehearse(renderer);
  assert.deepEqual([...new Set(done.map(({ kind }) => kind))], ['build'], 'the rehearsal drew something');
  assert.deepEqual([...names], ['PMREMEquirectangularToCubemap', 'PMREMGGXConvolution', 'PMREMGGXIntegration']);
  assert.ok(done.every(({ into }) => into instanceof WebGLCubeRenderTarget));
  assert.equal(renderer.xr.enabled, false);
  rehearsal.dispose();
  assert.deepEqual(held().filter((name) => name !== 'target'), [], 'a shader of the filter stayed on the card');
});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Material, WebGLCubeRenderTarget } from 'three';
import { testCard } from '../../test-card.js';
import { rehearse } from './metal.js';

test('every shader of the filter is built before the filter draws, for the targets it will draw into', async () => {
  const names = new Set<string>();
  const { renderer, done, held } = testCard(({ meshes }) => { for (const { material } of meshes) names.add((material as Material).name); });
  Object.assign(renderer, { xr: { enabled: false }, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0 });
  const rehearsal = await rehearse(renderer);
  assert.deepEqual([...new Set(done.map(({ kind }) => kind))], ['build'], 'the rehearsal drew something');
  assert.deepEqual([...names], ['PMREMEquirectangularToCubemap', 'PMREMGGXConvolution', 'PMREMGGXIntegration']);
  assert.ok(done.every(({ into }) => into instanceof WebGLCubeRenderTarget));
  assert.equal(renderer.xr.enabled, false);
  rehearsal.dispose();
  assert.deepEqual(held().filter((name) => name !== 'target'), [], 'a shader of the filter stayed on the card');
});

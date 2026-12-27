/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Mesh } from 'three';
import { buildSteps, rehearse } from './building.js';
import { makeTarget, Quad } from './quad.js';
import { testCard } from './test-card.js';

/** What decides which shader three takes for a mesh, as far as a pass can differ in it. */
const shaderOf = ({ geometry, material }: Mesh): unknown => ({ attributes: Object.keys(geometry.attributes).sort(), material });

test('a pass has the very shader built that it draws with later, for the same target', async () => {
  const { renderer, done, screen } = testCard();
  const [quad, target] = [new Quad('void main() {}', {}), makeTarget('picture')];
  await buildSteps(renderer, quad, rehearse(renderer, (stand) => quad.draw(stand, target)));
  assert.deepEqual(done.map(({ kind }) => kind), ['build'], 'nothing is drawn for it');
  assert.equal(renderer.getRenderTarget(), screen, 'the target before was not put back');
  quad.draw(renderer, target);
  const [built, drawn] = [done[0], done[done.length - 1]];
  assert.equal(drawn.kind, 'draw');
  assert.deepEqual(built.meshes.map(shaderOf), drawn.meshes.map(shaderOf));
  assert.equal(built.into, drawn.into);
});

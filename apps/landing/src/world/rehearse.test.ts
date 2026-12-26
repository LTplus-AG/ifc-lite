/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BoxGeometry, Color, DirectionalLight, Group, Mesh, MeshBasicMaterial, PerspectiveCamera, WebGLRenderTarget } from 'three';
import { build, rehearse } from './building.js';
import { LevelScene } from './scene.js';
import { testCard } from './test-card.js';
import { Wires } from './wires.js';

const thing = (visible: boolean): Mesh => Object.assign(new Mesh(new BoxGeometry(), new MeshBasicMaterial()), { visible });
const level = (...things: (Mesh | DirectionalLight)[]): LevelScene =>
  new LevelScene({ root: new Group().add(...things), look: { exposure: 1, background: new Color(0), ink: 'light' }, update: () => undefined, dispose: () => undefined });

test('the shaders of what is hidden are built with the others, those of its lines too', () => {
  const { renderer } = testCard();
  const [seen, hidden] = [thing(true), thing(false)];
  const layer = level(seen, hidden);
  const steps = rehearse(renderer, (card) => card.render(layer.scene, layer.camera));
  assert.deepEqual(steps.map(({ object, material }) => [object === seen || object === hidden, material === object.material]), [[true, true], [true, true]]);
  const lines = rehearse(renderer, (card) => new Wires().render(card, layer, 0)).filter(({ object }) => object === hidden);
  assert.equal(lines.length, 2, 'one for its faces, one for its lines');
  assert.ok(lines.every(({ material }) => material !== hidden.material));
  assert.equal(hidden.visible, false);
});

test('a shader is built for the light and the camera it will be drawn with', async () => {
  const { renderer } = testCard();
  const handed: unknown[][] = [];
  const target = new WebGLRenderTarget(4, 4);
  Object.assign(renderer, { compile: (...given: unknown[]) => { handed.push([...given, renderer.getRenderTarget()]); return new Set(); } });
  const one = thing(true);
  const { scene } = level(one, new DirectionalLight());
  const camera = new PerspectiveCamera();
  await build(renderer, scene, camera, target);
  assert.equal(handed.length, 1);
  assert.ok([one, camera, scene, target].every((part, n) => handed[0][n] === part));
});

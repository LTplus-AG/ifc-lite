/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { BoxGeometry, type Camera, Color, DirectionalLight, Group, Mesh, MeshBasicMaterial, type Object3D, PerspectiveCamera, Scene, WebGLRenderTarget } from 'three';
import { drawAlone, drawFirst } from './first-draw.js';
import { LevelScene } from './scene.js';
import { testCard } from './test-card.js';
import { warm } from './warm.js';

afterEach(() => mock.restoreAll());

const thing = (name: string): Mesh => Object.assign(new Mesh(new BoxGeometry(), new MeshBasicMaterial()), { name });

/** Writes down what the camera and the lamps see in every picture, and whether shadows may be drawn with it. */
function watched(fails = false) {
  const card = testCard();
  const seen: { meshes: string; materials: string; lamps: string; shadows: boolean; into: WebGLRenderTarget | null }[] = [];
  Object.assign(card.renderer, {
    render(scene: Object3D, camera: Camera) {
      const [meshes, materials, lamps]: [string[], string[], string[]] = [[], [], []];
      scene.traverseVisible((object) => {
        if (!object.layers.test(camera.layers)) return;
        if (object instanceof Mesh) {
          meshes.push(object.name);
          materials.push([object.material].flat().map(({ name }) => name).join('+'));
        }
        if (object instanceof DirectionalLight) lamps.push(object.name);
      });
      seen.push({ meshes: meshes.join(), materials: materials.join(), lamps: lamps.join(), shadows: card.renderer.shadowMap.autoUpdate, into: card.renderer.getRenderTarget() });
      if (fails && seen.at(-1)?.into?.width === 8) throw new Error('no picture');
    },
  });
  return { ...card, seen };
}

test('a thing is drawn alone, in the light of its scene, and everything is as before afterwards', () => {
  for (const fails of [false, true]) {
    const warned = mock.method(console, 'warn', () => undefined);
    const { renderer, screen, seen } = watched(fails);
    const [one, other, lamp] = [thing('one'), thing('other'), Object.assign(new DirectionalLight(), { name: 'sun' })];
    const camera = new PerspectiveCamera();
    const scene = new Scene().add(one, other, lamp);
    // Two materials on one thing, as glass or a house has: only the one whose shader is ready may be drawn.
    const [ready, late] = ['ready', 'late'].map((name) => new MeshBasicMaterial({ name }));
    const own = [late, ready];
    one.material = own;
    drawFirst(renderer, { object: one, material: ready, scene, camera, target: new WebGLRenderTarget(300, 200, { samples: 4 }) });
    assert.deepEqual(seen.map(({ meshes, materials, lamps, shadows }) => [meshes, materials, lamps, shadows]), [['one', 'ready', 'sun', false]]);
    assert.deepEqual([seen[0].into?.width, seen[0].into?.height, seen[0].into?.samples], [8, 8, 4]);
    assert.equal(warned.mock.callCount(), fails ? 1 : 0);
    assert.equal(renderer.getRenderTarget(), screen, 'the next picture goes to the wrong place');
    assert.equal(renderer.shadowMap.autoUpdate, true);
    assert.equal(one.material, own);
    assert.equal(one.frustumCulled, true);
    renderer.render(scene, camera);
    assert.deepEqual([seen[1].meshes, seen[1].materials], ['one,other', 'late+ready,']);
    // Only what is drawn next may be on the layer nobody sees.
    drawAlone(renderer, scene, camera, [other], new WebGLRenderTarget(300, 200));
    assert.equal(seen[2].meshes, 'other');
    mock.restoreAll();
  }
});

test('the few pixels it is drawn into go with the target they stand for', () => {
  const { renderer, held } = watched();
  const camera = new PerspectiveCamera();
  const one = thing('one');
  const target = new WebGLRenderTarget(300, 200);
  drawAlone(renderer, new Scene().add(one), camera, [one], target);
  assert.deepEqual(held(), ['target']);
  target.dispose();
  assert.deepEqual(held(), []);
});

test('a level gets its shadows last, with everything that throws one', () => {
  const root = new Group();
  for (let i = 0; i < 20; i += 1) root.add(thing(`${i}`));
  const lamp = new DirectionalLight();
  root.add(lamp);
  const pictures = (): { meshes: string; shadows: boolean }[] => {
    const { renderer, seen } = watched();
    const layer = new LevelScene({ root, look: { exposure: 1, background: new Color(0), ink: 'light', bloom: 0, focus: { distance: 1, strength: 0 } }, update: () => undefined, dispose: () => undefined });
    for (const _ of warm(renderer, layer, new WebGLRenderTarget(300, 200), { fresh: [], complete: true }));
    return seen;
  };
  assert.deepEqual(pictures().map(({ shadows }) => shadows), [false, false], 'nothing throws a shadow here');
  lamp.castShadow = true;
  const seen = pictures();
  assert.deepEqual(seen.map(({ shadows }) => shadows), [false, false, true]);
  assert.equal(seen[2].meshes.split(',').length, 20, 'something is missing in the shadow for good');
});

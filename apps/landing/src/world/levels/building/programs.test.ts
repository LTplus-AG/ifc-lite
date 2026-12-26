/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** House, garden and land are drawn at two stops. Each program for them costs the visitor a wait, so all of it shares six. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DoubleSide, Mesh, NormalBlending, type Object3D, ShaderMaterial } from 'three';
import type { LevelContext, LoadLevel } from '../../contract.js';
import { testCard } from '../../test-card.js';
import { contextFor } from '../../test/from-disk.js';
import { load as storey } from '../storey/index.js';
import { load as building } from './index.js';
import { EVERYWHERE, makeMotion, vertexMaterial } from './materials.js';

const BAKED = ['baked atlas', 'baked vertices', 'baked land', 'leaves', 'glass'];
type Dressed = Mesh<Mesh['geometry'], ShaderMaterial>;
const isBaked = (object: Object3D): object is Dressed =>
  object instanceof Mesh && object.material instanceof ShaderMaterial && BAKED.includes(object.material.name);

/** Every baked mesh of a level, also those that are not shown yet. */
async function baked(load: LoadLevel, quality: LevelContext['quality'], t = 0): Promise<Dressed[]> {
  const { root, update } = await load(contextFor(testCard().renderer, new AbortController().signal, undefined, quality));
  update({ t, time: 0, dt: 0, pointer: { x: 0, y: 0 }, mode: 'render', lap: 0 });
  const meshes: Dressed[] = [];
  root.traverse((object) => { if (isBaked(object)) meshes.push(object); });
  return meshes;
}

/** What three compares before it builds a program, as far as these materials and shapes can differ in it. */
const program = ({ geometry, material }: Dressed): string => JSON.stringify([
  material.vertexShader, material.fragmentShader, material.defines, material.side, material.alphaToCoverage, material.premultipliedAlpha, material.alphaTest, material.vertexColors,
  !material.transparent && material.blending === NormalBlending, Object.keys(geometry.attributes).filter((name) => /^(normal|color|uv[123])$/.test(name)).sort(),
]);

for (const quality of ['high', 'low'] as const) {
  test(`${quality}: house and garden of both stops are drawn with six programs`, async () => {
    const [here, next] = [await baked(building, quality), await baked(storey, quality)];
    const names = new Map([...here, ...next].map((mesh) => [program(mesh), `${mesh.material.name}${mesh.material.side === DoubleSide ? '' : ', one side'}`]));
    assert.deepEqual([...names.values()].sort(), ['baked atlas', 'baked atlas, one side', 'baked land', 'baked vertices, one side', 'glass', 'leaves']);
    const known = new Set(here.map(program));
    assert.deepEqual(next.filter((mesh) => !known.has(program(mesh))).map(({ name }) => name), [], 'the storey needs a program that the building has not built');
  });
}

test('a mesh tells the shared programs what it is', async () => {
  // On the way to the building, while its surroundings come in.
  const [here, next] = [await baked(building, 'high', -0.2), await baked(storey, 'high')];
  for (const { name, geometry, material: { uniforms } } of [...here, ...next].filter((mesh) => mesh.name)) {
    assert.equal(uniforms.parted.value, Number(geometry.hasAttribute('_part')), `${name}: storeys`);
    assert.equal(uniforms.haze.value, Number(name.startsWith('far-')), `${name}: haze`);
  }
  assert.ok(next.every(({ material }) => material.uniforms.spread.value === EVERYWHERE && material.uniforms.stands.value === 0), 'the garden of the storey comes in');
  // The garden of the building comes in from the house outwards; its ground fades, and what stands on it waits for its turn.
  const coming = here.filter(({ material }) => material.uniforms.spread.value !== EVERYWHERE);
  assert.deepEqual(new Set(coming.filter(({ material }) => !material.uniforms.stands.value).map(({ name }) => name)), new Set(['ground', 'far-land']));
});

test('without options a mesh is one whole that stands everywhere', () => {
  const { uniforms } = vertexMaterial(makeMotion(), 1);
  assert.deepEqual([uniforms.parted, uniforms.haze, uniforms.stands, uniforms.spread].map(({ value }) => value), [0, 0, 0, EVERYWHERE]);
});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Each program costs the visitor a wait. So what looks alike shares one, also across two stops, and here they are counted. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DoubleSide, Mesh, NormalBlending, type Object3D, ShaderMaterial } from 'three';
import type { LevelContext, LoadLevel } from '../contract.js';
import { testCard } from '../test-card.js';
import { contextFor } from '../test/from-disk.js';
import { load as building } from './building/index.js';
import { EVERYWHERE, makeMotion, vertexMaterial } from './building/materials.js';
import { load as city } from './city/index.js';
import { load as site } from './site/index.js';
import { load as storey } from './storey/index.js';

const BAKED = ['baked atlas', 'baked vertices', 'baked land', 'leaves', 'glass'];
type Dressed = Mesh<Mesh['geometry'], ShaderMaterial>;
const isDressed = (object: Object3D): object is Dressed => object instanceof Mesh && object.material instanceof ShaderMaterial;

/** Every mesh of a level whose material `wanted` asks for by its name, also those that are not shown yet, and those the level paints with for itself. */
async function meshesOf(load: LoadLevel, wanted: (material: string) => boolean, quality: LevelContext['quality'], t = 0): Promise<Dressed[]> {
  const { renderer, done } = testCard();
  const { root, update } = await load(contextFor(renderer, new AbortController().signal, undefined, quality));
  update({ t, time: 0, dt: 0, pointer: { x: 0, y: 0 }, mode: 'render', lap: 0 });
  const meshes: Object3D[] = done.flatMap((work) => work.meshes);
  root.traverse((object) => { meshes.push(object); });
  return meshes.filter(isDressed).filter(({ material }) => wanted(material.name));
}
const baked = (load: LoadLevel, quality: LevelContext['quality'], t?: number): Promise<Dressed[]> => meshesOf(load, (name) => BAKED.includes(name), quality, t);

/** What three compares before it builds a program, as far as these materials and shapes can differ in it. */
const program = ({ geometry, material }: Dressed): string => JSON.stringify([
  material.vertexShader, material.fragmentShader, material.defines, material.side, material.alphaToCoverage, material.premultipliedAlpha, material.alphaTest, material.vertexColors,
  !material.transparent && material.blending === NormalBlending, geometry.hasAttribute('normal'), material.vertexColors && geometry.hasAttribute('color') && geometry.getAttribute('color').itemSize === 4,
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

test('the land of all rings is drawn with one program, at the site and in the city', async () => {
  const isLand = (name: string): boolean => name.startsWith('land ');
  const land = [...await meshesOf(site, isLand, 'high'), ...await meshesOf(city, isLand, 'high')];
  assert.equal(new Set(land.map(program)).size, 1);
  // The peaks have a picture of their own spread.
  assert.deepEqual(land.map(({ material }) => [material.name, material.uniforms.focused.value]).filter(([, focused]) => focused), [['land alps', 1], ['land alps', 1]]);
});

test('all that stands in the city throws its shadow with one program, and the trees with a second', async () => {
  const casters = await meshesOf(city, (name) => name === 'sun caster', 'high');
  assert.ok(casters.length > 5);
  assert.equal(new Set(casters.map(program)).size, 2);
});

test('a mesh tells the shared programs what it is', async () => {
  // On the way to the building, while its surroundings come in.
  const [here, next] = [await baked(building, 'high', -0.2), await baked(storey, 'high')];
  for (const { name, geometry, material: { uniforms } } of [...here, ...next].filter((mesh) => mesh.name)) {
    assert.equal(uniforms.parted.value, Number(geometry.hasAttribute('_part')), `${name}: storeys`);
    assert.equal(uniforms.haze.value, Number(name.startsWith('far-')), `${name}: haze`);
  }
  assert.ok(next.every(({ material }) => material.uniforms.spread.value === EVERYWHERE && material.uniforms.stands.value === 0), 'the garden of the storey comes in');
  // The garden of the building comes in from the house outwards; its ground fades, and what stands on it waits for its turn.
  const [house, soil] = [['panes', 'shell', 'trim'], ['ground', 'far-land']];
  const named = here.filter(({ name }) => name);
  assert.ok([...house, ...soil].every((one) => named.some(({ name }) => name === one)) && named.length > 10, 'the files have other names now');
  for (const { name, material: { uniforms } } of named) {
    assert.equal(uniforms.spread.value !== EVERYWHERE, !house.includes(name), `${name}: comes in`);
    assert.equal(uniforms.stands.value, Number(![...house, ...soil].includes(name)), `${name}: waits`);
  }
});

test('without options a mesh is one whole that stands everywhere', () => {
  const { uniforms } = vertexMaterial(makeMotion(), 1);
  assert.deepEqual([uniforms.parted, uniforms.haze, uniforms.stands, uniforms.spread].map(({ value }) => value), [0, 0, 0, EVERYWHERE]);
});

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { FederatedModel } from '@/store/types';
import { toRenderFrame } from './render-frame';

const picture = () => ({ width: 1, height: 1 }) as ImageBitmap;
const mesh = (textureId: number, url: string, textureBitmap?: ImageBitmap): MeshData => ({
  expressId: 7,
  positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]),
  color: [1, 1, 1, 1], uvs: new Float32Array(6),
  textureRef: { textureId, url, repeatS: true, repeatT: true },
  ...(textureBitmap ? { textureBitmap } : {}),
});
const modelOf = (meshes: MeshData[]) => ({ idOffset: 100, geometryResult: { meshes } }) as unknown as FederatedModel;

it('a re-meshed mesh shows the picture its model was loaded with', async () => {
  const brick = picture(), tile = picture();
  const model = modelOf([mesh(105, 'a/Brick.png', brick), mesh(106, 'b/brick.png', tile)]);
  const store = {} as IfcDataStore;
  const framed = await toRenderFrame([mesh(5, 'a/Brick.png'), mesh(6, 'b/brick.png'), mesh(8, 'c/brick.png')], model, store, undefined);
  assert.ok(framed.ok);
  assert.equal(framed.meshes[0].textureBitmap, brick);
  assert.equal(framed.meshes[0].textureRef?.textureId, 105, 'the same picture as the loaded mesh, in one GPU texture');
  assert.equal(framed.meshes[1].textureBitmap, tile, 'not the other picture with that file name');
  assert.equal(framed.meshes[2].textureBitmap, undefined, 'a picture the model never had');
});

it('a picture survives the only mesh that showed it: a door placed in a wall and undone', async () => {
  const brick = picture();
  const store = {} as IfcDataStore;
  const { textureRef: _none, uvs: _uvs, ...cut } = mesh(5, 'brick.png');
  // The first re-mesh of the model takes the wall's only textured mesh away.
  const placed = await toRenderFrame([{ ...cut }], modelOf([mesh(105, 'brick.png', brick)]), store, undefined);
  assert.ok(placed.ok);
  assert.equal(placed.meshes[0].textureBitmap, undefined);

  const undone = await toRenderFrame([mesh(5, 'brick.png')], modelOf(placed.meshes), store, undefined);
  assert.ok(undone.ok);
  assert.equal(undone.meshes[0].textureBitmap, brick);
});

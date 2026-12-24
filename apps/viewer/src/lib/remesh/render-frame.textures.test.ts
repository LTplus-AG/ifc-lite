/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { FederatedModel } from '@/store/types';
import { toRenderFrame } from './render-frame';

const mesh = (url: string, textureBitmap?: ImageBitmap): MeshData => ({
  expressId: 7,
  positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]),
  color: [1, 1, 1, 1], uvs: new Float32Array(6),
  textureRef: { textureId: 5, url, repeatS: true, repeatT: true },
  ...(textureBitmap ? { textureBitmap } : {}),
});

it('a re-meshed mesh shows the picture its model was loaded with', async () => {
  const brick = { width: 1, height: 1 } as ImageBitmap;
  const model = { idOffset: 100, geometryResult: { meshes: [mesh('textures/Brick.png', brick)] } } as unknown as FederatedModel;
  const framed = await toRenderFrame([mesh('textures/Brick.png'), mesh('missing.png')], model, {} as IfcDataStore, undefined);
  assert.ok(framed.ok);
  assert.equal(framed.meshes[0].textureBitmap, brick);
  assert.equal(framed.meshes[0].textureRef?.textureId, 105, 'the same picture as the loaded mesh, in one GPU texture');
  assert.equal(framed.meshes[1].textureBitmap, undefined, 'a picture the model never had');
});

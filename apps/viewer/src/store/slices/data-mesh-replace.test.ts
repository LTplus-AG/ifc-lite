/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `replaceEntityMeshesPatch` (#6232 WP1): one store update that swaps an
 * entity's meshes for re-meshed ones, keeping every mesh that also hosts
 * another entity, the model's totals, and its pre-alignment snapshot by index.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import type { FederatedModel, PreAlignmentSnapshot } from '../types.js';
import { replaceEntityMeshesPatch, type ReplaceMeshesState } from './data-mesh-replace.js';

function mesh(expressId: number, x: number, entityIds?: number[]): MeshData {
  return {
    expressId, ifcType: 'IfcWall',
    positions: new Float32Array([x, 0, 0, x + 1, 0, 0, x, 1, 0]),
    normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1],
    ...(entityIds ? { entityIds: new Uint32Array(entityIds) } : {}),
  } as MeshData;
}

function state(meshes: MeshData[], preAlignment?: PreAlignmentSnapshot): ReplaceMeshesState {
  const geometry = { meshes, totalTriangles: meshes.length, totalVertices: meshes.length * 3, coordinateInfo: {} } as unknown as GeometryResult;
  const model = { id: 'm', geometryResult: geometry, preAlignment } as unknown as FederatedModel;
  return { activeModelId: 'm', models: new Map([['m', model]]), geometryResult: geometry, geometryUpdateTick: 10, pendingMeshEdits: null };
}

describe('replaceEntityMeshesPatch (#6232)', () => {
  it('swaps a dedicated mesh, keeps a colour-merged one hosting another entity, and queues the edit', () => {
    const own = mesh(1, 0);
    const merged = mesh(1, 5, [1, 1, 1, 2, 2, 2]);
    const other = mesh(3, 9);
    const replacement = mesh(1, 20);
    const patch = replaceEntityMeshesPatch(state([own, merged, other]), 'm', new Map([[1, [replacement]]]));
    const geometry = patch.models!.get('m')!.geometryResult!;
    assert.deepEqual(geometry.meshes, [merged, other, replacement]);
    assert.equal(geometry.totalTriangles, 3);
    assert.equal(patch.geometryResult, geometry, 'the active mirror follows');
    assert.deepEqual([...patch.pendingMeshEdits!.ids], [1]);
    assert.equal(patch.pendingMeshEdits!.tick, patch.geometryUpdateTick);
    assert.equal(patch.pendingMeshEdits!.since, 10, 'the tick before the replacement, for the drain');
  });

  it('an empty replacement removes the entity', () => {
    const patch = replaceEntityMeshesPatch(state([mesh(1, 0), mesh(3, 9)]), 'm', new Map([[1, []]]));
    assert.deepEqual(patch.models!.get('m')!.geometryResult!.meshes.map((m) => m.expressId), [3]);
  });

  it('keeps the pre-alignment snapshot aligned by index, using the pre-alignment copies it is given', () => {
    const snapshot = {
      positions: [new Float32Array([1]), new Float32Array([3])], normals: [undefined, undefined],
      origins: [undefined, undefined], geometryAabbs: [undefined, undefined], coordinateInfo: {},
    } as unknown as PreAlignmentSnapshot;
    const aligned = mesh(1, 100);
    const pristine = { positions: new Float32Array([42]) };
    const patch = replaceEntityMeshesPatch(state([mesh(1, 0), mesh(3, 9)], snapshot), 'm', new Map([[1, [aligned]]]), new Map([[1, [pristine]]]));
    const next = patch.models!.get('m')!.preAlignment!;
    assert.deepEqual(next.positions.map((p) => [...p]), [[3], [42]], "entity 3's slot kept; the new mesh's slot is its pre-alignment copy");
  });

  describe('pictures of image textures', () => {
    const picture = () => ({ width: 1, height: 1 }) as ImageBitmap;
    const textured = (expressId: number, textureId: number, url: string, textureBitmap?: ImageBitmap): MeshData => ({
      ...mesh(expressId, 0), uvs: new Float32Array(6), textureRef: { textureId, url, repeatS: true, repeatT: true },
      ...(textureBitmap ? { textureBitmap } : {}),
    });
    /** Replace `id` in `before`; the state after it. `reads` counts how often each mesh was read. */
    const replace = (before: ReplaceMeshesState, id: number, next: MeshData, reads?: number[]): ReplaceMeshesState => {
      if (reads) {
        const geometry = before.geometryResult!;
        geometry.meshes = new Proxy(geometry.meshes, {
          get(target, key) {
            if (typeof key === 'string' && /^\d+$/.test(key)) reads[Number(key)] = (reads[Number(key)] ?? 0) + 1;
            return Reflect.get(target, key);
          },
        });
      }
      return { ...before, ...replaceEntityMeshesPatch(before, 'm', new Map([[id, [next]]])) };
    };
    const open = (meshes: MeshData[]): ReplaceMeshesState => {
      const opened = state(meshes);
      opened.models.get('m')!.ifcDataStore = {} as FederatedModel['ifcDataStore'];
      return opened;
    };

    it('come from the mesh with the same texture record and file, also for a copy', () => {
      const brick = picture(), tile = picture();
      const loaded = open([textured(1, 105, 'a/brick.png', brick), textured(2, 106, 'b/brick.png', tile)]);
      const moved = textured(1, 105, 'a/brick.png'), copy = textured(9, 106, 'b/brick.png'), missing = textured(8, 107, 'c/brick.png');
      const after = replace(replace(replace(loaded, 1, moved), 9, copy), 8, missing);
      assert.equal(moved.textureBitmap, brick);
      assert.equal(copy.textureBitmap, tile, 'not the other picture with that file name');
      assert.equal(missing.textureBitmap, undefined, 'a picture the model never had');
      assert.deepEqual(after.geometryResult!.meshes.map((m) => m.expressId), [2, 1, 9, 8]);
    });

    it('survive the only mesh that showed them: a door placed in a wall and undone', () => {
      const brick = picture();
      const cut = replace(open([textured(1, 105, 'brick.png', brick)]), 1, mesh(1, 0));
      assert.ok(cut.geometryResult!.meshes.every((m) => !m.textureBitmap));
      const whole = textured(1, 105, 'brick.png');
      replace(cut, 1, whole);
      assert.equal(whole.textureBitmap, brick);
    });

    it('stay with their model: another one can have the same record number and file name', () => {
      // Each model's records are offset on load, so record 5 is 105 here and 1005 there.
      const here = picture(), there = picture();
      const both = open([textured(1, 105, 'brick.png', here)]);
      const second = open([textured(1001, 1005, 'brick.png', there)]);
      both.models.set('n', { ...second.models.get('m')!, id: 'n' });
      const moved = textured(1, 105, 'brick.png'), theirs = textured(1001, 1005, 'brick.png');
      const after = replace(both, 1, moved);
      replaceEntityMeshesPatch(after, 'n', new Map([[1001, [theirs]]]));
      assert.equal(moved.textureBitmap, here);
      assert.equal(theirs.textureBitmap, there);
    });

    it('cost no extra walk over the meshes of the model', () => {
      const others = [2, 3, 4].map((id) => textured(id, 100 + id, `${id}.png`, picture()));
      for (const [name, next] of [['plain', mesh(1, 5)], ['found', textured(1, 102, '2.png')], ['missing', textured(1, 999, 'x.png')]] as const) {
        const reads: number[] = [];
        replace(open([mesh(1, 0), ...others]), 1, next, reads);
        assert.deepEqual(reads, [1, 1, 1, 1], name);
      }
    });
  });
});

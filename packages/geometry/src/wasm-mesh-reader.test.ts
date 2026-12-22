/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import {
  readWasmMeshData,
  stageMeshCollection,
  type WasmMeshHandle,
} from './wasm-mesh-reader.js';
import { attachMeshTexture, type TexturedWasmMesh } from './worker-mesh-texture.js';
import type { MeshData } from './types.js';

function makeFakeHandle(
  expressId: number,
  overrides: Partial<WasmMeshHandle> = {},
): WasmMeshHandle & { freed: number } {
  const state = {
    freed: 0,
    expressId,
    ifcType: 'IfcWall',
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color: new Float32Array([0.5, 0.6, 0.7, 1.0]),
    free() {
      state.freed++;
    },
    ...overrides,
  };
  return state;
}

describe('wasm-mesh-reader', () => {
  it('reads each copy-to-JS getter at most once and preserves optional metadata and textures', () => {
    const reads: Record<string, number> = {};
    const countOnce = <T>(key: string, val: T) => ({
      get() {
        reads[key] = (reads[key] ?? 0) + 1;
        if (reads[key] > 1) throw new Error(`getter ${key} crossed WASM boundary twice`);
        return val;
      },
    });
    const positions = new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const normals = new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]);
    const indices = new Uint32Array([0, 1, 2]);
    const uvs = new Float32Array([0, 0, 1, 0, 0, 1]);
    const rgba = new Uint8Array([255, 0, 0, 255]);

    const handle: WasmMeshHandle = {
      expressId: 42,
      ifcType: 'IfcSlab',
      positions,
      normals,
      indices,
      color: new Float32Array([0.1, 0.2, 0.3, 1]),
      free() {},
    };
    Object.defineProperties(handle, {
      positions: countOnce('positions', positions),
      normals: countOnce('normals', normals),
      indices: countOnce('indices', indices),
      color: countOnce('color', new Float32Array([0.1, 0.2, 0.3, 1])),
      shadingColor: countOnce('shadingColor', new Float32Array([0.25, 0.5, 0.75, 1])),
      origin: countOnce('origin', new Float64Array([10, 20, 30])),
      localBounds: countOnce('localBounds', new Float32Array([-1, -2, -3, 1, 2, 3])),
      localToWorld: countOnce('localToWorld', new Float64Array(16).fill(1)),
      geometryClass: countOnce('geometryClass', 2),
      appearanceStyleId: countOnce('appearanceStyleId', 77),
      geometryItemId: countOnce('geometryItemId', 99),
      metallic: countOnce('metallic', 0.25),
      roughness: countOnce('roughness', 0.75),
      hasTexture: countOnce('hasTexture', true),
      uvs: countOnce('uvs', uvs),
      textureRgba: countOnce('textureRgba', rgba),
      textureWidth: countOnce('textureWidth', 1),
      textureHeight: countOnce('textureHeight', 1),
      textureRepeatS: countOnce('textureRepeatS', true),
      textureRepeatT: countOnce('textureRepeatT', false),
    });

    const transfers: ArrayBuffer[] = [];
    const { meshData, meshBytes } = readWasmMeshData(handle, {
      transfers,
      fingerprint: { hash: 123n },
    });

    expect(meshData.expressId).toBe(42);
    expect(meshData.ifcType).toBe('IfcSlab');
    expect(meshData.shadingColor).toEqual([0.25, 0.5, 0.75, 1]);
    expect(meshData.origin).toEqual([10, 20, 30]);
    expect(meshData.localBounds).toEqual({ min: [-1, -2, -3], max: [1, 2, 3] });
    expect(meshData.localToWorld).toHaveLength(16);
    expect(meshData.geometryClass).toBe(2);
    expect(meshData.appearanceStyleId).toBe(77);
    expect(meshData.geometryItemId).toBe(99);
    expect(meshData.material).toEqual({ metallic: 0.25, roughness: 0.75 });
    expect(meshData.texture).toEqual({
      rgba,
      width: 1,
      height: 1,
      repeatS: true,
      repeatT: false,
    });
    expect(meshData.geometryHash).toBe(123n);
    expect(transfers).toHaveLength(5); // positions, normals, indices, uvs, rgba
    expect(meshBytes).toBe(
      positions.byteLength + normals.byteLength + indices.byteLength + uvs.byteLength + rgba.byteLength,
    );
  });

  it('reads external textureRef WASM getters at most once and preserves repeatS/repeatT', () => {
    const reads: Record<string, number> = {};
    const countOnce = <T>(key: string, val: T) => ({
      get() {
        reads[key] = (reads[key] ?? 0) + 1;
        if (reads[key] > 1) throw new Error(`getter ${key} crossed WASM boundary twice`);
        return val;
      },
    });
    const uvs = new Float32Array([0, 0, 1, 0, 0, 1]);
    const mesh: TexturedWasmMesh = {};
    Object.defineProperties(mesh, {
      hasTexture: countOnce('hasTexture', false),
      textureUrl: countOnce('textureUrl', 'images/brick.png'),
      uvs: countOnce('uvs', uvs),
      textureId: countOnce('textureId', 17),
      // Numeric repeat values from legacy fixtures must not be coerced by Boolean(...)
      textureRepeatS: countOnce('textureRepeatS', 2 as unknown as boolean),
      textureRepeatT: countOnce('textureRepeatT', 3 as unknown as boolean),
    });

    const meshData: MeshData = {
      expressId: 7,
      positions: new Float32Array([0, 0, 0]),
      normals: new Float32Array([0, 0, 1]),
      indices: new Uint32Array([0]),
      color: [1, 1, 1, 1],
    };
    const transfers: ArrayBuffer[] = [];
    const added = attachMeshTexture(mesh, meshData, transfers);

    expect(added).toBe(uvs.byteLength);
    expect(reads.textureUrl).toBe(1);
    expect(reads.uvs).toBe(1);
    expect(reads.textureId).toBe(1);
    expect(reads.textureRepeatS).toBe(1);
    expect(reads.textureRepeatT).toBe(1);
    expect(meshData.uvs).toBe(uvs);
    expect(meshData.textureRef).toEqual({
      textureId: 17,
      url: 'images/brick.png',
      repeatS: 2,
      repeatT: 3,
    });
    expect(transfers).toHaveLength(1);
  });

  it('defaults omitted repeatS/repeatT to false and skips incomplete texture handles without transfers', () => {
    const uvs = new Float32Array([0, 0, 1, 1]);
    const rgba = new Uint8Array([10, 20, 30, 255]);
    const embeddedMesh: MeshData = {
      expressId: 8,
      positions: new Float32Array([0, 0, 0]),
      normals: new Float32Array([0, 0, 1]),
      indices: new Uint32Array([0]),
      color: [1, 1, 1, 1],
    };
    const embeddedBytes = attachMeshTexture(
      { hasTexture: true, uvs, textureRgba: rgba, textureWidth: 1, textureHeight: 1 },
      embeddedMesh,
    );
    expect(embeddedBytes).toBe(uvs.byteLength + rgba.byteLength);
    expect(embeddedMesh.texture).toEqual({
      rgba,
      width: 1,
      height: 1,
      repeatS: false,
      repeatT: false,
    });

    const incompleteMesh: MeshData = {
      expressId: 9,
      positions: new Float32Array([0, 0, 0]),
      normals: new Float32Array([0, 0, 1]),
      indices: new Uint32Array([0]),
      color: [1, 1, 1, 1],
    };
    const transfers: ArrayBuffer[] = [];
    expect(attachMeshTexture({ hasTexture: true }, incompleteMesh, transfers)).toBe(0);
    expect(incompleteMesh.texture).toBeUndefined();
    expect(transfers).toHaveLength(0);
  });

  it('stages a batch atomically and frees all taken handles when a mid-batch mesh throws', () => {
    const first = makeFakeHandle(10);
    const second = makeFakeHandle(20);
    Object.defineProperty(second, 'positions', {
      get() {
        throw new Error('simulated mid-batch WASM trap');
      },
    });
    // #14132: the failed getter can leave wasm-bindgen's borrow active.
    second.free = () => {
      second.freed++;
      throw new Error('mesh still borrowed');
    };
    const third = makeFakeHandle(30);
    const items = [first, second, third];

    const sessionMeshes: unknown[] = [];
    const sessionTransfers: ArrayBuffer[] = [];
    let sessionBytes = 0;

    expect(() => {
      const staged = stageMeshCollection(
        { length: items.length, takeMesh: (i) => items[i] },
        new Map(),
      );
      sessionMeshes.push(...staged.meshes);
      sessionTransfers.push(...staged.transfers);
      sessionBytes += staged.meshBytes;
    }).toThrow('simulated mid-batch WASM trap');

    // Retry atomicity: nothing from mesh 0 leaked into session state before the throw.
    expect(sessionMeshes).toHaveLength(0);
    expect(sessionTransfers).toHaveLength(0);
    expect(sessionBytes).toBe(0);
    // Deterministic cleanup: both taken handles (first & throwing second) were freed.
    expect(first.freed).toBe(1);
    expect(second.freed).toBe(1);
    expect(third.freed).toBe(0);
  });
});

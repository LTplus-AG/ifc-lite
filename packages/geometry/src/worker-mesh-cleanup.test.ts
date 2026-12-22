/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { collectMeshes, consumePartitioned, startSession } from './worker-mesh-session.js';

function session() {
  return startSession({
    type: 'stream-start', unitScale: 1, rtcX: 0, rtcY: 0, rtcZ: 0, needsShift: false,
    voidKeys: new Uint32Array(), voidCounts: new Uint32Array(), voidValues: new Uint32Array(),
    styleIds: new Uint32Array(), styleColors: new Uint8Array(),
  }, null);
}

function collection(allocationFailure?: RangeError): Parameters<typeof collectMeshes>[1] {
  return {
    length: 0, totalTriangles: 0, totalVertices: 0, diagnostics: undefined,
    buildingRotation: undefined, rtcOffsetX: 0, rtcOffsetY: 0, rtcOffsetZ: 0,
    hasRtcOffset: () => false, get: () => undefined, takeMesh: () => undefined,
    takeGpuParametric: () => new Uint8Array(),
    encodeCompact() { throw new Error('compact encoding disabled'); },
    geometryHashCount: allocationFailure ? 1 : 0,
    get geometryHashIds() {
      if (allocationFailure) throw allocationFailure;
      return new Uint32Array();
    },
    geometryHashValues: new BigUint64Array(), geometryAabbValues: new Float64Array(),
    geometryClosureFlags: new Uint8Array(), geometryVolumeValues: new Float64Array(),
    [Symbol.dispose]() { this.free(); },
    free: vi.fn(() => { throw new Error('attempted to take ownership of Rust value while it was borrowed'); }),
  };
}

describe('worker batch cleanup (#14132)', () => {
  it('preserves the geometryHashIds allocation failure when freeing the borrowed collection fails', () => {
    const failure = new RangeError('Uint32Array allocation failed');
    const meshes = collection(failure);
    const load = session();
    expect(() => collectMeshes(load, meshes)).toThrow(failure);
    expect(meshes.free).toHaveBeenCalledTimes(1);
    expect(load.pendingMeshes).toHaveLength(0);
    expect(load.pendingTransfers).toHaveLength(0);
  });

  it('attempts both releases without masking the getter failure in a partitioned batch', () => {
    const failure = new RangeError('Uint32Array allocation failed');
    const meshes = collection(failure);
    const batch = {
      takeMeshes: () => meshes, takeShard: vi.fn(() => new Uint8Array()), instancedOccurrences: 0,
      free: vi.fn(() => { throw new Error('partition cleanup failed'); }),
    };
    expect(() => consumePartitioned(session(), batch, -1)).toThrow(failure);
    expect(meshes.free).toHaveBeenCalledTimes(1);
    expect(batch.free).toHaveBeenCalledTimes(1);
    expect(batch.takeShard).not.toHaveBeenCalled();
  });

  it('reports a partition release failure when the shard was read successfully', () => {
    const batch = {
      takeMeshes: () => undefined, takeShard: () => new Uint8Array(), instancedOccurrences: 0,
      free: vi.fn(() => { throw new Error('partition cleanup failed'); }),
    };
    expect(() => consumePartitioned(session(), batch, -1)).toThrow('partition cleanup failed');
    expect(batch.free).toHaveBeenCalledTimes(1);
  });

  it('still reports a release failure after a successful read', () => {
    const meshes = collection();
    expect(() => collectMeshes(session(), meshes)).toThrow('while it was borrowed');
    expect(meshes.free).toHaveBeenCalledTimes(1);
  });
});

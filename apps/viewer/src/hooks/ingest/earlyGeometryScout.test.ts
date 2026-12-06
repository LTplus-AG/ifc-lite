/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import {
  beginEarlyGeometryScout,
  getPrimaryLoadEpoch,
  notifyPrimaryLoadReset,
  takeAuthoritativeScoutReplacement,
} from './earlyScoutSlot.js';
import { installEarlyGeometryScout } from './earlyGeometryScout.js';

function makeMesh(expressId: number): MeshData {
  return {
    expressId,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color: [0.8, 0.8, 0.8, 1],
    ifcType: 'IfcWall',
  };
}

describe('beginEarlyGeometryScout', () => {
  const originalWorker = globalThis.Worker;

  afterEach(() => {
    globalThis.Worker = originalWorker;
  });

  it('returns null for non-primary, retained, retry, non-IFC, or empty files', () => {
    const ifcFile = new File(['ISO-10303-21;\nEND-ISO-10303-21;'], 'model.ifc');
    const glbFile = new File(['glTF'], 'model.glb');
    const emptyIfc = new File([], 'empty.ifc');

    assert.equal(beginEarlyGeometryScout(undefined, 'primary', 'exact', false), null);
    assert.equal(beginEarlyGeometryScout(ifcFile, 'federated', 'exact', false), null);
    assert.equal(beginEarlyGeometryScout(ifcFile, 'primary', 'retained', false), null);
    assert.equal(beginEarlyGeometryScout(ifcFile, 'primary', 'exact', true), null);
    assert.equal(beginEarlyGeometryScout(glbFile, 'primary', 'exact', false), null);
    assert.equal(beginEarlyGeometryScout(emptyIfc, 'primary', 'exact', false), null);
  });

  it('replaces provisional geometry atomically with a fresh array reference once installed', () => {
    // Provide a stub Worker constructor only for handle creation; no worker message needed.
    class StubWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: ErrorEvent) => void) | null = null;
      postMessage() {}
      terminate() {}
    }
    Object.defineProperty(globalThis, 'Worker', { value: StubWorker, configurable: true, writable: true });

    installEarlyGeometryScout();
    const ifcFile = new File(['ISO-10303-21;\nEND-ISO-10303-21;'], 'wall.ifc');
    const scout = beginEarlyGeometryScout(ifcFile, 'primary', 'exact', false);
    assert.ok(scout, 'scout starts synchronously for primary local .ifc file');
    assert.equal(scout.isProvisionalActive(), false);

    const authoritative = [makeMesh(42)];
    let published: GeometryResult | null = null;
    scout.replaceWithAuthoritativeBatch(authoritative, undefined, (r) => { published = r; });

    assert.ok(published !== null);
    const result = published as GeometryResult;
    assert.notEqual(result.meshes, authoritative, 'creates a fresh array ref to trigger replacement version bump');
    assert.equal(result.meshes.length, 1);
    assert.equal(result.meshes[0].expressId, 42);
    assert.equal(result.totalVertices, 3);
    assert.equal(result.totalTriangles, 1);
    assert.equal(takeAuthoritativeScoutReplacement(), true, 'signals authoritative replacement once for W2 snapshot capture and refit');
    assert.equal(takeAuthoritativeScoutReplacement(), false, 'replacement flag is one-shot');
    scout.cancel();
  });

  it('increments primaryLoadEpoch on reset and clears pending authoritative flags', () => {
    const before = getPrimaryLoadEpoch();
    notifyPrimaryLoadReset();
    assert.equal(getPrimaryLoadEpoch(), before + 1);
    assert.equal(takeAuthoritativeScoutReplacement(), false);
  });
});

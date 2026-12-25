/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Placement bounds publication on released geometry replay (#15013):
 * - publishes once on a current successful replay (including after a parked retry or a 'moved' retry);
 * - never publishes on a stale (superseded) or failed replay;
 * - never loops when a placement-bounds subscriber runs synchronously during publication.
 */

import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import type { MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { retainReleasedMeshProvenance } from '@/lib/released-mesh-provenance';
import { getPlacementBoundsRevision, subscribePlacementBounds } from '@/lib/model-placement/bounds-revision';
import { notifyReleasedGeometryMetadataChanged } from './released-geometry-metadata';
import { releasedReplaysIdle, splitReleasedForReplay, supersedeReleasedReplays } from './released-scene-replay';

const renderer = {} as unknown as Renderer;

function releasedMesh(expressId: number): MeshData {
  const mesh: MeshData = {
    expressId,
    ifcType: 'IfcWall',
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    color: [1, 1, 1, 1],
  };
  const positions = new Float32Array(0);
  const indices = new Uint32Array(0);
  retainReleasedMeshProvenance(mesh, { positions, indices });
  mesh.positions = positions;
  mesh.indices = indices;
  return mesh;
}

afterEach(async () => {
  supersedeReleasedReplays();
  await releasedReplaysIdle();
});

it('#15013 publishes placement bounds once on a current successful released replay without looping', async () => {
  const start = getPlacementBoundsRevision();
  let calls = 0, replays = 0;
  const off = subscribePlacementBounds(() => { calls += 1; });
  try {
    const remaining = splitReleasedForReplay(renderer, [releasedMesh(1)], undefined, async () => {
      replays += 1;
      return true;
    });
    assert.deepEqual(remaining, []);
    await releasedReplaysIdle();
    assert.equal(replays, 1);
    assert.equal(calls, 1);
    assert.equal(getPlacementBoundsRevision(), start + 1);
  } finally {
    off();
  }
});

it('#15013 does not publish placement bounds when a replay is superseded before finishing', async () => {
  const start = getPlacementBoundsRevision();
  let calls = 0;
  const off = subscribePlacementBounds(() => { calls += 1; });
  try {
    let release!: (ok: boolean) => void;
    const started = new Promise<void>((resolve) => {
      splitReleasedForReplay(renderer, [releasedMesh(2)], undefined, async () => {
        resolve();
        return await new Promise<boolean>((done) => { release = done; });
      });
    });
    await started;
    supersedeReleasedReplays();
    release(true);
    await releasedReplaysIdle();
    assert.equal(calls, 0);
    assert.equal(getPlacementBoundsRevision(), start);
  } finally {
    off();
  }
});

it('#15013 does not publish placement bounds on a failed replay, and publishes once when a parked replay later succeeds', async () => {
  const start = getPlacementBoundsRevision();
  let calls = 0, attempts = 0, allow = false;
  const off = subscribePlacementBounds(() => { calls += 1; });
  try {
    splitReleasedForReplay(renderer, [releasedMesh(3)], undefined, async () => {
      attempts += 1;
      if (!allow) return false;
      return true;
    });
    await releasedReplaysIdle();
    assert.equal(attempts, 3, 'exhausted initial retries and parked');
    assert.equal(calls, 0, 'failed/parked replay must not publish bounds');
    assert.equal(getPlacementBoundsRevision(), start);

    // A later metadata wake succeeds in the same epoch: publishes once.
    allow = true;
    notifyReleasedGeometryMetadataChanged();
    await releasedReplaysIdle();
    assert.equal(attempts, 4);
    assert.equal(calls, 1);
    assert.equal(getPlacementBoundsRevision(), start + 1);
  } finally {
    off();
  }
});

it('#15013 does not publish placement bounds on a throwing replay superseded while parked', async () => {
  const start = getPlacementBoundsRevision();
  let calls = 0, attempts = 0;
  const off = subscribePlacementBounds(() => { calls += 1; });
  try {
    splitReleasedForReplay(renderer, [releasedMesh(4)], undefined, async () => {
      attempts += 1;
      throw new Error('simulated backing read failure');
    });
    await releasedReplaysIdle();
    assert.equal(attempts, 3);
    supersedeReleasedReplays();
    await releasedReplaysIdle();
    assert.equal(calls, 0);
    assert.equal(getPlacementBoundsRevision(), start);
  } finally {
    off();
  }
});

it('#15013 publishes placement bounds only after a moved replay finally completes', async () => {
  const start = getPlacementBoundsRevision();
  let calls = 0, attempts = 0;
  const off = subscribePlacementBounds(() => { calls += 1; });
  try {
    splitReleasedForReplay(renderer, [releasedMesh(5)], undefined, async () => {
      attempts += 1;
      if (attempts === 1) {
        assert.equal(calls, 0);
        return 'moved';
      }
      assert.equal(calls, 0, 'no publish before the final moved retry completes');
      return true;
    });
    await releasedReplaysIdle();
    assert.equal(attempts, 2);
    assert.equal(calls, 1);
    assert.equal(getPlacementBoundsRevision(), start + 1);
  } finally {
    off();
  }
});

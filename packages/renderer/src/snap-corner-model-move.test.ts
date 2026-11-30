/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A Reposition target pick previews the move on every hover: the moving model's
 * placement changes under the cursor while the pick snaps to the REFERENCE
 * model's corners. Moving one model must not throw away what the screen-corner
 * search built for the others (#11504, #11517).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { Renderer } from './index.js';
import type { Scene } from './scene.js';
import type { Mesh } from './types.js';
import { ManualIdleHost } from './snap-idle-test-host.js';

(globalThis as Record<string, unknown>).GPUBufferUsage = { COPY_DST: 1, INDEX: 2, VERTEX: 4 };

type V3 = [number, number, number];

function box(expressId: number, modelIndex: number, min: V3, max: V3): MeshData {
  const positions = new Float32Array(24);
  for (let i = 0; i < 8; i++) {
    positions[i * 3] = i & 1 ? max[0] : min[0];
    positions[i * 3 + 1] = i & 2 ? max[1] : min[1];
    positions[i * 3 + 2] = i & 4 ? max[2] : min[2];
  }
  const indices = new Uint32Array([
    0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4,
    2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5,
  ]);
  return { expressId, modelIndex, positions, normals: new Float32Array(24), indices, color: [1, 1, 1, 1] };
}

function addRegular(scene: Scene, piece: MeshData): void {
  scene.addMeshData(piece);
  const mesh: Mesh = {
    expressId: piece.expressId, modelIndex: piece.modelIndex,
    vertexBuffer: { destroy() {} } as GPUBuffer, indexBuffer: { destroy() {} } as GPUBuffer,
    indexCount: piece.indices.length, transform: { m: new Float32Array(16) }, color: piece.color,
  };
  scene.addMesh(mesh);
}

describe('screen-corner search while another model is moved', () => {
  it('keeps the reference model corner markers and snaps again after one idle pause', () => {
    const canvas = { width: 800, height: 600, getBoundingClientRect: () => ({ width: 800, height: 600 }) } as unknown as HTMLCanvasElement;
    const renderer = new Renderer(canvas);
    const camera = renderer.getCamera();
    camera.setAspect(800 / 600);
    camera.setProjectionMode('orthographic');
    camera.setOrthoSize(20);
    camera.setPosition(0, 0, 50);
    camera.setTarget(0, 0, 0);
    camera.setUp(0, 1, 0);
    const scene = renderer.getScene();
    addRegular(scene, box(1, 0, [-10, -10, 0], [-9, -9, 1]));
    addRegular(scene, box(1000, 1, [0, 0, 0], [1, 1, 1]));
    const idle = new ManualIdleHost();
    const corner = camera.projectToScreen({ x: 1, y: 1, z: 1 }, 800, 600)!;
    // Over empty background, 4 px from the reference corner: only the corner search can answer.
    const pick = () => renderer.raycastSceneMagnetic(corner.x + 3, corner.y + 3,
      { edge: null, meshExpressId: null, lockStrength: 0 },
      { isolatedIds: new Set([1000]), snapOptions: { snapToVertices: true, snapToEdges: true,
        screenCornerSnap: { markers: true, settleMs: 0, idleHost: idle } } });

    pick(); idle.drain();
    assert.equal(pick().snapTarget?.expressId, 1000, 'the corner is found once its grid is built');
    assert.ok(renderer.cornerMarkers.get(), 'and its markers are published');

    // The moving model (model 0) is previewed to a new place, as a Reposition hover does.
    renderer.setModelTranslation(0, [3, 0, 0]);
    assert.ok(renderer.cornerMarkers.get(), 'moving another model leaves the reference corner markers alone');
    idle.drain();
    assert.equal(pick().snapTarget?.expressId, 1000, 'one idle pause after the move is enough to snap again');
  });
});

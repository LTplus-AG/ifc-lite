/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A Reposition target pick previews the move on every hover: the moving model's
 * placement changes under the cursor while the pick snaps to the REFERENCE
 * model's corners. Moving one model must not throw away what the screen-corner
 * search built for the others (#11504, #11517, #12125).
 */

import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import { Renderer } from './index.js';
import type { Scene } from './scene.js';
import type { Mesh } from './types.js';
import { ManualIdleHost } from './snap-idle-test-host.js';
import { PointCloudRenderer } from './pointcloud/point-cloud-renderer.js';

(globalThis as Record<string, unknown>).GPUBufferUsage = { COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 };
(globalThis as Record<string, unknown>).GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2 };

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

function makeRenderer() {
  const canvas = { width: 800, height: 600, getBoundingClientRect: () => ({ width: 800, height: 600 }) } as unknown as HTMLCanvasElement;
  const renderer = new Renderer(canvas);
  const camera = renderer.getCamera();
  camera.setAspect(800 / 600);
  camera.setProjectionMode('orthographic');
  camera.setOrthoSize(20);
  camera.setPosition(0, 0, 50);
  camera.setTarget(0, 0, 0);
  camera.setUp(0, 1, 0);
  return { renderer, camera, scene: renderer.getScene() as Scene };
}

describe('screen-corner search while another model is moved (#12125)', () => {
  it('keeps the reference model corner markers and snaps again after one idle pause', (t) => {
    // Held still: a pause between two picks also restarts the search, and a slow machine must not add one.
    t.mock.method(performance, 'now', () => 1000);
    const { renderer, camera, scene } = makeRenderer();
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

    renderer.setModelTranslation(1, [0, 0, 0]);
    assert.ok(renderer.cornerMarkers.get(), 'an unchanged placement (re-sent on every geometry update) is not a move');
    // The moving model (model 0) is previewed to a new place, as a Reposition hover does.
    renderer.setModelTranslation(0, [3, 0, 0]);
    assert.ok(renderer.cornerMarkers.get(), 'moving another model leaves the reference corner markers alone');
    idle.drain();
    assert.equal(pick().snapTarget?.expressId, 1000, 'one idle pause after the move is enough to snap again');
  });

  for (const paused of [false, true]) it(`the moved model snaps at its new place, never at the old one${paused ? ' (moved long after the last pick)' : ''}`, () => {
    let clock = 1000;
    const now = mock.method(performance, 'now', () => clock);
    const { renderer, camera, scene } = makeRenderer();
    addRegular(scene, box(1000, 1, [0, 0, 0], [1, 1, 1]));
    const idle = new ManualIdleHost();
    const options = { isolatedIds: new Set([1000]), snapOptions: { snapToVertices: true, snapToEdges: true,
      screenCornerSnap: { markers: true, settleMs: 0, idleHost: idle } } };
    const near = (x: number) => {
      const corner = camera.projectToScreen({ x, y: 1, z: 1 }, 800, 600)!;
      const pick = () => renderer.raycastSceneMagnetic(corner.x + 3, corner.y + 3,
        { edge: null, meshExpressId: null, lockStrength: 0 }, options).snapTarget;
      pick(); idle.drain();
      return pick();
    };
    assert.equal(near(1)?.position.x, 1, 'the corner is found where the model starts');
    // Two moves: the scene keeps the moved pieces as the same objects, so per-piece results must not be reused.
    for (const x of [3, 6]) {
      if (paused) clock += 10_000; // past the picking window: the move does not restart the build itself
      renderer.setModelTranslation(1, [x, 0, 0]);
      idle.drain();
      const target = near(1 + x);
      assert.equal(target?.expressId, 1000, `snaps to the moved corner at x=${1 + x}`);
      assert.ok(Math.abs(target!.position.x - (1 + x)) < 1e-4, `the moved corner is at x=${target!.position.x}, not ${1 + x}`);
      const stale = near(1);
      assert.ok(!stale || Math.abs(stale.position.x - 1) > 1e-4, 'no corner is offered where the model was');
    }
    now.mock.restore();
  });

  it('moving a scan leaves the mesh corner markers and grid alone', () => {
    const { renderer, camera, scene } = makeRenderer();
    const device = { limits: { maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 28, maxComputeWorkgroupsPerDimension: 65535 },
      createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}), createShaderModule: () => ({}), createRenderPipeline: () => ({}),
      createBindGroup: () => ({}), createBuffer: ({ size }: GPUBufferDescriptor) => ({ size, destroy() {} }), queue: { writeBuffer() {} },
    } as unknown as GPUDevice;
    (renderer as unknown as { pointCloudRenderer: PointCloudRenderer }).pointCloudRenderer = new PointCloudRenderer(device, 'rgba8unorm', 'depth32float', 1);
    const scan = renderer.beginPointCloudStream({ expressId: 2, modelIndex: 2 });
    renderer.appendPointCloudChunk(scan, { pointCount: 1, positions: new Float32Array([-15, -10, 0]), classifications: new Uint8Array([2]),
      bbox: { min: [-15, -10, 0], max: [-15, -10, 0] } }, 'node-0');
    addRegular(scene, box(1000, 1, [0, 0, 0], [1, 1, 1]));
    const idle = new ManualIdleHost();
    const corner = camera.projectToScreen({ x: 1, y: 1, z: 1 }, 800, 600)!;
    const pick = () => renderer.raycastSceneMagnetic(corner.x + 3, corner.y + 3,
      { edge: null, meshExpressId: null, lockStrength: 0 },
      { isolatedIds: new Set([1000]), snapOptions: { snapToVertices: true, snapToEdges: true,
        screenCornerSnap: { markers: true, settleMs: 0, idleHost: idle } } });
    pick(); idle.drain();
    assert.equal(pick().snapTarget?.expressId, 1000);
    assert.ok(renderer.cornerMarkers.get());
    renderer.setPointCloudTranslation(scan, [3, 0, 0]); // a Reposition hover over a scan model
    assert.ok(renderer.cornerMarkers.get(), 'moving a scan withdrew the mesh corner markers');
    pick(); idle.drain();
    assert.equal(pick().snapTarget?.expressId, 1000, 'the mesh corner snaps again after one idle pause');
  });
});

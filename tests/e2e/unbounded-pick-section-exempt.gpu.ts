/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Real WebGPU behavioral witness for `UNBOUNDED_PICK_INSTANCED_WGSL` section-plane
 * clipping and `sectionExcludedIds` exemption (#13178).
 *
 * Runs the real WGSL shader module and `UnboundedTileLayer.pick` on a live WebGPU
 * device (never a fake rasterizer) to verify that the instanced pick shader actually
 * forwards `sectionExempt` from `@location(7) instFlags` bit 2 into `isClipped`.
 */

import { Camera } from '../../packages/renderer/src/camera.js';
import { capturePointRteSnapshot } from '../../packages/renderer/src/pick-rte-snapshot.js';
import { UNBOUNDED_INSTANCE_STRIDE, UnboundedTileLayer } from '../../packages/renderer/src/unbounded/index.js';

export interface UnboundedPickSectionExemptReport {
  adapter: { vendor?: string; architecture?: string; description?: string } | null;
  clippedHit: number | null;
  exemptHit: number | null;
  errors: string[];
}

export async function runUnboundedPickSectionExemptWitness(): Promise<UnboundedPickSectionExemptReport> {
  const errors: string[] = [];
  if (!navigator.gpu) return { adapter: null, clippedHit: null, exemptHit: null, errors: ['navigator.gpu unavailable'] };
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) return { adapter: null, clippedHit: null, exemptHit: null, errors: ['no WebGPU adapter'] };
  const device = await adapter.requestDevice();
  device.addEventListener('uncapturederror', (ev) => {
    errors.push((ev as GPUUncapturedErrorEvent).error?.message ?? String(ev));
  });

  const layer = new UnboundedTileLayer(device, {
    tilePoolBytes: 4 * 1024 * 1024,
    protoPoolBytes: 4 * 1024 * 1024,
    productBudgetBytes: 64 * 1024,
  });
  try {
    const expressId = 0x8000_0000;
    const protoVerts = new Uint8Array(48);
    const pv = new DataView(protoVerts.buffer);
    const pts: Array<[number, number, number]> = [[-2, -2, 0], [2, -2, 0], [0, 2, 0]];
    for (let i = 0; i < 3; i++) {
      pv.setFloat32(i * 16 + 0, pts[i]![0], true);
      pv.setFloat32(i * 16 + 4, pts[i]![1], true);
      pv.setFloat32(i * 16 + 8, pts[i]![2], true);
    }
    const instBytes = new Uint8Array(UNBOUNDED_INSTANCE_STRIDE);
    const instF32 = new Float32Array(instBytes.buffer);
    const instDv = new DataView(instBytes.buffer);
    instF32[0] = 1; instF32[5] = 1; instF32[10] = 1;
    instDv.setUint32(48, 0xff22aa44, true);
    instDv.setUint32(52, expressId, true);

    const uploaded = layer.uploadTile({
      tileId: 1,
      originYup: [0, 0, 14],
      boundsMin: [-2, -2, 13],
      boundsMax: [2, 2, 15],
      opaquePages: [],
      transparentPages: [],
      productIds: new Uint32Array(0),
      productColors: new Uint32Array(0),
      prototypes: [{
        repMapId: 47,
        hashLo: 0x1234,
        hashHi: 0x5678,
        vertices: protoVerts,
        indices: Uint32Array.from([0, 1, 2]),
        localBounds: Float32Array.from([-2, -2, 0, 2, 2, 0]),
      }],
      instancedGroups: [{
        repMapId: 47,
        protoKey: 1,
        hashLo: 0x1234,
        hashHi: 0x5678,
        instances: instBytes,
      }],
      flatTriangles: 0,
      instanceCount: 1,
    });
    if (!uploaded) errors.push('uploadTile failed');

    const camera = new Camera();
    camera.setPosition(0, 0, 20);
    camera.setTarget(0, 0, 0);
    camera.setAspect(64 / 48);
    const snapshot = capturePointRteSnapshot(camera);
    if (!snapshot) throw new Error('RTE snapshot unavailable');

    const cutClip = {
      sectionPlane: { normal: [0, 1, 0] as const, distance: -5, flipped: false },
      extraPlanes: null,
      clipBox: null,
    };
    const clipped = await layer.pick({ device, x: 32, y: 24, width: 64, height: 48, snapshot, clip: cutClip });
    const exempt = await layer.pick({
      device, x: 32, y: 24, width: 64, height: 48, snapshot,
      clip: { ...cutClip, sectionExcludedIds: new Set([expressId]) },
    });
    const info = (adapter as unknown as { info?: { vendor?: string; architecture?: string; description?: string } }).info;
    return {
      adapter: info ? { vendor: info.vendor, architecture: info.architecture, description: info.description } : {},
      clippedHit: clipped?.expressId ?? null,
      exemptHit: exempt?.expressId ?? null,
      errors,
    };
  } finally {
    layer.destroy();
    device.destroy();
  }
}

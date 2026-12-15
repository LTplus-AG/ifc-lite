/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MeshData } from '../../packages/geometry/src/index.js';
import { Renderer } from '../../packages/renderer/src/index.js';

function panel(expressId: number, color: MeshData['color'], x: number, z: number, slope = 0): MeshData {
  const k = 1 / Math.hypot(1, slope);
  return {
    expressId, color, origin: [0, 0, 0],
    positions: new Float32Array([x, -2, z, x + 1, -2, z + slope, x + 1, 2, z + slope, x, 2, z]),
    normals: new Float32Array(Array.from({ length: 4 }, () => [-slope * k, 0, k]).flat()),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  };
}

/** A sloping grey panel on the left reflects a red wall on the right.
 * Glass over the mirror would mask SSR. Put the pane in front of the wall
 * so rays hit opaque wall depth and sample its glass-blended colour. */
export async function reflectionHide() {
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'width:256px;height:256px';
  document.body.replaceChildren(canvas);
  const renderer = new Renderer(canvas, { rasterHdr: true });
  try {
    await renderer.init();
    const device = renderer.getGPUDevice();
    if (!device) throw new Error('Missing WebGPU device');
    device.pushErrorScope('validation');
    const loaded = renderer.loadGeometry([
      // Opaque panels default to matte. Only the sloped reflector is polished.
      { ...panel(1, [0.12, 0.12, 0.12, 1], -1, Math.sqrt(3) / 2, -Math.sqrt(3)), material: { roughness: 0.1 } },
      panel(2, [1, 0, 0, 1], 0.1, -0.61),
      panel(3, [0, 1, 0, 0.4], 0.1, 1.1),
    ]);
    if (!loaded.ok) throw new Error('Failed to load reflection scene');
    const camera = renderer.getCamera();
    camera.setPosition(0, 0, 10);
    camera.setTarget(0, 0, 0);
    camera.setProjectionMode('orthographic');
    camera.setOrthoSize(3);
    async function draw(hiddenIds: Set<number>) {
      // Capture the submitted texture before presentation clears the canvas.
      // Retry only deferred frames while the visibility pipeline compiles.
      const deadline = performance.now() + 15000;
      while (performance.now() < deadline) {
        const capture = renderer.captureColorFrame();
        if (renderer.renderWithResult({ hiddenIds, clearColor: [0, 0, 0, 1], maxPixelRatio: 1 })) {
          const frame = await capture;
          if (!frame || frame.width !== 256 || frame.height !== 256) throw new Error('Missing reflection readback');
          return frame.rgba;
        }
        await new Promise(requestAnimationFrame);
      }
      throw new Error('No reflection frame submitted');
    }
    const all = new Set<number>();
    const unreflected = await draw(all);
    renderer.setRasterResolveOptions({ reflections: true });
    const bare = await draw(new Set([3]));
    const glazed = await draw(all);
    renderer.setRasterResolveOptions({ reflections: true, temporalAA: true });
    // A complete jitter cycle aligns the first hidden frame with a cold start.
    for (let i = 0; i < 7; i++) await draw(all);
    const warm = await draw(all);
    const accumulated = renderer['rasterResolve']?.['temporal']?.['reusedHistory'];
    const hidden = new Set([2]);
    const first = await draw(hidden);
    const reusedAfterHide = renderer['rasterResolve']?.['temporal']?.['reusedHistory'];
    renderer.setRasterResolveOptions({ temporalAA: false });
    renderer.setRasterResolveOptions({ temporalAA: true });
    const cold = await draw(hidden);
    let reflected = 0, wall = 0, stale = 0;
    for (let i = 0; i < first.length; i += 4) {
      const x = (i / 4) % canvas.width / canvas.width;
      // Restrict to panel interiors so jittered silhouettes cannot earn a hit.
      if (x > 0.36 && x < 0.47 && glazed[i + 1] > bare[i + 1] + 10
        && warm[i] > unreflected[i] + 5 && warm[i] > first[i] + 5) reflected++;
      if (x > 0.54 && x < 0.66 && warm[i] > first[i] + 20) wall++;
      if (first[i] !== cold[i] || first[i + 1] !== cold[i + 1] || first[i + 2] !== cold[i + 2]) stale++;
    }
    return { accumulated, reusedAfterHide, reflected, wall, stale, error: (await device.popErrorScope())?.message };
  } finally {
    renderer.destroy();
    canvas.remove();
  }
}

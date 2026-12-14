/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { fileURLToPath } from 'node:url';
import { checkMeshEquivalence } from '../../packages/renderer/src/gpu-tessellation/equivalence.js';
import type { CpuReferenceMetrics, RevolvedInput } from '../../packages/renderer/src/gpu-tessellation/types.js';
import { expect, test } from './gpu-browser';

type Section = { radial: [number, number]; axial: [number, number] };

const outer: Section = { radial: [2, 6], axial: [-2, 2] };
const hole: Section = { radial: [3, 5.5], axial: [-0.5, 1] };
const origin = [2, -3, 0] as const;
const rendererModules = new URL('../../packages/renderer/dist/gpu-tessellation/', import.meta.url);

function cases() {
  const result: { input: RevolvedInput; expected: CpuReferenceMetrics; name: string }[] = [];
  for (const angle of [2 * Math.PI, Math.PI / 2, -0.08]) {
    for (const [kx, ky] of [[1, 0], [0, -1], [0.6, 0.8]] as const) {
      for (const mirrored of [false, true]) {
        for (const hollow of [false, true]) {
          const mirror = mirrored ? -1 : 1;
          const fullCircle = angle === 2 * Math.PI;
          const segments = fullCircle ? 24 : 8;
          const corners = ({ radial: [r0, r1], axial: [a0, a1] }: Section) =>
            [[r0, a0], [r0, a1], [r1, a1], [r1, a0]] as const;
          const ring = (section: Section) => corners(section).flatMap(([r, a]) =>
            [origin[0] + kx * a - ky * r, origin[1] + ky * a + kx * r]);

          // A strip of angle d has the volume of an annular sector scaled by
          // sin(d) / d: the swept circles are chords at the mesh stations.
          const moment = ({ radial: [r0, r1], axial: [a0, a1] }: Section) =>
            (a1 - a0) * (r1 ** 2 - r0 ** 2) / 2;
          const signedVolume = (moment(outer) - (hollow ? moment(hole) : 0))
            * segments * Math.sin(Math.abs(angle) / segments);

          const samples = Array.from({ length: segments + 1 }, (_, step) => {
            const t = angle * step / segments;
            return corners(outer).map(([r, a]) => [
              mirror * (origin[0] + kx * a - ky * r * Math.cos(t)),
              origin[1] + ky * a + kx * r * Math.cos(t),
              r * Math.sin(t),
            ]);
          }).flat();
          const extrema = (axis: number, pick: typeof Math.min) => pick(...samples.map(p => p[axis]!));
          const triangleCount = segments * (hollow ? 16 : 8) + (fullCircle ? 0 : hollow ? 16 : 4);
          result.push({
            input: {
              entityId: result.length + 1,
              // Present the hole in the same winding as the outer loop.
              outer: ring(outer), holes: hollow ? [ring(hole)] : [],
              axisLocation: origin, axisDirection: [kx, ky, 0], angle, segments, fullCircle,
              transform: [mirror, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
            },
            expected: {
              bboxMin: [extrema(0, Math.min), extrema(1, Math.min), extrema(2, Math.min)],
              bboxMax: [extrema(0, Math.max), extrema(1, Math.max), extrema(2, Math.max)],
              signedVolume, triangleCount, vertexCount: triangleCount * 3,
              openEdges: 0, nonManifoldEdges: 0, outwardNormalRatio: 1,
            },
            name: `angle ${angle}, axis (${kx}, ${ky}), mirrored ${mirrored}, hollow ${hollow}`,
          });
        }
      }
    }
  }
  return result;
}

test('#12952 revolved solids retain their volume and outward closed shells on WebGPU', async ({ page }) => {
  // Use the built renderer modules on a secure origin without starting a
  // separate server or loading viewer state unrelated to tessellation.
  const url = 'http://ifc-revolved.localhost/';
  await page.route(url, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.route(`${url}gpu/*.js`, route => {
    const filename = new URL(route.request().url()).pathname.slice('/gpu/'.length);
    if (!/^[a-z0-9.-]+\.js$/.test(filename)) return route.abort();
    return route.fulfill({
      contentType: 'text/javascript',
      path: fileURLToPath(new URL(filename, rendererModules)),
    });
  });
  await page.goto(url);

  const matrix = cases();
  const results = await page.evaluate(async inputs => {
    const moduleUrl = (file: string) => new URL(`./gpu/${file}.js`, location.href).href;
    const { packRevolvedSolids }: typeof import('../../packages/renderer/src/gpu-tessellation/pack-sweeps.js') = await import(moduleUrl('pack-sweeps'));
    const { GpuTessellator }: typeof import('../../packages/renderer/src/gpu-tessellation/gpu-tessellator.js') = await import(moduleUrl('gpu-tessellator'));
    const { measurePackedGpuMesh }: typeof import('../../packages/renderer/src/gpu-tessellation/equivalence.js') = await import(moduleUrl('equivalence'));
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw new Error('WebGPU adapter unavailable');
    const device = await adapter.requestDevice();
    try {
      const batch = packRevolvedSolids(inputs);
      const tessellator = new GpuTessellator(device);
      const { result, fallbackBuffer, ready } = tessellator.dispatchRevolvedSolids(batch);
      try {
        const error = await ready;
        if (error) throw new Error(error.message);
        const { vertexBytes, indices, fallbackFlags } = await tessellator.readback(result, fallbackBuffer);
        const vertices = new Float32Array(vertexBytes);
        const spans = result.spans.map((span, i) => ({
          inputIndex: span.inputIndex,
          fallback: fallbackFlags[i],
          metrics: measurePackedGpuMesh(vertices, indices, span.indexOffset, span.indexCount,
            { offset: span.vertexOffset, count: span.vertexCount }),
        }));
        return { spans, packerFallbacks: batch.fallbackIndices };
      } finally {
        result.indexBuffer.destroy();
        result.vertexBuffer.destroy();
        fallbackBuffer?.destroy();
      }
    } finally {
      device.destroy();
    }
  }, matrix.map(({ input }) => input));

  expect(results.packerFallbacks).toEqual([]);
  expect(results.spans.map(({ inputIndex }) => inputIndex)).toEqual(matrix.map((_, i) => i));
  for (const { inputIndex, fallback, metrics } of results.spans) {
    const { expected, name } = matrix[inputIndex]!;
    expect(fallback, name).toBe(0);
    expect(metrics.nonDegenerateTris, name).toBe(expected.triangleCount);
    const modelSize = Math.hypot(...expected.bboxMax.map((x, i) => x - expected.bboxMin[i]!));
    expect(checkMeshEquivalence(metrics, expected, modelSize).reasons, name).toEqual([]);
  }
});

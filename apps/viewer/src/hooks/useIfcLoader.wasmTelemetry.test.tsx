/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The WASM half of the #2388 geometry attribution, driven for real: the real
 * `loadFile` runs a blank model to completion on a stream whose `complete`
 * event carries CSG diagnostics, and the `ifc_model_loaded` event that leaves
 * the `posthog.capture` seam must carry them (the capture moved to
 * `ingest/wasmLoadTelemetry.ts` in #13379). Values no default can produce, so a
 * capture site that dropped the diagnostics cannot pass.
 */
import '@/test/setup-dom.js';
import { it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { GeometryProcessor, type CoordinateInfo, type GeometryDiagnostics, type MeshData, type StreamingGeometryEvent } from '@ifc-lite/geometry';
import { posthog } from '@/lib/analytics';
import { waitFor } from '@/test/render.js';
import { hook, skip, blankFile } from '@/test/blank-ifc-loader-harness.js';

const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
const coordinateInfo: CoordinateInfo = { originalBounds: bounds, shiftedBounds: bounds, originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false };
const mesh: MeshData = { expressId: 31, positions: Float32Array.of(0,0,0,1,0,0,0,1,0), normals: new Float32Array(9), indices: Uint32Array.of(0,1,2), color: [0.6,0.6,0.6,1] };
const diagnostics: GeometryDiagnostics = {
  schemaVersion: 6, totalCsgFailures: 7, productsWithFailures: 3, hostsWithOpenings: 0,
  classification: { rectangular: 0, diagonal: 0, nonRectangular: 0, total: 0 },
  failuresByReason: [{ reason: 'disjoint-cutter', count: 5 }, { reason: 'degenerate', count: 2 }], silentNoOps: 2,
  rectFast: { fired: 0, openingsCut: 0, deferHostNotBox: 0, deferNotThrough: 0, deferOffFace: 0, deferNearEdge: 0, deferNoOpenings: 0 },
  worstHosts: [],
};

it('#2388 the WASM ifc_model_loaded event carries the complete event\'s CSG diagnostics', { skip }, async () => {
  assert.ok(hook);
  const captured: Array<Record<string, unknown>> = [];
  mock.method(posthog, 'capture', (...[event, props]: Parameters<typeof posthog.capture>) => {
    if (event === 'ifc_model_loaded') captured.push({ ...(props ?? {}) });
    return undefined;
  });
  mock.method(GeometryProcessor.prototype, 'processAdaptive', async function* (): AsyncGenerator<StreamingGeometryEvent> {
    yield { type: 'start', totalEstimate: 1 };
    yield { type: 'batch', meshes: [mesh], coordinateInfo, totalSoFar: 1 };
    yield { type: 'complete', coordinateInfo, totalMeshes: 1, diagnostics };
  });
  await act(async () => hook?.loadFile(blankFile('METRE'), { kind: 'primary' }));
  await waitFor(() => captured.length > 0, 'the WASM load must capture ifc_model_loaded');
  assert.equal(captured.length, 1);
  const [payload] = captured;
  assert.equal(payload.load_path, 'wasm');
  assert.equal(payload.total_csg_failures, 7);
  assert.equal(payload.csg_products_with_failures, 3);
  assert.equal(payload.csg_silent_no_ops, 2);
  assert.equal(payload.csg_top_failure_reason, 'disjoint-cutter');
});

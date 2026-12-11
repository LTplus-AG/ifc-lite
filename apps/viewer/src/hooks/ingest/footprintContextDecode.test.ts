/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { encodeContextSnapshotGlb, decodeContextSnapshotGlb, freezeContextSnapshot } from '@ifc-lite/site-context';
import { decodeFootprintContext } from './footprintContextDecode';
import { snapshotAdmissionRefusal } from '@/lib/site-context/site-context-snapshot';

// #13091: real HTTP transport + actual shared decoder + snapshot GLB replay.
// Synthetic declared source-schema invariant; not a provider qualification witness.
test('footprint service decoder preserves source evidence, credits and preview limits #13091', async () => {
  const model = { version: '2.0', complete: true, diagnostics: [], metadata: {
    artifact_kind: 'context-footprint-intermediate-v1', horizontal_crs: 'OGC:CRS84', height_reference: 'unknown',
    massing: 'disabled', trusted_placement: false, attribution: '© Test source', license: 'Test declared terms', release: 'test-release',
  }, features: [{ id: 'building-1', object_type: 'Building', parents: [], children: [],
    attributes: { source_wkb_hex: '010300000000000000', source_height: 12, source_min_height: null }, origin: [8, 47, 0], mesh: {
      positions: [0, 0, 0, 0.001, 0, 0, 0, 0.001, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2],
      parts: [{ name: 'GroundSurface', first_index: 0, index_count: 3, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '0', semantic: null }],
    } }] };
  const bytes = Buffer.from(JSON.stringify(model));
  const digest = createHash('sha256').update(bytes).digest('hex');
  let mismatch = false;
  const server = createServer((req, res) => {
    assert.equal(req.headers.authorization, undefined);
    const url = new URL(req.url!, 'http://localhost');
    assert.equal(url.searchParams.get('west'), '8');
    res.writeHead(200, { 'Content-Type': 'application/json', ETag: `"${mismatch ? '0'.repeat(64) : digest}"`, 'Content-Length': bytes.length });
    res.end(bytes);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const endpoint = `http://127.0.0.1:${address.port}/api/context/footprints`;
  try {
    const snapshot = await decodeFootprintContext([8, 47, 8.01, 47.01], 'EPSG:32632', endpoint);
    const replay = await decodeContextSnapshotGlb(await encodeContextSnapshotGlb(snapshot));
    assert.equal(replay.sources[0].id, `sha256:${digest}`);
    assert.deepEqual(replay.sources[0].rights, { display: 'unknown', analysis: 'unknown', export: 'unknown', offline: 'unknown', cache: 'unknown' });
    assert.equal(snapshotAdmissionRefusal(replay), null, 'unknown rights warn without inventing a source ban');
    await assert.rejects(freezeContextSnapshot(await encodeContextSnapshotGlb(replay)), /does not explicitly allow export/);
    assert.equal(replay.sources[0].release, 'test-release');
    assert.equal(replay.frame.verticalCrs, null);
    assert.equal(replay.originHeight?.terrainHeight, null);
    assert.equal(replay.layers[0].attribution[0].text, '© Test source');
    const feature = replay.layers[0].features[0];
    assert.equal(feature.sourceObjectId, 'building-1');
    assert.ok(feature.mesh);
    assert.deepEqual(Array.from(feature.mesh.positions).filter((_, index) => index % 3 === 2), [0, 0, 0]);
    assert.ok(replay.layers[0].issues.some(issue => issue.code === 'footprint-visualization-plane-only'));
    mismatch = true;
    await assert.rejects(decodeFootprintContext([8, 47, 8.01, 47.01], 'EPSG:32632', endpoint), /digest mismatch/);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

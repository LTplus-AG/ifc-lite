/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { resolveTransformOperation } from '@ifc-lite/geo';
import { encodeContextSnapshotGlb, decodeContextSnapshotGlb, freezeContextSnapshot } from '@ifc-lite/site-context';
import { decodeFootprintContext } from './footprintContextDecode';
import { assertIssuesTranslated } from '@/test/translated-issues';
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

test('decodeFootprintContext omits unplaced footprints outside the ground grid rather than clamping (#13908)', async () => {
  const op = await resolveTransformOperation({
    source: { crs: { name: 'EPSG:4326' }, axisOrder: 'east-north' },
    target: { crs: { name: 'EPSG:32632' }, axisOrder: 'east-north' },
    requestedToleranceMetres: 1,
    accuracyPolicy: 'allow-unestablished',
    allowApproximate: true,
    verticalPolicy: 'context-preview-unconverted',
  });
  assert.equal(op.kind, 'supported');
  const nearPt = op.transform([8, 47, 0])!;
  assert.ok(nearPt);
  const groundGrid = {
    minE: nearPt[0] - 250,
    minN: nearPt[1] - 250,
    maxE: nearPt[0] + 250,
    maxN: nearPt[1] + 250,
    cols: 2,
    rows: 2,
    heights: [410, 410, 410, 410],
    verticalCrs: 'EPSG:3855',
  };

  const model = {
    version: '2.0',
    complete: true,
    diagnostics: [],
    metadata: {
      artifact_kind: 'context-footprint-intermediate-v1',
      horizontal_crs: 'OGC:CRS84',
      height_reference: 'unknown',
      massing: 'disabled',
      trusted_placement: false,
      attribution: '© Test source',
      license: 'Test declared terms',
      release: 'test-release',
    },
    features: [
      {
        id: 'inside-grid',
        object_type: 'Building',
        parents: [],
        children: [],
        attributes: { source_wkb_hex: '010300000000000000', source_height: 12, source_min_height: 0 },
        origin: [8, 47, 0],
        mesh: {
          positions: [0, 0, 0, 0.0002, 0, 0, 0.0002, 0.0002, 0, 0, 0.0002, 0],
          normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
          indices: [0, 1, 2, 0, 2, 3],
          parts: [{ name: 'GroundSurface', first_index: 0, index_count: 6, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '0', semantic: null }],
        },
      },
      {
        id: 'outside-grid',
        object_type: 'Building',
        parents: [],
        children: [],
        attributes: { source_wkb_hex: '010300000000000000', source_height: 15, source_min_height: 0 },
        origin: [8.03, 47.03, 0],
        mesh: {
          positions: [0, 0, 0, 0.0002, 0, 0, 0.0002, 0.0002, 0, 0, 0.0002, 0],
          normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
          indices: [0, 1, 2, 0, 2, 3],
          parts: [{ name: 'GroundSurface', first_index: 0, index_count: 6, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '0', semantic: null }],
        },
      },
    ],
  };

  const bytes = Buffer.from(JSON.stringify(model));
  const digest = createHash('sha256').update(bytes).digest('hex');
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', ETag: `"${digest}"`, 'Content-Length': bytes.length });
    res.end(bytes);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const endpoint = `http://127.0.0.1:${address.port}/api/context/footprints`;
  try {
    const snapshot = await decodeFootprintContext([8, 47, 8.04, 47.04], 'EPSG:32632', endpoint, 'estimated', groundGrid);
    const layer = snapshot.layers[0]!;
    const inside = layer.features.find((f) => f.sourceObjectId === 'inside-grid')!;
    const outside = layer.features.find((f) => f.sourceObjectId === 'outside-grid')!;
    assert.ok(inside.mesh, 'footprint inside ground grid should be extruded and seated');
    const insideAttrs = (inside.attributes.FootprintPreview as { Attributes?: { ground_elevation_m?: number } }).Attributes;
    assert.equal(insideAttrs?.ground_elevation_m, 410);

    assert.equal(outside.mesh, null, 'off-grid footprint must not clamp to boundary height');
    assert.equal(layer.complete, false);
    assert.equal(layer.coverage.status, 'partial');
    assert.ok(layer.issues.some((i) => i.code === 'footprint-preview-unplaced'));
    assertIssuesTranslated(layer.issues);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('decodeFootprintContext omits multipart footprints if any polygon lacks ground placement in either order (#13908)', async () => {
  const op = await resolveTransformOperation({
    source: { crs: { name: 'EPSG:4326' }, axisOrder: 'east-north' },
    target: { crs: { name: 'EPSG:32632' }, axisOrder: 'east-north' },
    requestedToleranceMetres: 1,
    accuracyPolicy: 'allow-unestablished',
    allowApproximate: true,
    verticalPolicy: 'context-preview-unconverted',
  });
  assert.equal(op.kind, 'supported');
  const nearPt = op.transform([8, 47, 0])!;
  assert.ok(nearPt);
  const groundGrid = {
    minE: nearPt[0] - 250,
    minN: nearPt[1] - 250,
    maxE: nearPt[0] + 250,
    maxN: nearPt[1] + 250,
    cols: 2,
    rows: 2,
    heights: [410, 410, 410, 410],
    verticalCrs: 'EPSG:3855',
  };

  for (const reversed of [false, true]) {
    const insidePoly = [[[8, 47], [8.0002, 47], [8.0002, 47.0002], [8, 47.0002], [8, 47]]];
    const outsidePoly = [[[8.02, 47.02], [8.0202, 47.02], [8.0202, 47.0202], [8.02, 47.0202], [8.02, 47.02]]];
    const model = {
      version: '2.0',
      complete: true,
      diagnostics: [],
      metadata: {
        artifact_kind: 'context-footprint-intermediate-v1',
        horizontal_crs: 'OGC:CRS84',
        height_reference: 'unknown',
        massing: 'disabled',
        trusted_placement: false,
      },
      features: [{
        id: 'multipart-building',
        object_type: 'Building',
        parents: [],
        children: [],
        attributes: {
          source_wkb_hex: '010300000000000000',
          source_height: 12,
          source_min_height: 0,
          polygons: reversed ? [outsidePoly, insidePoly] : [insidePoly, outsidePoly],
        },
        origin: [8, 47, 0],
        mesh: {
          positions: [0, 0, 0, 0.0002, 0, 0, 0.0002, 0.0002, 0, 0, 0.0002, 0],
          normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
          indices: [0, 1, 2, 0, 2, 3],
          parts: [{ name: 'GroundSurface', first_index: 0, index_count: 6, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '0', semantic: null }],
        },
      }],
    };
    const bytes = Buffer.from(JSON.stringify(model));
    const digest = createHash('sha256').update(bytes).digest('hex');
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json', ETag: `"${digest}"`, 'Content-Length': bytes.length });
      res.end(bytes);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const endpoint = `http://127.0.0.1:${address.port}/api/context/footprints`;
    try {
      const snapshot = await decodeFootprintContext([8, 47, 8.03, 47.03], 'EPSG:32632', endpoint, 'source-heights', groundGrid);
      const layer = snapshot.layers[0]!;
      assert.equal(layer.features[0]!.mesh, null, `multipart feature with ungrounded part must be discarded (reversed=${reversed})`);
      assert.equal(layer.complete, false);
      assert.equal(layer.coverage.status, 'partial');
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  }
});

test('decodeFootprintContext omits footprints over null terrain hole cells without fabricating elevation (#13908)', async () => {
  const op = await resolveTransformOperation({
    source: { crs: { name: 'EPSG:4326' }, axisOrder: 'east-north' },
    target: { crs: { name: 'EPSG:32632' }, axisOrder: 'east-north' },
    requestedToleranceMetres: 1,
    accuracyPolicy: 'allow-unestablished',
    allowApproximate: true,
    verticalPolicy: 'context-preview-unconverted',
  });
  assert.equal(op.kind, 'supported');
  const validPt = op.transform([8, 47, 0])!;
  const holePt = op.transform([8.02, 47, 0])!;
  assert.ok(validPt && holePt);
  // 3x3 grid covering validPt on the west (col=0) and a null hole at the east center (col=2, rows 0..2).
  const minE = validPt[0] - 100;
  const maxE = holePt[0] + 100;
  const minN = validPt[1] - 500;
  const maxN = validPt[1] + 500;
  const groundGrid = {
    minE,
    minN,
    maxE,
    maxN,
    cols: 3,
    rows: 3,
    heights: [
      410, 410, null,
      410, 410, null,
      410, 410, null,
    ],
    verticalCrs: 'EPSG:3855',
  };
  const model = {
    version: '2.0',
    complete: true,
    diagnostics: [],
    metadata: {
      artifact_kind: 'context-footprint-intermediate-v1',
      horizontal_crs: 'OGC:CRS84',
      height_reference: 'unknown',
      massing: 'disabled',
      trusted_placement: false,
    },
    features: [
      {
        id: 'on-valid-cell',
        object_type: 'Building',
        parents: [],
        children: [],
        attributes: { source_wkb_hex: '010300000000000000', source_height: 12, source_min_height: 0 },
        origin: [8, 47, 0],
        mesh: {
          positions: [0, 0, 0, 0.0002, 0, 0, 0.0002, 0.0002, 0, 0, 0.0002, 0],
          normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
          indices: [0, 1, 2, 0, 2, 3],
          parts: [{ name: 'GroundSurface', first_index: 0, index_count: 6, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '0', semantic: null }],
        },
      },
      {
        id: 'over-null-hole',
        object_type: 'Building',
        parents: [],
        children: [],
        attributes: { source_wkb_hex: '010300000000000000', source_height: 15, source_min_height: 0 },
        origin: [8.02, 47, 0],
        mesh: {
          positions: [0, 0, 0, 0.0002, 0, 0, 0.0002, 0.0002, 0, 0, 0.0002, 0],
          normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
          indices: [0, 1, 2, 0, 2, 3],
          parts: [{ name: 'GroundSurface', first_index: 0, index_count: 6, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '0', semantic: null }],
        },
      },
    ],
  };
  const bytes = Buffer.from(JSON.stringify(model));
  const digest = createHash('sha256').update(bytes).digest('hex');
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', ETag: `"${digest}"`, 'Content-Length': bytes.length });
    res.end(bytes);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const endpoint = `http://127.0.0.1:${address.port}/api/context/footprints`;
  try {
    const snapshot = await decodeFootprintContext([8, 47, 8.03, 47.01], 'EPSG:32632', endpoint, 'source-heights', groundGrid);
    const layer = snapshot.layers[0]!;
    const valid = layer.features.find((f) => f.sourceObjectId === 'on-valid-cell')!;
    const hole = layer.features.find((f) => f.sourceObjectId === 'over-null-hole')!;
    assert.ok(valid.mesh);
    const ground = (valid.attributes.FootprintPreview as { Attributes?: { ground_elevation_m?: number } }).Attributes?.ground_elevation_m;
    assert.equal(typeof ground, 'number');
    assert.ok(Math.abs((ground as number) - 410) < 1e-6);
    assert.equal(hole.mesh, null);
    assert.equal(layer.complete, false);
    assert.equal(layer.coverage.status, 'partial');
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('decodeFootprintContext omits buildings in sub-cell terrain gaps when cellCovered marks the cell uncovered (#13908)', async () => {
  const op = await resolveTransformOperation({
    source: { crs: { name: 'EPSG:4326' }, axisOrder: 'east-north' },
    target: { crs: { name: 'EPSG:32632' }, axisOrder: 'east-north' },
    requestedToleranceMetres: 1,
    accuracyPolicy: 'allow-unestablished',
    allowApproximate: true,
    verticalPolicy: 'context-preview-unconverted',
  });
  assert.equal(op.kind, 'supported');
  const westPt = op.transform([8, 47, 0])!;
  const gapPt = op.transform([8.002, 47, 0])!;
  assert.ok(westPt && gapPt);
  const stepE = (gapPt[0] - westPt[0]) / 4.5;
  const minE = westPt[0] - 1.0 * stepE;
  const maxE = minE + 11 * stepE;
  const minN = westPt[1] - 200;
  const maxN = westPt[1] + 200;
  const heights = Array.from({ length: 12 * 12 }, (_, idx) => (idx % 12 <= 5 ? 100 : 200));
  const cellCovered = Array.from({ length: 11 * 11 }, (_, idx) => (idx % 11) !== 5);
  const groundGrid = { minE, minN, maxE, maxN, cols: 12, rows: 12, heights, cellCovered, verticalCrs: 'EPSG:3855' };

  const model = {
    version: '2.0',
    complete: true,
    diagnostics: [],
    metadata: {
      artifact_kind: 'context-footprint-intermediate-v1',
      horizontal_crs: 'OGC:CRS84',
      height_reference: 'unknown',
      massing: 'disabled',
      trusted_placement: false,
    },
    features: [
      {
        id: 'on-west-patch',
        object_type: 'Building',
        parents: [],
        children: [],
        attributes: { source_wkb_hex: '010300000000000000', source_height: 12, source_min_height: 0 },
        origin: [8, 47, 0],
        mesh: {
          positions: [0, 0, 0, 0.00008, 0, 0, 0.00008, 0.00008, 0, 0, 0.00008, 0],
          normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
          indices: [0, 1, 2, 0, 2, 3],
          parts: [{ name: 'GroundSurface', first_index: 0, index_count: 6, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '0', semantic: null }],
        },
      },
      {
        id: 'in-subcell-gap',
        object_type: 'Building',
        parents: [],
        children: [],
        attributes: { source_wkb_hex: '010300000000000000', source_height: 15, source_min_height: 0 },
        origin: [8.002, 47, 0],
        mesh: {
          positions: [0, 0, 0, 0.00008, 0, 0, 0.00008, 0.00008, 0, 0, 0.00008, 0],
          normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
          indices: [0, 1, 2, 0, 2, 3],
          parts: [{ name: 'GroundSurface', first_index: 0, index_count: 6, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '0', semantic: null }],
        },
      },
    ],
  };

  const bytes = Buffer.from(JSON.stringify(model));
  const digest = createHash('sha256').update(bytes).digest('hex');
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', ETag: `"${digest}"`, 'Content-Length': bytes.length });
    res.end(bytes);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const endpoint = `http://127.0.0.1:${address.port}/api/context/footprints`;
  try {
    const snapshot = await decodeFootprintContext([8, 47, 8.01, 47.01], 'EPSG:32632', endpoint, 'source-heights', groundGrid);
    const layer = snapshot.layers[0]!;
    const west = layer.features.find((f) => f.sourceObjectId === 'on-west-patch')!;
    const gap = layer.features.find((f) => f.sourceObjectId === 'in-subcell-gap')!;
    assert.ok(west.mesh);
    const ground = (west.attributes.FootprintPreview as { Attributes?: { ground_elevation_m?: number } }).Attributes?.ground_elevation_m;
    assert.equal(typeof ground, 'number');
    assert.ok(Math.abs((ground as number) - 100) < 1e-6);
    assert.equal(gap.mesh, null);
    assert.equal(layer.complete, false);
    assert.equal(layer.coverage.status, 'partial');
    assert.ok(layer.issues.some((i) => i.code === 'footprint-preview-unplaced'));
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

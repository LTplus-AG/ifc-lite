/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import * as context from '../src/index.js';
import { encodeContextSnapshotGlb, decodeContextSnapshotGlb } from '../src/snapshot-glb.js';
import type { CityModelData } from '../src/city-model.js';

// #13091: prepared footprints are preview planes, never inferred building massing.
const prepare = (...args: Parameters<typeof context.contextSnapshotFromFootprintIntermediate>) => context.contextSnapshotFromFootprintIntermediate(...args);

function intermediate(): CityModelData {
  return {
    version: '2.0', complete: true, diagnostics: [],
    metadata: { artifact_kind: 'context-footprint-intermediate-v1', horizontal_crs: 'OGC:CRS84', height_reference: 'unknown', massing: 'disabled', trusted_placement: false },
    features: [{ id: 'building-1', object_type: 'Building', parents: [], children: [],
      attributes: { source_wkb_hex: '010300000000000000', source_height: 12, source_min_height: null, sources: [{ dataset: 'real source declaration' }] },
      origin: [8, 47, 0], mesh: { positions: [0, 0, 0, 0.001, 0, 0, 0, 0.001, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2],
        parts: [{ name: 'GroundSurface', first_index: 0, index_count: 3, geometry_index: 0, surface_index: 0, boundary_path: [0], lod: '0', semantic: null }] } }],
  };
}
const source = { id: 'prepared', name: 'prepared.json' };

describe('prepared footprint visualization contract', () => {
  it('projects horizontal geometry into metres and preserves unknown heights and source evidence through GLB', async () => {
    const model = intermediate();
    const snapshot = await prepare(model, source, 'EPSG:32632');
    const replay = await decodeContextSnapshotGlb(await encodeContextSnapshotGlb(snapshot));
    const feature = replay.layers[0].features[0];
    expect(replay.frame.crs).toBe('EPSG:32632');
    expect(replay.frame.verticalCrs).toBeNull();
    expect(replay.originHeight?.terrainHeight).toBeNull();
    expect(replay.sources[0].frame).toMatchObject({ crs: 'EPSG:4326', verticalCrs: null, horizontalUnitToMetres: null });
    expect(replay.sources[0].operation).toMatchObject({ kind: 'converted', accuracyMetres: null });
    expect(replay.sources[0].provenance.provider).toMatchObject({ originalMetadata: model.metadata });
    expect(feature.attributes).toMatchObject({ FootprintPreview: { Attributes: { source: model.features[0].attributes, source_coordinates: { origin: [8, 47, 0], positions: model.features[0].mesh.positions } } } });
    expect(feature.origin[0]).toBeGreaterThan(400_000);
    expect(feature.mesh!.positions[3]).toBeGreaterThan(70);
    expect(Array.from(feature.mesh!.positions).filter((_, index) => index % 3 === 2)).toEqual([0, 0, 0]);
    expect(replay.layers[0].issues.some(issue => issue.message.includes('not ground height'))).toBe(true);
    expect(model.features[0].origin).toEqual([8, 47, 0]);
  });

  it('retains references to parents outside the selection without inventing parent objects', async () => {
    const model = intermediate();
    model.features[0].parents = ['outside-parent'];
    const snapshot = await prepare(model, source, 'EPSG:32632');
    expect(snapshot.layers[0].features[0].parentSourceObjectIds).toEqual([]);
    expect(snapshot.layers[0].features[0].attributes).toMatchObject({ FootprintPreview: { Attributes: { source_parents: ['outside-parent'] } } });
    expect(snapshot.layers[0].issues.some(issue => issue.code === 'footprint-parent-outside-selection')).toBe(true);
  });

  it('refuses arbitrary, malformed, cyclic and nonplanar intermediates', async () => {
    const cases: unknown[] = [null, {}, { ...intermediate(), metadata: {} }, { ...intermediate(), complete: false }];
    const elevated = intermediate(); elevated.features[0].mesh.positions[2] = 12; cases.push(elevated);
    const broken = intermediate(); broken.features[0].mesh.indices[0] = 100; cases.push(broken);
    const missing = intermediate(); missing.features[0].attributes = {}; cases.push(missing);
    const cyclic = intermediate(); cyclic.metadata.loop = cyclic.metadata; cases.push(cyclic);
    for (const value of cases) await expect(prepare(value, source, 'EPSG:32632')).rejects.toThrow();
  });

  it('refuses excessive feature counts before traversing the first footprint (#13091)', async () => {
    const model = intermediate();
    const first = model.features[0];
    first.attributes = {};
    first.attributes.loop = first.attributes;
    model.features = Array.from({ length: 50_001 }, () => first);
    await expect(prepare(model, source, 'EPSG:32632')).rejects.toThrow(/^features must be an array with at most 50000 entries$/);
  });

  it.each(['', 'EPSG:4326', 'EPSG:2263', 'EPSG:99999999', 'some local CRS'])('refuses unsuitable target %s', async target => {
    await expect(prepare(intermediate(), source, target)).rejects.toThrow();
  });
});

it('refuses a national grid target whose datum grid is not loaded', async () => {
  await expect(prepare(intermediate(), source, 'EPSG:28992')).rejects.toThrow(/datum grid that EPSG:28992 needs is not available/);
});

it('places footprints into metre-based NAD83 targets while still refusing missing precision grids offline (#16114)', async () => {
  const model = intermediate();
  model.features[0]!.origin = [-74.006, 40.7128, 0];
  const snapshot = await prepare(model, source, 'EPSG:26918');
  const feature = snapshot.layers[0]!.features[0]!;
  expect(snapshot.frame.crs).toBe('EPSG:26918');
  expect(feature.origin[0]).toBeGreaterThan(580_000);
  expect(feature.origin[0]).toBeLessThan(590_000);
  expect(feature.origin[1]).toBeGreaterThan(4_500_000);
  expect(feature.origin[1]).toBeLessThan(4_520_000);
  await expect(prepare(intermediate(), source, 'EPSG:28992')).rejects.toThrow(/datum grid that EPSG:28992 needs is not available/);
});

it('keeps declared credits and release visible without treating licence text as permission', async () => {
  const model = intermediate();
  model.metadata.attribution = '© Control source';
  model.metadata.release = 'pinned-release';
  model.metadata.license = 'Declared source licence';
  const snapshot = await context.contextSnapshotFromFootprintIntermediate(model, source, 'EPSG:32632');
  expect(snapshot.layers[0].attribution[0]).toMatchObject({ text: '© Control source', licence: 'Declared source licence', termsVerifiedOn: null });
  expect(snapshot.sources[0].release).toBe('pinned-release');
  expect(Object.values(snapshot.sources[0].rights)).toEqual(Array(5).fill('unknown'));
});

function stubExtrude(inputJson: string): string {
  const reqs = JSON.parse(inputJson) as Array<{ id: string; rings: Array<Array<[number, number]>>; height: { kind?: string; height_m: number; min_height_m?: number } }>;
  return JSON.stringify(reqs.map((req) => {
    const [x, y] = req.rings[0]![0]!;
    const h = req.height.height_m;
    const minH = req.height.min_height_m ?? 0;
    const estimated = req.height.kind === 'estimated';
    return {
      id: req.id,
      origin: [x, y, 0],
      positions: [0, 0, minH, 1, 0, minH, 0, 1, h],
      normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
      indices: [0, 1, 2],
      parts: [{ name: 'wall', first_index: 0, index_count: 3 }],
      estimated,
      height_provenance: estimated ? 'estimated' : 'source-attribute',
      height_m: h,
      min_height_m: minH,
    };
  }));
}

function multipartIntermediate(reversed: boolean): CityModelData {
  const base = intermediate();
  const west = [[[8.0, 47.0], [8.0005, 47.0], [8.0005, 47.0005], [8.0, 47.0005], [8.0, 47.0]]];
  const east = [[[8.01, 47.0], [8.0105, 47.0], [8.0105, 47.0005], [8.01, 47.0005], [8.01, 47.0]]];
  (base.features[0]!.attributes as Record<string, unknown>).polygons = reversed ? [east, west] : [west, east];
  return base;
}

describe('multipart footprint grounding contract (#13908)', () => {
  it('omits extrusion in both polygon orders when any part lacks finite ground elevation', async () => {
    for (const reversed of [false, true]) {
      let extrudeCalls = 0;
      const snap = await prepare(multipartIntermediate(reversed), source, 'EPSG:32632', {
        mode: 'source-heights',
        foundationDepthMetres: 3,
        sampleGroundElevation: (x) => (x < 424_400 ? 410 : null),
        extrude: (json) => { extrudeCalls++; return stubExtrude(json); },
      });
      expect(extrudeCalls).toBe(0);
      const fp = (snap.layers[0]!.features[0]!.attributes as { FootprintPreview: { Attributes: Record<string, unknown> } }).FootprintPreview.Attributes;
      expect(fp.ground_elevation_m).toBeUndefined();
      expect(fp.unplaced_ground_parts).toBe(1);
    }
  });

  it('produces order-independent ground elevation and world Z spans for multi-elevation grounded parts', async () => {
    const inspectOrder = async (reversed: boolean) => {
      const snap = await prepare(multipartIntermediate(reversed), source, 'EPSG:32632', {
        mode: 'source-heights',
        foundationDepthMetres: 3,
        sampleGroundElevation: (x) => (x < 424_400 ? 410 : 415),
        extrude: stubExtrude,
      });
      const feat = snap.layers[0]!.features[0]!;
      const fp = (feat.attributes as { FootprintPreview: { Attributes: Record<string, unknown> } }).FootprintPreview.Attributes;
      const worldZs = Array.from(feat.mesh!.positions)
        .filter((_, idx) => idx % 3 === 2)
        .map((z) => feat.origin[2] + z)
        .sort((a, b) => a - b);
      return { groundElevation: fp.ground_elevation_m, worldZs };
    };
    const forward = await inspectOrder(false);
    const backward = await inspectOrder(true);
    expect(forward.groundElevation).toBe(410);
    expect(backward.groundElevation).toBe(410);
    expect(forward.worldZs).toEqual([407, 407, 412, 412, 422, 427]);
    expect(backward.worldZs).toEqual([407, 407, 412, 412, 422, 427]);
  });
});

it('keeps the other buildings when the massing engine refuses one', async () => {
  const model = intermediate();
  const attributes = model.features[0]!.attributes as Record<string, unknown>;
  attributes.polygons = [[[[8.0, 47.0], [8.0005, 47.0], [8.0005, 47.0005], [8.0, 47.0005], [8.0, 47.0]]]];
  model.features = ['first', 'refused', 'last'].map(id => ({ ...structuredClone(model.features[0]!), id, parents: [], children: [] }));
  const refuse = (ids: string[]) => (json: string) => {
    if (ids.some(id => json.includes(`"id":"${id}"`))) throw new Error('geometry is too far from its origin');
    return stubExtrude(json);
  };
  const snapshot = await prepare(model, source, 'EPSG:32632', { mode: 'source-heights', extrude: refuse(['refused']) });
  const layer = snapshot.layers[0]!;
  const preview = layer.features.map(feature => (feature.attributes as { FootprintPreview: { Attributes: Record<string, unknown> } }).FootprintPreview.Attributes);
  expect(preview.map(entry => entry.height_provenance)).toEqual(['source-attribute', undefined, 'source-attribute']);
  expect(preview.map(entry => entry.refused_massing_parts)).toEqual([undefined, 1, undefined]);
  expect(layer.issues.filter(issue => issue.code === 'footprint-massing-refused').map(issue => issue.message).join()).toContain('too far from its origin');
  // If none can be built, the engine is at fault and the import says so.
  await expect(prepare(model, source, 'EPSG:32632', { mode: 'source-heights', extrude: refuse(['first', 'refused', 'last']) })).rejects.toThrow(/too far/);
});

it('does not duplicate WKB or feature attributes per multipart part and bounds massing serialization/retries', async () => {
  const model = multipartIntermediate(false);
  model.features[0]!.id = `building-${'日'.repeat(40)}`;
  const bigHex = 'ab'.repeat(4096);
  const attrs = model.features[0]!.attributes as Record<string, unknown>;
  attrs.source_wkb_hex = bigHex;
  attrs.heavy_payload = 'x'.repeat(8192);

  let sentJson = '';
  const snap = await prepare(model, source, 'EPSG:32632', {
    mode: 'source-heights',
    extrude: (json) => { sentJson = json; return stubExtrude(json); },
  });
  const sent = JSON.parse(sentJson) as Array<{ id: string; source_wkb_hex: string; attributes: unknown }>;
  expect(sent).toHaveLength(2);
  expect(sent.map(item => item.id)).toEqual(['f0#0', 'f0#1']);
  expect(sent.every(item => item.source_wkb_hex === '' && item.attributes === null)).toBe(true);
  expect(sentJson.length).toBeLessThan(2048);
  // Original WKB and attributes remain preserved once on the feature itself.
  const fp = (snap.layers[0]!.features[0]!.attributes as { FootprintPreview: { Attributes: { source: Record<string, unknown> } } }).FootprintPreview.Attributes;
  expect(fp.source.source_wkb_hex).toBe(bigHex);
  expect(fp.source.heavy_payload).toBe('x'.repeat(8192));

  // extrudeEach enforces UTF-8 byte serialization and fallback retry budgets explicitly.
  const { extrudeEach } = await import('../src/footprint-massing.js');
  // 40 3-byte CJK characters: UTF-16 string length is ~60, UTF-8 byte length is ~140 (> 100).
  const multibyteItem = { id: '日'.repeat(40) };
  expect(JSON.stringify([multibyteItem]).length).toBeLessThan(100);
  expect(new TextEncoder().encode(JSON.stringify([multibyteItem])).byteLength).toBeGreaterThan(100);
  await expect(extrudeEach(
    [multibyteItem],
    () => '[]',
    { maxInputBytes: 100 },
  )).rejects.toThrow(/serialization budget/i);

  let calls = 0;
  const many = Array.from({ length: 16 }, (_, i) => ({ id: `b-${i}`, rings: [[[0, 0], [1, 0], [1, 1], [0, 0]]], height: { kind: 'source-attribute', height_m: 10, min_height_m: 0 } }));
  const isolated = await extrudeEach(
    many,
    (json) => {
      calls++;
      if (json.includes('"id":"b-7"')) throw new Error('bad-part');
      return stubExtrude(json);
    },
    { maxFallbackCalls: 12 },
  );
  expect(calls).toBeLessThanOrEqual(10); // O(log N) bisection instead of 17 linear retries
  expect(isolated.filter(r => 'refused' in r)).toHaveLength(1);
  expect('refused' in isolated[7]!).toBe(true);
});

describe('parent-child building part replacement fallback', () => {
  function parentWithChildren(childSpecs: Array<{ id: string; height: number | null; lonOffset?: number }>): CityModelData {
    const base = intermediate();
    const makePoly = (lonOffset = 0) => [[[[8.0 + lonOffset, 47.0], [8.0005 + lonOffset, 47.0], [8.0005 + lonOffset, 47.0005], [8.0 + lonOffset, 47.0005], [8.0 + lonOffset, 47.0]]]];
    const parent = {
      ...structuredClone(base.features[0]!),
      id: 'parent-bldg',
      object_type: 'Building' as const,
      parents: [],
      children: childSpecs.map((spec) => spec.id),
      attributes: { source_wkb_hex: '010300000000000000', source_height: 20, source_min_height: null, polygons: makePoly(0) },
    };
    const children = childSpecs.map((spec) => ({
      ...structuredClone(base.features[0]!),
      id: spec.id,
      object_type: 'BuildingPart' as const,
      parents: ['parent-bldg'],
      children: [],
      attributes: { source_wkb_hex: '010300000000000000', source_height: spec.height, source_min_height: null, polygons: makePoly(spec.lonOffset ?? 0) },
    }));
    return { ...base, features: [parent, ...children] };
  }

  function parentWithChild(childHeight: number | null): CityModelData {
    return parentWithChildren([{ id: 'child-part', height: childHeight }]);
  }

  it('keeps parent extrusion in source-heights mode when a selected child lacks height', async () => {
    const snap = await prepare(parentWithChild(null), source, 'EPSG:32632', {
      mode: 'source-heights',
      extrude: stubExtrude,
    });
    const parent = snap.layers[0]!.features.find((f) => f.sourceObjectId === 'parent-bldg')!;
    expect(parent.mesh).not.toBeNull();
    const fp = (parent.attributes as { FootprintPreview: { Attributes: Record<string, unknown> } }).FootprintPreview.Attributes;
    expect(fp.height_provenance).toBe('source-attribute');
  });

  it('counts only final unsuppressed features in warnings for mixed siblings', async () => {
    const snap = await prepare(
      parentWithChildren([
        { id: 'child-a', height: 14 },
        { id: 'child-b', height: null },
      ]),
      source,
      'EPSG:32632',
      { mode: 'source-heights', extrude: stubExtrude },
    );
    const parent = snap.layers[0]!.features.find((f) => f.sourceObjectId === 'parent-bldg')!;
    const childA = snap.layers[0]!.features.find((f) => f.sourceObjectId === 'child-a')!;
    expect(parent.mesh).not.toBeNull();
    expect(childA.mesh).toBeNull();
    const childAAttrs = (childA.attributes as { FootprintPreview: { Attributes: Record<string, unknown> } }).FootprintPreview.Attributes;
    expect(childAAttrs.height_provenance).toBeUndefined();
    expect(snap.originHeight?.reason).toContain('(1 extruded, 0 visibly estimated)');
    const warningIssue = snap.layers[0]!.issues.find((issue) => issue.code === 'footprint-visualization-plane-only');
    expect(warningIssue?.message).toContain('(1 extruded, 0 visibly estimated)');

    // Also verify estimated and seated counts exclude suppressed children in estimated + grounded mode.
    const groundedSnap = await prepare(
      parentWithChildren([
        { id: 'child-estimated', height: null, lonOffset: 0 },
        { id: 'child-missing-ground', height: 12, lonOffset: 0.01 },
      ]),
      source,
      'EPSG:32632',
      {
        mode: 'estimated',
        sampleGroundElevation: (x) => (x < 424_400 ? 410 : null),
        extrude: stubExtrude,
      },
    );
    const groundedParent = groundedSnap.layers[0]!.features.find((f) => f.sourceObjectId === 'parent-bldg')!;
    const suppressedEstChild = groundedSnap.layers[0]!.features.find((f) => f.sourceObjectId === 'child-estimated')!;
    expect(groundedParent.mesh).not.toBeNull();
    expect(suppressedEstChild.mesh).toBeNull();
    expect(groundedSnap.originHeight?.reason).toContain('(1 extruded, 0 visibly estimated, 1 seated on sampled terrain)');
    const groundedWarning = groundedSnap.layers[0]!.issues.find((issue) => issue.code === 'footprint-visualization-plane-only');
    expect(groundedWarning?.message).toContain('(1 extruded, 0 visibly estimated, 1 seated on sampled terrain)');
  });

  it('suppresses parent mesh only when all selected child parts extrude cleanly', async () => {
    const snap = await prepare(parentWithChild(14), source, 'EPSG:32632', {
      mode: 'source-heights',
      extrude: stubExtrude,
    });
    const parent = snap.layers[0]!.features.find((f) => f.sourceObjectId === 'parent-bldg')!;
    const child = snap.layers[0]!.features.find((f) => f.sourceObjectId === 'child-part')!;
    expect(parent.mesh).toBeNull();
    expect(child.mesh).not.toBeNull();
  });

  it('falls back to extruding the parent when child extrusion is refused by the massing engine', async () => {
    const snap = await prepare(parentWithChild(14), source, 'EPSG:32632', {
      mode: 'source-heights',
      extrude: (json) => {
        if (json.includes('"id":"child-part"')) throw new Error('degenerate child ring');
        return stubExtrude(json);
      },
    });
    const parent = snap.layers[0]!.features.find((f) => f.sourceObjectId === 'parent-bldg')!;
    expect(parent.mesh).not.toBeNull();
    const fp = (parent.attributes as { FootprintPreview: { Attributes: Record<string, unknown> } }).FootprintPreview.Attributes;
    expect(fp.height_provenance).toBe('source-attribute');
  });

  it('recovers parent and preserves refusal diagnostics when all children in a multi-child batch are refused', async () => {
    const model = parentWithChildren([
      { id: 'child-a', height: 14 },
      { id: 'child-b', height: 12 },
    ]);
    const snap = await prepare(model, source, 'EPSG:32632', {
      mode: 'source-heights',
      extrude: (json) => {
        if (json.includes('"id":"child-a"')) throw new Error('degenerate child-a ring');
        if (json.includes('"id":"child-b"')) throw new Error('degenerate child-b ring');
        return stubExtrude(json);
      },
    });
    const layer = snap.layers[0]!;
    const parent = layer.features.find((f) => f.sourceObjectId === 'parent-bldg')!;
    const childA = layer.features.find((f) => f.sourceObjectId === 'child-a')!;
    const childB = layer.features.find((f) => f.sourceObjectId === 'child-b')!;
    expect(parent.mesh).not.toBeNull();
    expect((parent.attributes as { FootprintPreview: { Attributes: Record<string, unknown> } }).FootprintPreview.Attributes.height_provenance).toBe('source-attribute');
    expect((childA.attributes as { FootprintPreview: { Attributes: Record<string, unknown> } }).FootprintPreview.Attributes.refused_massing_parts).toBe(1);
    expect((childB.attributes as { FootprintPreview: { Attributes: Record<string, unknown> } }).FootprintPreview.Attributes.refused_massing_parts).toBe(1);
    const refusalIssues = layer.issues.filter((issue) => issue.code === 'footprint-massing-refused');
    expect(refusalIssues.map((issue) => issue.message).join('\n')).toContain('degenerate child-a ring');
    expect(refusalIssues.map((issue) => issue.message).join('\n')).toContain('degenerate child-b ring');
    expect(snap.originHeight?.reason).toContain('(1 extruded, 0 visibly estimated)');

    // When both all children and the fallback parent are refused, propagate the engine refusal.
    await expect(prepare(model, source, 'EPSG:32632', {
      mode: 'source-heights',
      extrude: () => { throw new Error('massing kernel unavailable'); },
    })).rejects.toThrow(/massing kernel unavailable/);
  });

  it('propagates hard format, budget, runtime, and merge errors without discarding them via parent fallback', async () => {
    const model = parentWithChildren([
      { id: 'child-a', height: 14 },
      { id: 'child-b', height: 12 },
    ]);

    // 1. SiteContextFormatError (e.g., serialization budget or protocol mismatch) must propagate without bisection or fallback.
    let parentCalled = false;
    let calls = 0;
    await expect(prepare(model, source, 'EPSG:32632', {
      mode: 'source-heights',
      extrude: (json) => {
        calls++;
        if (json.includes('"id":"parent-bldg"')) { parentCalled = true; return stubExtrude(json); }
        throw new context.SiteContextFormatError('Footprint massing request exceeds serialization budget (16777216 bytes)');
      },
    })).rejects.toThrow(/serialization budget/i);
    expect(parentCalled).toBe(false);
    expect(calls).toBe(1);

    // 2. Mismatched response count (SiteContextFormatError from extrudeBatch) must propagate without bisection or fallback.
    parentCalled = false;
    calls = 0;
    await expect(prepare(model, source, 'EPSG:32632', {
      mode: 'source-heights',
      extrude: (json) => {
        calls++;
        if (json.includes('"id":"parent-bldg"')) { parentCalled = true; return stubExtrude(json); }
        return '[]';
      },
    })).rejects.toThrow(/different number of buildings/i);
    expect(parentCalled).toBe(false);
    expect(calls).toBe(1);

    // 3. Invalid JSON response must propagate as a hard format error without bisection or fallback.
    parentCalled = false;
    calls = 0;
    await expect(prepare(model, source, 'EPSG:32632', {
      mode: 'source-heights',
      extrude: (json) => {
        calls++;
        if (json.includes('"id":"parent-bldg"')) { parentCalled = true; return stubExtrude(json); }
        return '{not-valid-json';
      },
    })).rejects.toThrow(/invalid JSON/i);
    expect(parentCalled).toBe(false);
    expect(calls).toBe(1);

    // 4. Runtime hard error (TypeError) must propagate without bisection or falling back to parent.
    parentCalled = false;
    calls = 0;
    await expect(prepare(model, source, 'EPSG:32632', {
      mode: 'source-heights',
      extrude: (json) => {
        calls++;
        if (json.includes('"id":"parent-bldg"')) { parentCalled = true; return stubExtrude(json); }
        throw new TypeError('detached wasm memory');
      },
    })).rejects.toThrow(/detached wasm memory/i);
    expect(parentCalled).toBe(false);
    expect(calls).toBe(1);

    // 5. Merge error during mergeExtrudedParts must propagate without falling back to parent.
    parentCalled = false;
    await expect(prepare(model, source, 'EPSG:32632', {
      mode: 'source-heights',
      extrude: (json) => {
        if (json.includes('"id":"parent-bldg"')) { parentCalled = true; return stubExtrude(json); }
        return JSON.stringify([
          { id: 'child-a', origin: null, positions: [], normals: [], indices: [], estimated: false, height_provenance: 'source-attribute', height_m: 14, min_height_m: 0 },
          { id: 'child-b', origin: null, positions: [], normals: [], indices: [], estimated: false, height_provenance: 'source-attribute', height_m: 12, min_height_m: 0 },
        ]);
      },
    })).rejects.toThrow(TypeError);
    expect(parentCalled).toBe(false);
  });

  function featureNode(
    id: string,
    objectType: 'Building' | 'BuildingPart',
    height: number | null,
    parents: string[],
    children: string[],
  ): CityModelData['features'][number] {
    const base = intermediate();
    const poly = [[[[8.0, 47.0], [8.0005, 47.0], [8.0005, 47.0005], [8.0, 47.0005], [8.0, 47.0]]]];
    return {
      ...structuredClone(base.features[0]!),
      id,
      object_type: objectType,
      parents,
      children,
      attributes: { source_wkb_hex: '010300000000000000', source_height: height, source_min_height: null, polygons: poly },
    };
  }

  it('resolves multi-level building/part/subpart replacement bottom-up regardless of feature order', async () => {
    const base = intermediate();
    const p = featureNode('bldg-p', 'Building', 20, [], ['part-c']);
    const c = featureNode('part-c', 'BuildingPart', 14, ['bldg-p'], ['subpart-g']);
    const g = featureNode('subpart-g', 'BuildingPart', 10, ['part-c'], []);

    // All three succeed: only the leaf subpart G is visible regardless of input ordering.
    for (const ordered of [[p, c, g], [g, c, p], [c, p, g]]) {
      const snap = await prepare({ ...base, features: structuredClone(ordered) }, source, 'EPSG:32632', {
        mode: 'source-heights',
        extrude: stubExtrude,
      });
      const feat = (id: string) => snap.layers[0]!.features.find((f) => f.sourceObjectId === id)!;
      expect(feat('bldg-p').mesh).toBeNull();
      expect(feat('part-c').mesh).toBeNull();
      expect(feat('subpart-g').mesh).not.toBeNull();
      expect(snap.originHeight?.reason).toContain('(1 extruded, 0 visibly estimated)');
    }

    // Leaf G refused -> middle part C falls back and suppresses building P.
    const midFallback = await prepare({ ...base, features: structuredClone([p, c, g]) }, source, 'EPSG:32632', {
      mode: 'source-heights',
      extrude: (json) => {
        if (json.includes('"id":"subpart-g"')) throw new Error('degenerate subpart-g');
        return stubExtrude(json);
      },
    });
    expect(midFallback.layers[0]!.features.find((f) => f.sourceObjectId === 'bldg-p')!.mesh).toBeNull();
    expect(midFallback.layers[0]!.features.find((f) => f.sourceObjectId === 'part-c')!.mesh).not.toBeNull();
    expect(midFallback.originHeight?.reason).toContain('(1 extruded, 0 visibly estimated)');

    // Both G and C refused -> top building P falls back cleanly with both diagnostics preserved.
    const topFallback = await prepare({ ...base, features: structuredClone([p, c, g]) }, source, 'EPSG:32632', {
      mode: 'source-heights',
      extrude: (json) => {
        if (json.includes('"id":"subpart-g"')) throw new Error('degenerate subpart-g');
        if (json.includes('"id":"part-c"')) throw new Error('degenerate part-c');
        return stubExtrude(json);
      },
    });
    expect(topFallback.layers[0]!.features.find((f) => f.sourceObjectId === 'bldg-p')!.mesh).not.toBeNull();
    expect(topFallback.originHeight?.reason).toContain('(1 extruded, 0 visibly estimated)');
    const topRefusals = topFallback.layers[0]!.issues.filter((i) => i.code === 'footprint-massing-refused').map((i) => i.message).join('\n');
    expect(topRefusals).toContain('degenerate subpart-g');
    expect(topRefusals).toContain('degenerate part-c');

    // Partial multi-level failure: G1 succeeds, G2 & C2 refused -> P falls back and suppresses grandchild G1.
    const branchModel: CityModelData = {
      ...base,
      features: [
        featureNode('bldg-p', 'Building', 20, [], ['part-c1', 'part-c2']),
        featureNode('part-c1', 'BuildingPart', 14, ['bldg-p'], ['sub-g1']),
        featureNode('sub-g1', 'BuildingPart', 10, ['part-c1'], []),
        featureNode('part-c2', 'BuildingPart', 12, ['bldg-p'], ['sub-g2']),
        featureNode('sub-g2', 'BuildingPart', 8, ['part-c2'], []),
      ],
    };
    const partialFallback = await prepare(branchModel, source, 'EPSG:32632', {
      mode: 'source-heights',
      extrude: (json) => {
        if (json.includes('"id":"sub-g2"')) throw new Error('degenerate sub-g2');
        if (json.includes('"id":"part-c2"')) throw new Error('degenerate part-c2');
        return stubExtrude(json);
      },
    });
    const byId = (id: string) => partialFallback.layers[0]!.features.find((f) => f.sourceObjectId === id)!;
    expect(byId('bldg-p').mesh).not.toBeNull();
    expect(byId('part-c1').mesh).toBeNull();
    expect(byId('sub-g1').mesh).toBeNull();
    expect(partialFallback.originHeight?.reason).toContain('(1 extruded, 0 visibly estimated)');
  });

  it('handles cyclic and deep hierarchies with bounded traversal', async () => {
    const base = intermediate();
    // Cyclic parents+children terminate without hanging and are refused by hierarchy validation.
    await expect(prepare({
      ...base,
      features: [
        featureNode('cyc-a', 'Building', 20, ['cyc-b'], ['cyc-b']),
        featureNode('cyc-b', 'BuildingPart', 15, ['cyc-a'], ['cyc-a']),
      ],
    }, source, 'EPSG:32632', { mode: 'source-heights', extrude: stubExtrude })).rejects.toThrow(/cycle/i);

    // Cyclic children links with acyclic parents terminate cleanly without deadlocking extrusion.
    const cyclicChildrenSnap = await prepare({
      ...base,
      features: [
        featureNode('cyc-a', 'Building', 20, [], ['cyc-b']),
        featureNode('cyc-b', 'BuildingPart', 15, [], ['cyc-a']),
      ],
    }, source, 'EPSG:32632', { mode: 'source-heights', extrude: stubExtrude });
    expect(cyclicChildrenSnap.layers[0]!.features.every((f) => f.mesh !== null)).toBe(true);

    // 64-level chain resolves iteratively in O(V + E) with only the leaf rendered.
    const depth = 64;
    const chain = Array.from({ length: depth }, (_, i) => featureNode(
      `n-${i}`,
      i === 0 ? 'Building' : 'BuildingPart',
      10 + i,
      i === 0 ? [] : [`n-${i - 1}`],
      i === depth - 1 ? [] : [`n-${i + 1}`],
    ));
    const deepSnap = await prepare({ ...base, features: chain }, source, 'EPSG:32632', {
      mode: 'source-heights',
      extrude: stubExtrude,
    });
    for (let i = 0; i < depth - 1; i++) {
      expect(deepSnap.layers[0]!.features.find((f) => f.sourceObjectId === `n-${i}`)!.mesh).toBeNull();
    }
    expect(deepSnap.layers[0]!.features.find((f) => f.sourceObjectId === `n-${depth - 1}`)!.mesh).not.toBeNull();
    expect(deepSnap.originHeight?.reason).toContain('(1 extruded, 0 visibly estimated)');

    // Deep refused chain (512 levels where every descendant is refused and only the root succeeds):
    // incremental parent propagation keeps cumulative work O(V + E) across all 512 waves.
    const refusedDepth = 512;
    const refusedChain = Array.from({ length: refusedDepth }, (_, i) => featureNode(
      `r-${i}`,
      i === 0 ? 'Building' : 'BuildingPart',
      10 + i,
      i === 0 ? [] : [`r-${i - 1}`],
      i === refusedDepth - 1 ? [] : [`r-${i + 1}`],
    ));
    let refusedCalls = 0;
    const refusedChainSnap = await prepare({ ...base, features: refusedChain }, source, 'EPSG:32632', {
      mode: 'source-heights',
      extrude: (json) => {
        refusedCalls++;
        if (!json.includes('"id":"r-0"')) throw new Error('degenerate descendant');
        return stubExtrude(json);
      },
    });
    expect(refusedCalls).toBe(refusedDepth);
    expect(refusedChainSnap.layers[0]!.features.find((f) => f.sourceObjectId === 'r-0')!.mesh).not.toBeNull();
    expect(refusedChainSnap.layers[0]!.issues.filter((i) => i.code === 'footprint-massing-refused')).toHaveLength(refusedDepth - 1);
    expect(refusedChainSnap.originHeight?.reason).toContain('(1 extruded, 0 visibly estimated)');

    // Deep all-refused chain alongside an unrelated building U: U survives with every chain
    // refusal diagnostic preserved and strictly linear extrude calls (no quadratic rescans).
    const allRefusedWithU = [featureNode('unrelated-u', 'Building', 18, [], []), ...structuredClone(refusedChain)];
    let withUCalls = 0;
    const withUSnap = await prepare({ ...base, features: allRefusedWithU }, source, 'EPSG:32632', {
      mode: 'source-heights',
      extrude: (json) => {
        withUCalls++;
        if (json.includes('"id":"r-')) throw new Error('degenerate chain node');
        return stubExtrude(json);
      },
    });
    expect(withUCalls).toBe(refusedDepth + 2); // primary batch + 2 bisection calls on [unrelated-u, r-511] + 511 fallback waves
    expect(withUSnap.layers[0]!.features.find((f) => f.sourceObjectId === 'unrelated-u')!.mesh).not.toBeNull();
    expect(withUSnap.layers[0]!.issues.filter((i) => i.code === 'footprint-massing-refused')).toHaveLength(refusedDepth);
    expect(withUSnap.originHeight?.reason).toContain('(1 extruded, 0 visibly estimated)');

    // Deep all-refused chain with no other succeeding feature propagates the refusal error.
    await expect(prepare({ ...base, features: structuredClone(refusedChain.slice(0, 64)) }, source, 'EPSG:32632', {
      mode: 'source-heights',
      extrude: () => { throw new Error('all chain nodes refused'); },
    })).rejects.toThrow(/all chain nodes refused/);
  });

  it('preserves unrelated extruded buildings when all fallback parents are refused while still propagating all-failed and hard errors', async () => {
    const base = intermediate();
    const withUnrelated: CityModelData = {
      ...base,
      features: [
        featureNode('unrelated-u', 'Building', 18, [], []),
        featureNode('parent-p', 'Building', 20, [], ['child-p']),
        featureNode('child-p', 'BuildingPart', 14, ['parent-p'], []),
        featureNode('parent-q', 'Building', 22, [], ['child-q']),
        featureNode('child-q', 'BuildingPart', 12, ['parent-q'], []),
      ],
    };

    // Unrelated U succeeds; children and fallback parents of P and Q are all refused.
    const snap = await prepare(structuredClone(withUnrelated), source, 'EPSG:32632', {
      mode: 'source-heights',
      extrude: (json) => {
        for (const bad of ['child-p', 'child-q', 'parent-p', 'parent-q']) {
          if (json.includes(`"id":"${bad}"`)) throw new Error(`refused ${bad}`);
        }
        return stubExtrude(json);
      },
    });
    const layer = snap.layers[0]!;
    const feat = (id: string) => layer.features.find((f) => f.sourceObjectId === id)!;
    expect(feat('unrelated-u').mesh).not.toBeNull();
    expect((feat('unrelated-u').attributes as { FootprintPreview: { Attributes: Record<string, unknown> } }).FootprintPreview.Attributes.height_provenance).toBe('source-attribute');
    for (const bad of ['child-p', 'child-q', 'parent-p', 'parent-q']) {
      expect((feat(bad).attributes as { FootprintPreview: { Attributes: Record<string, unknown> } }).FootprintPreview.Attributes.refused_massing_parts).toBe(1);
    }
    const refusalText = layer.issues.filter((i) => i.code === 'footprint-massing-refused').map((i) => i.message).join('\n');
    for (const bad of ['child-p', 'child-q', 'parent-p', 'parent-q']) expect(refusalText).toContain(`refused ${bad}`);
    expect(snap.originHeight?.reason).toContain('(1 extruded, 0 visibly estimated)');

    // Without unrelated U, when all children and both fallback parents are refused, propagate the refusal.
    const allFailed: CityModelData = { ...base, features: structuredClone(withUnrelated.features.slice(1)) };
    await expect(prepare(allFailed, source, 'EPSG:32632', {
      mode: 'source-heights',
      extrude: () => { throw new Error('massing kernel refused all'); },
    })).rejects.toThrow(/massing kernel refused all/);

    // Hard errors during the fallback batch must still propagate immediately even when U succeeded.
    await expect(prepare(structuredClone(withUnrelated), source, 'EPSG:32632', {
      mode: 'source-heights',
      extrude: (json) => {
        if (json.includes('"id":"child-p"') || json.includes('"id":"child-q"')) throw new Error('refused child');
        if (json.includes('"id":"parent-p"') || json.includes('"id":"parent-q"')) return '{not-valid-json';
        return stubExtrude(json);
      },
    })).rejects.toThrow(/invalid JSON/i);
  });
});

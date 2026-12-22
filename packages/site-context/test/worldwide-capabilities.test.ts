/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import {
  contextSnapshotFromFootprintIntermediate,
  FOOTPRINT_PREVIEW_ADAPTER_ID,
  GLOBAL_ELEVATION_ADAPTER_ID,
  planContext,
  planCorridorPolyline,
  PLATEAU_ADAPTER_ID,
  preparePlateauCityGmlContext,
  readElevationMosaic,
  splitDatelineBounds,
  summarizeCorridorCoverage,
  WORLDWIDE_CONTEXT_CATALOG,
} from '../src/index.js';
import * as siteContext from '../src/index.js';

describe('worldwide context catalog, PLATEAU reuse, dateline relief, massing & corridors', () => {
  it('plans regional providers in CH/NL/JP and falls back to global Copernicus + footprint preview elsewhere', () => {
    const { THREE_D_BAG_AREA_ADAPTER_ID } = siteContext;
    const allAdapters = ['swiss-v1', THREE_D_BAG_AREA_ADAPTER_ID, PLATEAU_ADAPTER_ID, GLOBAL_ELEVATION_ADAPTER_ID, FOOTPRINT_PREVIEW_ADAPTER_ID];
    const allCaps = ['cityjson-2.0', '3dbag-rd-area', 'citygml-2.0', 'elevation-relay', 'footprint-service'];

    // Zurich -> swisstopo preferred over Copernicus
    const ch = planContext({ bounds: [8.53, 47.36, 8.55, 47.38], layers: ['terrain', 'buildings'], availableAdapters: allAdapters, availableCapabilities: allCaps }, WORLDWIDE_CONTEXT_CATALOG);
    expect(ch.layers[0].patches[0].choices[0].providerId).toBe('swisstopo');
    expect(ch.layers[0].patches[0].choices.some((c) => c.providerId === 'copernicus')).toBe(true);

    const nl = planContext({ bounds: [4.88, 52.36, 4.9, 52.38], layers: ['buildings'], availableAdapters: allAdapters, availableCapabilities: allCaps }, WORLDWIDE_CONTEXT_CATALOG);
    expect(nl.layers[0].patches[0].choices[0].adapterId).toBe(THREE_D_BAG_AREA_ADAPTER_ID);
    expect(nl.layers[0].gaps.some(gap => gap.reason === 'coverage-hint')).toBe(true);

    // Tokyo -> PLATEAU buildings + Copernicus terrain
    const jp = planContext({ bounds: [139.75, 35.67, 139.77, 35.69], layers: ['terrain', 'buildings'], availableAdapters: allAdapters, availableCapabilities: allCaps }, WORLDWIDE_CONTEXT_CATALOG);
    expect(jp.layers.find((l) => l.kind === 'terrain')?.patches[0].choices[0].providerId).toBe('copernicus');
    expect(jp.layers.find((l) => l.kind === 'buildings')?.patches[0].choices[0].providerId).toBe('plateau');

    // Osaka (outside Japan Plane Rectangular Zone IX / EPSG:6677) -> must not select Zone IX PLATEAU
    const osaka = planContext({ bounds: [135.49, 34.68, 135.51, 34.70], layers: ['terrain', 'buildings'], availableAdapters: allAdapters, availableCapabilities: allCaps }, WORLDWIDE_CONTEXT_CATALOG);
    expect(osaka.layers.find((l) => l.kind === 'buildings')?.patches[0].choices.some((c) => c.providerId === 'plateau')).toBe(false);

    // Cape Town (southern hemisphere) -> Copernicus terrain + Overture footprint preview
    const za = planContext({ bounds: [18.41, -33.93, 18.43, -33.91], layers: ['terrain', 'buildings'], availableAdapters: allAdapters, availableCapabilities: allCaps }, WORLDWIDE_CONTEXT_CATALOG);
    expect(za.layers.find((l) => l.kind === 'terrain')?.patches[0].choices[0].providerId).toBe('copernicus');
    expect(za.layers.find((l) => l.kind === 'buildings')?.patches[0].choices[0].providerId).toBe('overture');

    // Published catalog must never hardcode localhost endpoints.
    for (const ds of WORLDWIDE_CONTEXT_CATALOG.datasets) {
      expect(ds.endpoint.hosts).not.toContain('localhost');
      expect(ds.endpoint.urls.some((u) => u.includes('localhost'))).toBe(false);
    }
  });

  it('wraps a Rust-decoded PLATEAU CityGML model with JGD2011 EPSG:6677/6695 and CC BY 4.0 attribution', async () => {
    const snap = await preparePlateauCityGmlContext({
      meshCode: '53394525',
      model: {
        version: '2.0',
        metadata: { referenceSystem: 'EPSG:6677', verticalCrs: 'EPSG:6695' },
        complete: true,
        diagnostics: [],
        features: [{
          id: 'bldg_tokyo_1',
          object_type: 'Building',
          parents: [],
          children: [],
          attributes: { usage: 'office' },
          origin: [-6000, -35000, 12],
          mesh: {
            positions: [0, 0, 0, 10, 0, 0, 10, 10, 0],
            normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
            indices: [0, 1, 2],
            parts: [{ name: 'roof', first_index: 0, index_count: 3, geometry_index: 0, surface_index: 0, boundary_path: [], lod: '2', semantic: { type: 'RoofSurface' } }],
          },
        }],
      },
    });
    expect(snap.frame.crs).toBe('EPSG:6677');
    expect(snap.sources[0].providerId).toBe('plateau');
    expect(snap.layers[0].attribution[0].licence).toBe('CC BY 4.0');
    await expect(preparePlateauCityGmlContext({ meshCode: 'bad', model: { version: '2.0', metadata: {}, complete: true, diagnostics: [], features: [] } })).rejects.toThrow();
  });

  it('splits antimeridian elevation requests into ordered west/east partitions under one budget', async () => {
    expect(splitDatelineBounds([179.5, -18, -179.5, -17])).toEqual([[179.5, -18, 180, -17], [-180, -18, -179.5, -17]]);
    expect(splitDatelineBounds([7, 46, 8, 47])).toEqual([[7, 46, 8, 47]]);

    const res = await readElevationMosaic({ bounds: [179.5, -18, -179.5, -17], splitDateline: true });
    expect(res.grids).toHaveLength(0);
    // Both partitions report explicit outside-source gaps rather than dateline-split-required.
    expect(res.gaps.every((g) => g.code === 'outside-source')).toBe(true);
    expect(res.gaps.length).toBeGreaterThanOrEqual(2);
  });

  it('supports opt-in footprint massing with explicit estimated-height tags while preserving WKB', async () => {
    const intermediate = {
      version: '2.0',
      complete: true,
      diagnostics: [],
      metadata: {
        artifact_kind: 'context-footprint-intermediate-v1',
        horizontal_crs: 'OGC:CRS84',
        height_reference: 'unknown',
        massing: 'disabled',
        trusted_placement: false,
        attribution: 'Overture test',
      },
      features: [{
        id: 'b-est',
        object_type: 'Building',
        parents: [],
        children: [],
        attributes: { source_wkb_hex: '0103000000', source_height: null, source_min_height: null },
        origin: [8.54, 47.37, 0],
        mesh: {
          positions: [0, 0, 0, 0.0001, 0, 0, 0.0001, 0.0001, 0],
          normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
          indices: [0, 1, 2],
          parts: [{ name: 'footprint', first_index: 0, index_count: 3, geometry_index: 0, surface_index: 0, boundary_path: [], lod: '0', semantic: null }],
        },
      }],
    };
    const snap = await contextSnapshotFromFootprintIntermediate(
      intermediate,
      { id: 'overture', name: 'Overture' },
      'EPSG:32632',
      {
        mode: 'estimated',
        estimatedHeightMetres: 12,
        extrude: (json) => {
          const items = JSON.parse(json) as Array<{ id: string; height: { kind: string; height_m: number } }>;
          return JSON.stringify(items.map((item) => ({
            id: item.id,
            origin: [465000, 5246000, 0],
            positions: [0, 0, 0, 10, 0, 0, 10, 10, item.height.height_m],
            normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
            indices: [0, 1, 2],
            estimated: item.height.kind === 'estimated',
            height_provenance: item.height.kind === 'estimated' ? 'estimated-massing' : 'source-attribute-relative',
            height_m: item.height.height_m,
            min_height_m: 0,
          })));
        },
      },
    );
    const feature = snap.layers[0].features[0];
    const previewAttrs = (feature.attributes as Record<string, { Attributes: Record<string, unknown> }>).FootprintPreview.Attributes;
    expect(previewAttrs.estimated_height).toBe(true);
    expect(previewAttrs.height_provenance).toBe('estimated-massing');
    expect(snap.originHeight?.reason).toContain('OPT-IN MASSING PREVIEW');
  });

  it('extracts WKB holes and MultiPolygons cleanly, maps roof/wall parts, and seats on terrain elevation', async () => {
    const encodeRing = (pts: Array<[number, number]>): Uint8Array => {
      const buf = new ArrayBuffer(4 + pts.length * 16);
      const view = new DataView(buf);
      view.setUint32(0, pts.length, true);
      pts.forEach(([x, y], i) => {
        view.setFloat64(4 + i * 16, x, true);
        view.setFloat64(12 + i * 16, y, true);
      });
      return new Uint8Array(buf);
    };
    const encodePolygon = (rings: Array<Array<[number, number]>>): Uint8Array => {
      const chunks = rings.map(encodeRing);
      const total = 9 + chunks.reduce((s, c) => s + c.length, 0);
      const out = new Uint8Array(total);
      const view = new DataView(out.buffer);
      view.setUint8(0, 1);
      view.setUint32(1, 3, true);
      view.setUint32(5, rings.length, true);
      let off = 9;
      for (const c of chunks) { out.set(c, off); off += c.length; }
      return out;
    };
    const encodeMultiPolygon = (polys: Array<Array<Array<[number, number]>>>): string => {
      const members = polys.map(encodePolygon);
      const total = 9 + members.reduce((s, m) => s + m.length, 0);
      const out = new Uint8Array(total);
      const view = new DataView(out.buffer);
      view.setUint8(0, 1);
      view.setUint32(1, 6, true);
      view.setUint32(5, polys.length, true);
      let off = 9;
      for (const m of members) { out.set(m, off); off += m.length; }
      return Array.from(out, (b) => b.toString(16).padStart(2, '0')).join('');
    };

    const wkbHex = encodeMultiPolygon([
      // Wing 1 with interior courtyard hole
      [
        [[8.54, 47.37], [8.541, 47.37], [8.541, 47.371], [8.54, 47.371], [8.54, 47.37]],
        [[8.5403, 47.3703], [8.5403, 47.3707], [8.5407, 47.3707], [8.5407, 47.3703], [8.5403, 47.3703]],
      ],
      // Wing 2 disjoint
      [
        [[8.542, 47.37], [8.543, 47.37], [8.543, 47.371], [8.542, 47.371], [8.542, 47.37]],
      ],
    ]);

    const intermediate = {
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
        id: 'courtyard-complex',
        object_type: 'Building',
        parents: [],
        children: [],
        attributes: { source_wkb_hex: wkbHex, source_height: 15, source_min_height: null },
        origin: [8.54, 47.37, 0],
        mesh: {
          positions: [0, 0, 0, 0.001, 0, 0, 0.001, 0.001, 0],
          normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
          indices: [0, 1, 2],
          parts: [{ name: 'footprint', first_index: 0, index_count: 3, geometry_index: 0, surface_index: 0, boundary_path: [], lod: '0', semantic: null }],
        },
      }],
    };

    const capturedInputs: Array<{ id: string; rings: Array<Array<[number, number]>> }> = [];
    const snap = await contextSnapshotFromFootprintIntermediate(
      intermediate,
      { id: 'overture', name: 'Overture' },
      'EPSG:32632',
      {
        mode: 'source-heights',
        sampleGroundElevation: () => 408.5,
        foundationDepthMetres: 2.0,
        extrude: async (json) => {
          const items = JSON.parse(json) as Array<{ id: string; rings: Array<Array<[number, number]>>; height: { height_m: number } }>;
          capturedInputs.push(...items);
          return JSON.stringify(items.map((item, idx) => ({
            id: item.id,
            origin: [item.rings[0][0][0], item.rings[0][0][1], 0],
            positions: [
              // Roof triangle at z = height_m
              0, 0, item.height.height_m, 10, 0, item.height.height_m, 10, 10, item.height.height_m,
              // Wall triangle from z = 0 to z = height_m
              0, 0, 0, 10, 0, 0, 10, 0, item.height.height_m,
            ],
            normals: [
              0, 0, 1, 0, 0, 1, 0, 0, 1,
              0, -1, 0, 0, -1, 0, 0, -1, 0,
            ],
            indices: [0, 1, 2, 3, 4, 5],
            parts: [
              { name: 'roof', first_index: 0, index_count: 3 },
              { name: 'wall', first_index: 3, index_count: 3 },
            ],
            estimated: false,
            height_provenance: 'source-attribute-relative',
            height_m: item.height.height_m + idx * 0,
            min_height_m: 0,
          })));
        },
      },
    );

    // MultiPolygon emitted 2 parts; Wing 1 retained outer + hole ring (2 rings).
    expect(capturedInputs).toHaveLength(2);
    expect(capturedInputs[0].rings).toHaveLength(2);
    expect(capturedInputs[1].rings).toHaveLength(1);

    const feature = snap.layers[0].features[0];
    expect(feature.origin[2]).toBeCloseTo(408.5, 4);
    // Merged parts coalesce all roofs then all walls for viewer shading.
    expect(feature.mesh!.parts).toEqual([
      { name: 'roof', firstIndex: 0, indexCount: 6 },
      { name: 'wall', firstIndex: 6, indexCount: 6 },
    ]);
    // Foundation skirt lowered base Z=0 vertices to -2.0 relative to ground origin (408.5).
    const zs = Array.from(feature.mesh!.positions).filter((_, i) => i % 3 === 2);
    expect(Math.min(...zs)).toBeCloseTo(-2.0, 4);
    expect(Math.max(...zs)).toBeCloseTo(15.0, 4);
    expect(snap.originHeight?.reason).toContain('seated on sampled terrain');
  });

  it('delegates corridor planning to the Rust JSON bridge and summarizes chainage receipts', () => {
    const plan = planCorridorPolyline(
      [[0, 0], [100, 0]],
      {
        frame: { id: 'EPSG:32632', qualification: 'test', geographic_bounds: [8, 47, 9, 48], metric_bounds: [-100, -100, 200, 100] },
        distance_range_m: [0, 100],
        half_width_m: 20,
        chord_error_m: 0.5,
        max_step_m: 50,
        max_evaluations: 1000,
        max_work_units: 1000,
        max_windows: 50,
        partitions: [
          { source: 's1', frame_id: 'EPSG:32632', distance_range_m: [0, 50] },
          { source: 's2', frame_id: 'EPSG:32632', distance_range_m: [50, 100] },
        ],
      },
      () => JSON.stringify({
        frame: { id: 'EPSG:32632', qualification: 'test', geographic_bounds: [8, 47, 9, 48], metric_bounds: [-100, -100, 200, 100] },
        windows: [
          { source: 's1', frame_id: 'EPSG:32632', start: { distance_m: 0, xy_m: [0, 0], station_m: null }, end: { distance_m: 50, xy_m: [50, 0], station_m: null }, bounds_m: [-20, -20, 70, 20] },
          { source: 's2', frame_id: 'EPSG:32632', start: { distance_m: 50, xy_m: [50, 0], station_m: null }, end: { distance_m: 100, xy_m: [100, 0], station_m: null }, bounds_m: [30, -20, 120, 20] },
        ],
        evaluations: 10,
        work_units: 10,
        stop: 'complete',
        planned_distance_end_m: 100,
        omitted_distance_range_m: null,
        half_width_m: 20,
        chord_error_m: 0.5,
      }),
    );
    const summary = summarizeCorridorCoverage(plan, new Set([0]));
    expect(summary.complete).toBe(false);
    expect(summary.receivedRanges).toEqual([[0, 50]]);
    expect(summary.omittedRanges).toEqual([[50, 100]]);
  });
});

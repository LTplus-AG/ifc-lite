/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The scan outline (#6871) through the real wasm engine, from slab points in
 * drawing space to the rings the canvas draws and the DXF export writes:
 * a 6 m × 4 m room scanned on both wall faces comes back as an outer ring and
 * a hole on the true faces, and the DXF puts them on the SCAN-OUTLINE layer
 * at exactly the georeferenced coordinates the cut itself gets (one shared
 * `buildDxfExportTransform`). Skips (never fails) when
 * `packages/wasm/pkg/ifc-lite_bg.wasm` is not built on this host.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ensureWasm, roomSlab } from '@/test/scan-slab-fixture';
import { exportToDXF, parseDxf, DEFAULT_SECTION_CONFIG, type Drawing2D, type DxfEntity } from '@ifc-lite/drawing-2d';
import type { GeometryResult } from '@ifc-lite/geometry';
import { buildDxfExportTransform } from '@/hooks/dxfExportGeoref';
import { runScanOutlineJob, type ScanOutlineSource } from './scan-outline-job';
import { selectScanBand, type ScanSectionPlane } from '@/hooks/scanSectionMath';
import { scanOutlineDxfLayers, traceScanOutlineLayer, SCAN_OUTLINE_DXF_LAYER } from './scan-outline';

const FACES_X = [20, 26, 19.8, 26.2];
const FACES_Y = [30, 34, 29.8, 34.2];
const faceDistance = (p: { x: number; y: number }) =>
  Math.min(...FACES_X.map((x) => Math.abs(p.x - x)), ...FACES_Y.map((y) => Math.abs(p.y - y)));

describe('scan outline through the real wasm engine (#6871)', () => {
  it('traces the room as an outer ring and a hole on the true wall faces', (t) => {
    if (!ensureWasm(t)) return;
    const layer = traceScanOutlineLayer(roomSlab(), 0.3);
    assert.deepEqual(layer.rings.map((r) => r.length), [4, 4]);
    assert.deepEqual(layer.holes, [false, true]);
    assert.equal(layer.diagnostics.ringCount, 2);
    for (const p of layer.rings.flat()) {
      assert.ok(faceDistance(p) < 0.015, `vertex (${p.x}, ${p.y}) is ${faceDistance(p)} m off the walls`);
    }
  });

  it('writes the rings on their own DXF layer through the cut\'s georeference transform', (t) => {
    if (!ensureWasm(t)) return;
    const layer = traceScanOutlineLayer(roomSlab(), 0.3);
    const coordinateInfo = {
      wasmRtcOffset: { x: 1000, y: 2000, z: 0 },
      originShift: { x: 3, y: 0, z: -7 },
    } as unknown as GeometryResult['coordinateInfo'];
    const transform = buildDxfExportTransform({
      coordinateInfo,
      sectionAxis: 'down',
      isCustomPlane: false,
      flipped: false,
      georeference: {
        mapConversion: {
          id: 1, sourceCRS: 1, targetCRS: 1, eastings: 2_600_000, northings: 1_200_000,
          orthogonalHeight: 0, xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1,
        },
        projectedCRS: { id: 1, name: 'EPSG:2056', mapUnit: 'METRE', mapUnitScale: 1 },
        lengthUnitScale: 1,
      },
    });
    const drawing: Drawing2D = {
      config: { ...DEFAULT_SECTION_CONFIG, plane: { axis: 'y', position: 0, flipped: false }, scale: 100 },
      lines: [], cutPolygons: [], projectionPolygons: [],
      bounds: { min: { x: 0, y: 0 }, max: { x: 30, y: 40 } },
      stats: {
        cutLineCount: 0, projectionLineCount: 0, hiddenLineCount: 0, silhouetteLineCount: 0,
        polygonCount: 0, totalTriangles: 0, processingTimeMs: 0,
      },
    };
    const doc = parseDxf(exportToDXF(drawing, { coordinateTransform: transform, polylineLayers: scanOutlineDxfLayers(layer) }));
    const polys = doc.entities.filter((e): e is Extract<DxfEntity, { kind: 'polyline' }> => e.kind === 'polyline');
    assert.equal(polys.length, 2);
    polys.forEach((poly, r) => {
      assert.equal(poly.layer, SCAN_OUTLINE_DXF_LAYER);
      assert.equal(poly.closed, true);
      poly.vertices.forEach((v, k) => {
        // A plan's drawing Y is negated by `exportToDXF` before the transform (#12563).
        const p = layer.rings[r][k];
        const want = transform({ x: p.x, y: -p.y });
        assert.ok(Math.abs(v.x - want.x) < 1e-6 && Math.abs(v.y - want.y) < 1e-6, `ring ${r} vertex ${k}`);
      });
    });
    // Map coordinates, not drawing coordinates: E = 2 600 000 + 1003 + x.
    assert.ok(polys[0].vertices.every((v) => v.x > 2_600_000 && v.y > 1_200_000));
  });

  it('gives no layer for an empty slab', (t) => {
    if (!ensureWasm(t)) return;
    const layer = traceScanOutlineLayer(new Float32Array(), 0.3);
    assert.equal(layer.rings.length, 0);
    assert.deepEqual(scanOutlineDxfLayers(layer), []);
  });
});

// #10094 item 2: noiseless dense faces make the traced vertices measurable
// against the actual band dots, without an algorithm fitting tolerance.
describe('scan outline shared precision frame (#10094 item 2)', () => {
  function source(tx: number, tz: number): ScanOutlineSource {
    const positions: number[] = [];
    const faces = [
      [0, 0, 6, 0], [6, 0, 6, 4], [6, 4, 0, 4], [0, 4, 0, 0],
      [-0.2, -0.2, 6.2, -0.2], [6.2, -0.2, 6.2, 4.2],
      [6.2, 4.2, -0.2, 4.2], [-0.2, 4.2, -0.2, -0.2],
    ];
    for (const [x0, y0, x1, y1] of faces) {
      const steps = Math.round(Math.hypot(x1 - x0, y1 - y0) * 1000);
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        positions.push(x0 + t * (x1 - x0), 1, -(y0 + t * (y1 - y0)));
      }
    }
    return {
      positions: new Float32Array(positions), count: positions.length / 3,
      model: new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, tx, 0, tz, 1]),
      modelOutputsRenderFrame: true,
    };
  }

  for (const flipped of [false, true]) {
    it(`restores map-scale rings onto the dots within 1 mm, flipped=${flipped}`, (t) => {
      if (!ensureWasm(t)) return;
      let localRings: { x: number; y: number }[][] = [];
      for (const offset of [0, 2_600_000]) {
        // An empty first source must not pin the shared anchor to zero.
        // Two rooms with distinct placements exercise a single merged frame.
        const sources: ScanOutlineSource[] = [
          { positions: new Float32Array(), count: 0 },
          source(offset + 0.123, -offset - 0.067),
          source(offset + 8.157, -offset - 0.089),
        ];
        const plane: ScanSectionPlane = { axis: 'y', position: 1, flipped };
        const job = { sources, coordinateInfo: undefined, plane, thickness: 0.2, maxGap: 0.3 };
        const layer = runScanOutlineJob(job);
        assert.equal(layer.rings.length, 4, 'both rooms and their holes survive the merged trace');
        const dots = sources.flatMap((sample) => selectScanBand({
          ...job, sample, model: sample.model, modelOutputsRenderFrame: true,
        }).points.map((p) => p.point));
        for (const p of layer.rings.flat()) {
          const nearest = dots.reduce((best, dot) => Math.min(best, Math.hypot(dot.x - p.x, dot.y - p.y)), Infinity);
          assert.ok(nearest < 0.001, `outline vertex is ${nearest} m off the band dots at ${offset}`);
        }
        if (offset === 0) localRings = layer.rings;
        else {
          assert.deepEqual(layer.rings.map((r) => r.length), localRings.map((r) => r.length));
          layer.rings.forEach((ring, r) => ring.forEach((p, k) => {
            const local = localRings[r][k];
            assert.ok(Math.abs(p.x - (flipped ? -offset : offset) - local.x) < 0.001);
            assert.ok(Math.abs(p.y + offset - local.y) < 0.001);
          }));
        }
      }
    });
  }
});

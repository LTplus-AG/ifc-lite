/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCoverageVerdict,
  computeProductVolumeM3,
  geoMean,
  interleavedOrder,
  isExcludedType,
  median,
} from './engine-bench-metrics.mjs';
import { buildRatioSvg, escapeHtml, renderHtmlReport } from './engine-bench-chart.mjs';
import { aggregateEngine, computeFileRatios } from './engine-bench-summary.mjs';
import { concatU32 } from './engine-bench-wasm-pool.mjs';
import {
  extractPrepassSpanLists,
  mergeShardStyleSlices,
  PREPASS_CLASS_REL_VOIDS,
  PREPASS_CLASS_STYLED_ITEM,
  stitchShards,
} from './engine-bench-wasm-sharded.mjs';

function makeUnitCube(ox = 0, oy = 0, oz = 0, scale = 1) {
  const s = scale;
  const positions = new Float32Array([
    ox, oy, oz,
    ox + s, oy, oz,
    ox + s, oy + s, oz,
    ox, oy + s, oz,
    ox, oy, oz + s,
    ox + s, oy, oz + s,
    ox + s, oy + s, oz + s,
    ox, oy + s, oz + s,
  ]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, // -Z
    4, 5, 6, 4, 6, 7, // +Z
    0, 1, 5, 0, 5, 4, // -Y
    2, 3, 7, 2, 7, 6, // +Y
    1, 2, 6, 1, 6, 5, // +X
    0, 4, 7, 0, 7, 3, // -X
  ]);
  return { positions, indices };
}

describe('engine-bench-metrics', () => {
  it('computes exact volume of unit and scaled cubes', () => {
    const unit = makeUnitCube();
    assert.ok(Math.abs(computeProductVolumeM3([unit]) - 1.0) < 1e-9);

    const scaled = makeUnitCube(0, 0, 0, 2.5);
    assert.ok(Math.abs(computeProductVolumeM3([scaled]) - 15.625) < 1e-9);
  });

  it('preserves volume accuracy at 5000 km georeferenced coordinates via centroid shift', () => {
    const unit = makeUnitCube(0, 0, 0, 1.0);
    const vol = computeProductVolumeM3([{
      positions: unit.positions,
      indices: unit.indices,
      origin: [5_000_000, 4_200_000, 300],
    }]);
    assert.ok(Math.abs(vol - 1.0) < 1e-6, `expected 1.0, got ${vol}`);
  });

  it('handles web-ifc stride=6 interleaved positions+normals with 4x4 transform matrix', () => {
    const unit = makeUnitCube(0, 0, 0, 1.0);
    const interleaved = new Float32Array((unit.positions.length / 3) * 6);
    for (let i = 0; i < unit.positions.length / 3; i++) {
      interleaved[i * 6] = unit.positions[i * 3];
      interleaved[i * 6 + 1] = unit.positions[i * 3 + 1];
      interleaved[i * 6 + 2] = unit.positions[i * 3 + 2];
      interleaved[i * 6 + 5] = 1; // dummy normal
    }
    // Column-major scale(2, 3, 4) + translate(10, 20, 30)
    const matrix = [
      2, 0, 0, 0,
      0, 3, 0, 0,
      0, 0, 4, 0,
      10, 20, 30, 1,
    ];
    const vol = computeProductVolumeM3([{ positions: interleaved, indices: unit.indices, stride: 6, matrix }]);
    assert.ok(Math.abs(vol - 24.0) < 1e-6, `expected 24.0, got ${vol}`);
  });

  it('matches canonical exclude set case-insensitively', () => {
    assert.equal(isExcludedType('IfcSpace'), true);
    assert.equal(isExcludedType('IFCOPENINGELEMENT'), true);
    assert.equal(isExcludedType('IfcBuildingStorey'), true);
    assert.equal(isExcludedType('IfcWall'), false);
    assert.equal(isExcludedType('IfcSlab'), false);
  });

  it('enforces geometry completeness against reference', () => {
    const ref = { products: 100, triangles: 10000, volumeM3: 500 };
    const ok = computeCoverageVerdict({ products: 100, triangles: 10500, volumeM3: 502 }, ref);
    assert.equal(ok.counts, true);

    const skippedProds = computeCoverageVerdict({ products: 80, triangles: 10000, volumeM3: 500 }, ref);
    assert.equal(skippedProds.counts, false);
    assert.match(skippedProds.reason, /products/);

    const skippedVol = computeCoverageVerdict({ products: 100, triangles: 10000, volumeM3: 400 }, ref);
    assert.equal(skippedVol.counts, false);
    assert.match(skippedVol.reason, /vol/);

    // Handles IfcOpenShell IFCPROJECTLIBRARY unit-scale outlier + OCCT over-subdivision
    const iosUnitBug = { products: 2, triangles: 1376, volumeM3: 111.9 };
    const webRef = { products: 2, triangles: 280, volumeM3: 0.0118 };
    const ours = { products: 2, triangles: 400, volumeM3: 0.012 };
    const crossChecked = computeCoverageVerdict(ours, iosUnitBug, { altReference: webRef });
    assert.equal(crossChecked.counts, true);
  });

  it('computes medians, geometric means, and rotated interleaving order', () => {
    assert.equal(median([9, 1, 5]), 5);
    assert.equal(median([10, 2, 4, 8]), 6);
    assert.equal(median([]), null);
    assert.ok(Math.abs(geoMean([2, 8]) - 4) < 1e-9);
    assert.deepEqual(interleavedOrder(['a', 'b', 'c'], 0), ['a', 'b', 'c']);
    assert.deepEqual(interleavedOrder(['a', 'b', 'c'], 1), ['b', 'c', 'a']);
    assert.deepEqual(interleavedOrder(['a', 'b', 'c'], 2), ['c', 'a', 'b']);
  });
});

describe('engine-bench-chart', () => {
  it('renders SVG and HTML with 5x goal line, before/after comparison, and HTML escaping', () => {
    const makeReport = (ratio) => ({
      meta: { gitCommit: 'abc1234', threads: 8, loadAvgStart: [1.2, 1.0, 0.9] },
      results: [
        {
          rel: 'ara3d/AC20-<script>.ifc',
          sizeBytes: 2_500_000,
          engines: {
            ifclite_native_mt: { products: 83, triangles: 22000, volumeM3: 320.5, warmMs: { total: 100 / ratio } },
            ifclite_wasm_mt: { products: 83, triangles: 22000, volumeM3: 320.5, warmMs: { total: 150 / ratio } },
            ifclite_wasm_st: { products: 83, triangles: 22000, volumeM3: 320.5, warmMs: { total: 200 / ratio } },
            webifc: { products: 83, triangles: 21650, volumeM3: 318.0, warmMs: { total: 100 } },
            ifcopenshell_mt: { products: 83, triangles: 23494, volumeM3: 321.0, warmMs: { total: 120 } },
          },
          summary: {
            bestCompetitorWarm: { engine: 'webifc', ms: 100 },
            speedupsWarm: { ifclite_native_mt: ratio },
            coverage: { ifclite_native_mt: { counts: true, reason: 'ok' } },
          },
        },
      ],
    });

    const before = makeReport(2.0);
    const after = makeReport(6.25);
    const svg = buildRatioSvg(after.results, {
      engineKey: 'ifclite_native_mt',
      beforeMap: new Map(before.results.map((r) => [r.rel, r])),
    });
    assert.match(svg, /<svg/);
    assert.match(svg, /5x goal/);
    assert.match(svg, /6\.25x/);
    assert.ok(!svg.includes('<script>'), 'SVG must escape file names');

    const html = renderHtmlReport(after, { before });
    assert.match(html, /2\.00x -&gt;|2\.00x -> <strong>6\.25x<\/strong>/);
    assert.ok(!html.includes('AC20-<script>'), 'HTML must escape file names');
    assert.equal(escapeHtml('a<b>&"c"'), 'a&lt;b&gt;&amp;&quot;c&quot;');
  });
});

describe('engine-bench-summary & pool helpers', () => {
  it('aggregates cold/warm medians and computes ratios vs best competitor', () => {
    const nat = aggregateEngine([
      { version: '32', threads: 8, products: 83, vertices: 1000, triangles: 20000, mode: 'cold', tParseMs: 10, tGeomMs: 20, tTotalMs: 30, volumeM3: null },
      { version: '32', threads: 8, products: 83, vertices: 1000, triangles: 20000, mode: 'warm', tParseMs: 8, tGeomMs: 12, tTotalMs: 20, volumeM3: null },
      { version: '32', threads: 8, products: 83, vertices: 1000, triangles: 20000, mode: 'warm', tParseMs: 9, tGeomMs: 15, tTotalMs: 24, volumeM3: 305.1 },
    ], null);
    assert.equal(nat.coldMs.total, 30);
    assert.equal(nat.warmMs.total, 22);
    assert.equal(nat.volumeM3, 305.1);

    const web = aggregateEngine([
      { version: '0.0.81', threads: 1, products: 83, vertices: 1000, triangles: 21000, mode: 'warm', tParseMs: 15, tGeomMs: 95, tTotalMs: 110, volumeM3: 305.0 },
    ], null);
    const ios = aggregateEngine([
      { version: '0.9', threads: 8, products: 83, vertices: 1000, triangles: 22000, mode: 'warm', tParseMs: 50, tGeomMs: 40, tTotalMs: 90, volumeM3: 310.0 },
    ], null);
    const productIds = Array.from({ length: 83 }, (_, index) => index + 1);
    const summary = computeFileRatios({
      ifclite_native_mt: { ...nat, productIds },
      webifc: { ...web, productIds },
      ifcopenshell_mt: { ...ios, productIds },
    });
    assert.equal(summary.bestCompetitorWarm.engine, 'ifcopenshell_mt');
    assert.equal(summary.bestCompetitorWarm.ms, 90);
    assert.ok(Math.abs(summary.speedupsWarm.ifclite_native_mt - 90 / 22) < 1e-2);
    assert.equal(summary.coverage.ifclite_native_mt.counts, true);
  });

  it('requires the same product ids and compares each timing mode independently', () => {
    const sample = { products: 2, triangles: 24, volumeM3: 2, warmMs: { total: 1 } };
    const summary = computeFileRatios({
      ifclite_native_mt: { ...sample, productIds: [1, 2], coldMs: { total: 2 } },
      webifc: { ...sample, productIds: [1, 2] },
      ifcopenshell_mt: { ...sample, productIds: [1, 3] },
    });
    assert.equal(summary.coverage.ifclite_native_mt.counts, false);
    assert.match(summary.coverage.ifclite_native_mt.reason, /#3/);
    assert.equal(summary.bestCompetitorCold, null);
    assert.equal(summary.speedupsCold.ifclite_native_mt, null);
    assert.equal(computeCoverageVerdict(sample, null).counts, false);
    assert.equal(computeCoverageVerdict({ ...sample, volumeM3: null }, sample).counts, false);
  });

  it('concatenates Uint32Array job chunks in order', () => {
    const out = concatU32([new Uint32Array([1, 2, 3]), new Uint32Array([4, 5, 6])]);
    assert.deepEqual([...out], [1, 2, 3, 4, 5, 6]);
  });

  it('stitches worker shards, extracts class spans, and merges style slices first-wins', () => {
    const stitched = stitchShards([
      {
        ids: new Uint32Array([1, 2]),
        starts: new Uint32Array([10, 30]),
        lengths: new Uint32Array([15, 20]),
        classes: new Uint8Array([PREPASS_CLASS_STYLED_ITEM, 0x80 | PREPASS_CLASS_REL_VOIDS]),
        handoff: 60,
      },
      {
        ids: new Uint32Array([99, 3]),
        starts: new Uint32Array([45, 60]),
        lengths: new Uint32Array([10, 25]),
        classes: new Uint8Array([PREPASS_CLASS_STYLED_ITEM, PREPASS_CLASS_STYLED_ITEM]),
        handoff: -1,
      },
    ]);
    assert.ok(stitched);
    assert.deepEqual([...stitched.ids], [1, 2, 3]);
    assert.deepEqual([...stitched.starts], [10, 30, 60]);
    const spans = extractPrepassSpanLists(stitched.classes, stitched.ids, stitched.starts, stitched.lengths);
    assert.deepEqual([...spans.get(PREPASS_CLASS_STYLED_ITEM)], [1, 10, 15, 3, 60, 25]);
    assert.deepEqual([...spans.get(PREPASS_CLASS_REL_VOIDS)], [2, 30, 20]);

    const merged = mergeShardStyleSlices([
      {
        orphanIds: new Uint32Array([10]),
        orphanColors: new Float32Array([1, 0, 0, 1]),
        geomIds: new Uint32Array([20]),
        geomColors: new Float32Array([0, 1, 0, 1]),
      },
      {
        orphanIds: new Uint32Array([10, 11]),
        orphanColors: new Float32Array([0, 0, 1, 1, 0.5, 0.5, 0.5, 1]),
        geomIds: new Uint32Array([20]),
        geomColors: new Float32Array([0, 0, 0, 1]),
      },
    ]);
    assert.deepEqual([...merged.orphanIds], [10, 11]);
    assert.deepEqual([...merged.orphanColors], [1, 0, 0, 1, 0.5, 0.5, 0.5, 1]);
    assert.deepEqual([...merged.geomIds], [20]);
    assert.deepEqual([...merged.geomColors], [0, 1, 0, 1]);
  });
});

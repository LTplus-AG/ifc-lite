/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import { expect, it, vi } from 'vitest';
import { bafuCovers } from '../src/bafu/coverage.js';
import { BAFU_COVERAGE_RINGS, BAFU_COVERAGE_TOLERANCE } from '../src/bafu/coverage-data.js';
import { planSamples, resolveSampling, terrainSamplerFromGrid } from '../src/check/sampling.js';
import { chainIntoRing, closestBoundaryPoint, insideRing } from '../src/geom.js';
import { prepareFootprint } from '../src/region.js';
import type { MapPoint, TerrainGrid } from '../src/types.js';

it('matches a full national perimeter scan at band edges, holes and border offsets (#13918)', () => {
  const rings = BAFU_COVERAGE_RINGS.map(encoded => {
    const v = encoded.split(',').map(Number);
    let x = 0, y = 0;
    const ring: MapPoint[] = [];
    for (let i = 0; i < v.length; i += 2) {
      x += v[i];
      y += v[i + 1];
      ring.push({ x, y });
    }
    return ring;
  });
  const points: MapPoint[] = [{ x: NaN, y: 1_200_000 }, { x: 0, y: Infinity }];
  for (let y = 1_050_624; y < 1_310_720; y += 8192) {
    for (let x = 2_470_000; x < 2_860_000; x += 16000) points.push({ x, y });
  }
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i += Math.ceil(ring.length / 24)) {
      const { x, y } = ring[i];
      for (const dy of [-52, -51, 0, 51, 52]) points.push({ x, y: y + dy });
    }
  }
  const expected = points.map(p => {
    const nearest = closestBoundaryPoint(p, rings);
    if (!nearest || nearest.distance <= BAFU_COVERAGE_TOLERANCE) return null;
    return rings.filter(ring => insideRing(p, ring)).length % 2 === 1;
  });
  expect(points.map(bafuCovers)).toEqual(expected);
});

it('retains the first closest segment, non-finite distances and independent point results (#13918)', () => {
  const p = { x: 1, y: 1 };
  const ring = [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 2 }];
  const before = closestBoundaryPoint(p, [[], ring, ring]);
  ring[1].y = 2;
  expect(closestBoundaryPoint(p, [ring])?.distance).toBe(0);
  expect(before).toEqual({ point: { x: 1, y: 0 }, distance: 1, ring: 1 });
  expect(closestBoundaryPoint(p, [[{ x: NaN, y: 0 }], ring])?.distance).toBeNaN();
  expect(closestBoundaryPoint(p, [[]])).toBeNull();
});

it('joins reversed walls in input precedence without testing every unused endpoint (#13918)', () => {
  const nodes = Array.from({ length: 128 }, (_, i) => ({ x: i, y: i % 7 }));
  const lines = nodes.map((p, i) => {
    const next = nodes[(i + 1) % nodes.length];
    return i % 2 ? [next, p] : [p, next];
  });
  const shuffled = [lines[0], ...lines.slice(1).reverse()];
  const hypot = vi.spyOn(Math, 'hypot');
  let calls: number;
  let result: MapPoint[] | null;
  try {
    result = chainIntoRing(shuffled, 0);
    calls = hypot.mock.calls.length;
  } finally {
    hypot.mockRestore();
  }
  expect(result).toEqual(nodes);
  expect(calls).toBeLessThan(nodes.length * 4);
  // Both ends of a short detour qualify. Take the first line and its start,
  // even when a later endpoint is closer. The detour returns to the join.
  const a = { x: 1.125, y: 1 }, b = { x: 0.875, y: 1 };
  expect(chainIntoRing([lines[0], [a, b], ...shuffled.slice(1)], 0.125)).toEqual([nodes[0], nodes[1], b, ...nodes.slice(2)]);
  expect(chainIntoRing(shuffled.slice(1), 0)).toBeNull();
  expect(chainIntoRing(shuffled, NaN)).toBeNull();
  nodes[5].y = Infinity;
  expect(chainIntoRing(shuffled, 0)).toBeNull();
});

it('keeps node and cell-centre tap order, zero weights and live grid edits (#13918)', () => {
  const width = 257, height = 131;
  const values = Float32Array.from({ length: width * height }, (_, i) => i % 89 === 0 ? NaN : (i % 97 - 48) / 7);
  const grid: TerrainGrid = {
    width, height, values, sampling: 'node', crs: 'EPSG:2056', verticalCrs: 'EPSG:5728',
    origin: { x: 2_600_000, y: 1_200_000 }, resolution: 0.5,
  };
  for (const sampling of ['node', 'cell-centre'] as const) {
    grid.sampling = sampling;
    const shift = sampling === 'node' ? 0 : 0.5;
    const sampler = terrainSamplerFromGrid(grid);
    const sample = (x: number, y: number) => sampler.heightAt({
      x: grid.origin.x + (x + shift) / 2, y: grid.origin.y - (y + shift) / 2,
    });
    let mismatches = 0;
    for (let r = 0; r < height - 1; r++) for (let c = 0; c < width - 1; c++) {
      const i = r * width + c;
      const z = values[i] * 0.1875 + values[i + 1] * 0.0625 + values[i + width] * 0.5625 + values[i + width + 1] * 0.1875;
      if (!Object.is(sample(c + 0.25, r + 0.75), Number.isFinite(z) ? z : null)) mismatches++;
    }
    expect(mismatches).toBe(0);
    expect(sample(width - 1, height - 1)).toBe(values[values.length - 1]);
    expect(sample(-0.25, 0)).toBeNull();
    expect(sample(NaN, 0)).toBeNull();
    values[0] = 8;
    values[1] = Infinity;
    expect(sample(0, 0)).toBe(8);
    expect(sample(0.5, 0)).toBeNull();
    grid.values = new Float32Array([17]);
    expect(sample(0, 0)).toBe(17);
    expect(sample(0.5, 0)).toBeNull();
    grid.values = values;
  }
  const p = grid.origin;
  const single = { ...grid, sampling: 'node' as const, width: 1, height: 1 };
  expect(terrainSamplerFromGrid(single).heightAt(p)).toBe(8);
  expect(terrainSamplerFromGrid({ ...single, width: 0 }).heightAt(p)).toBeNull();
  expect(terrainSamplerFromGrid({ ...single, hasData: false }).heightAt(p)).toBeNull();
});

it('uses the requested ring and bearing order even when sampling settings change (#13918)', () => {
  const fp = prepareFootprint({ rings: [], source: 'given' });
  const sampling = resolveSampling();
  for (const directions of [16, 7, 16]) {
    sampling.directions = directions;
    const plan = planSamples({
      position: { x: 0, y: 0 }, expressId: 7, ifcClass: 'IfcDoor', category: 'door',
      globalId: null, name: null, predefinedType: null, storeyId: null, level: 0, levelBasis: 'given',
      levelIsUpperEstimate: false, selectedBecause: 'given',
    }, fp, sampling);
    expect(plan.points).toEqual(sampling.ringDistances.flatMap(ring => Array.from({ length: directions }, (_, k) => {
      const angle = (2 * Math.PI * k) / directions;
      return { ring, point: { x: 0 + ring * Math.cos(angle), y: 0 + ring * Math.sin(angle) } };
    })));
  }
});

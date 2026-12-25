/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { query, rng } from '@/test/snap-fixture.js';
import { mayLandNear } from '../constraints.js';
import type { CollectHint, Locus, SnapCandidate, SnapQuery, SnapSource, Vec2 } from '../types.js';
import { closestOnSegment, createLineworkSource, type Linework } from './linework.js';

type Segment = readonly [Vec2, Vec2];

function collectOriginal(lines: Linework, q: SnapQuery, radius: number, hint?: CollectHint): SnapCandidate[] {
  const { vertices = [], segments = [], midpoints, inference, segmentEntities = [] } = lines;
  const out: SnapCandidate[] = [];
  for (const v of vertices) {
    if (!hint || mayLandNear(hint, radius, v)) out.push({ kind: 'vertex', local: v, source: 'linework' });
  }
  for (const [i, [a, b]] of segments.entries()) {
    for (const p of [a, b]) {
      if (!hint || mayLandNear(hint, radius, p)) out.push({ kind: 'endpoint', local: p, source: 'linework', entity: segmentEntities[i] });
    }
  }
  if (midpoints) {
    for (const [i, [a, b]] of segments.entries()) {
      const m: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      if (!hint || mayLandNear(hint, radius, m)) out.push({ kind: 'midpoint', local: m, source: 'linework', entity: segmentEntities[i] });
    }
  }
  for (const [i, [a, b]] of segments.entries()) {
    if (hint && !inference && !mayLandNear(hint, radius, a, b)) continue;
    out.push({
      kind: 'edge', local: closestOnSegment(q.cursor, a, b), source: 'linework', entity: segmentEntities[i],
      guide: { kind: 'segment', a, b, role: 'edge' },
    });
  }
  return out;
}

function collect(source: SnapSource, q: SnapQuery, radius: number, hint?: CollectHint): SnapCandidate[] {
  const out: SnapCandidate[] = [];
  source.collect(q, radius, out, hint);
  return out;
}

describe('free plan linework bounds (#15259)', () => {
  it('sees mutations from ordinary getters and replacement plan cuts', () => {
    const q = query([0, 0]);
    const hint = { locus: { kind: 'free' }, cursor: q.cursor } as const;
    const a: [number, number] = [100, 100];
    let lines: Linework = { segments: Array.from({ length: 1024 }, (): Segment => [a, [100, 100]]) };
    const source = createLineworkSource(() => lines);
    for (let i = 0; i < 3; i++) assert.deepEqual(collect(source, q, 1, hint), []);
    a[0] = 0;
    a[1] = 0;
    assert.deepEqual(collect(source, q, 1, hint), collectOriginal(lines, q, 1, hint));
    const plan = { segments: Array.from({ length: 1024 }, (): Segment => [[20, 20], [21, 21]]), stableSegments: true };
    lines = plan;
    for (let i = 0; i < 3; i++) assert.deepEqual(collect(source, q, 1, hint), []);
    lines = { ...plan, segments: [[[0, 0], [1, 0]], ...plan.segments] };
    for (let i = 0; i < 3; i++) assert.deepEqual(collect(source, q, 1, hint), collectOriginal(lines, q, 1, hint));
  });

  it('preserves the full ordered candidate list for mixed geometry and every locus', () => {
    const random = rng(15259);
    const point = (scale: number): Vec2 => [(random() - 0.5) * scale, (random() - 0.5) * scale];
    const segment = (scale: number): Segment => [point(scale), point(scale)];
    const origin: Vec2 = [0, 0];
    const loci: Locus[] = [
      { kind: 'free' }, { kind: 'point', p: origin }, { kind: 'line', origin, dir: [1, 2] },
      { kind: 'ray', origin, dir: [-1, 1] }, { kind: 'circle', center: origin, radius: 1 },
    ];
    for (let sample = 0; sample < 120; sample++) {
      const cursor = sample % 3 === 0 ? origin : point(sample % 3 === 1 ? 1e6 : 10);
      const radius = [1, 0, -1, Infinity, NaN, Number.MAX_VALUE, 1e-200][sample % 7];
      const boundary: Vec2 = [cursor[0] + 1, cursor[1]];
      const duplicate: Segment = [boundary, boundary];
      const mixed: Segment[] = [
        duplicate, duplicate, [cursor, [NaN, 0]], [[Infinity, 0], cursor], [[0, -Infinity], cursor],
        [[-1e6, cursor[1]], [1e6, cursor[1]]], [[-1e20, 0], [-2, 0]],
        [[1e-200, 0], [1e-200, 0]], [[1e308, 0], [1.1e308, 0]], [[1e308, 0], [-1e308, 0]],
        ...Array.from({ length: 256 }, (_, i) => segment(i % 2 === 0 ? 10 : 1e6)),
      ];
      const segments = sample % 12 === 10 ? [] : sample % 12 === 11 ? [duplicate] : mixed;
      const lines = {
        stableSegments: true, segments, vertices: [cursor, point(10), [0, NaN]] as Vec2[],
        midpoints: sample % 2 === 0, inference: sample % 4 >= 2,
        segmentEntities: sample % 5 === 0 ? undefined : segments.map((_, i) => i % 4 ? { modelId: 'm', expressId: i } : undefined),
      };
      const source = createLineworkSource(() => lines);
      const q = query(point(10));
      const free: CollectHint = { locus: loci[0], cursor };
      // Warm first so all subsequent paths run after the bounds can exist.
      collect(source, q, 1, free);
      collect(source, q, 1, free);
      for (const locus of [undefined, ...loci]) {
        const hint = locus ? { locus, cursor } : undefined;
        assert.deepEqual(collect(source, q, radius, hint), collectOriginal(lines, q, radius, hint),
          `case ${sample}, locus ${locus?.kind}`);
      }
    }
  });
});
